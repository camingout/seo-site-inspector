import { DEFAULT_SCORING_CONFIG, resolveScoreModule } from './defaults.js';
import type {
  CalculateHealthScoreInput,
  HealthScoreResult,
  ScoreModuleId,
  ScoreModuleResult,
  ScoringCheckResult,
  ScoringConfig,
} from './types.js';

const MODULE_IDS = Object.keys(DEFAULT_SCORING_CONFIG.moduleWeights) as ScoreModuleId[];

const SEVERITY_ORDER: Record<ScoringCheckResult['severity'], number> = {
  critical: 0,
  error: 1,
  warning: 2,
  notice: 3,
  recommendation: 4,
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function resolveConfig(input?: CalculateHealthScoreInput['config']): ScoringConfig {
  return {
    version: input?.version ?? DEFAULT_SCORING_CONFIG.version,
    moduleWeights: { ...DEFAULT_SCORING_CONFIG.moduleWeights, ...input?.moduleWeights },
    severityPenaltyFactors: {
      ...DEFAULT_SCORING_CONFIG.severityPenaltyFactors,
      ...input?.severityPenaltyFactors,
    },
  };
}

function resolveOwnerModule(result: ScoringCheckResult): ScoreModuleId | null | undefined {
  // The shared result class is authoritative when present; legacy callers fall back to severity.
  if (
    result.status === 'failed' &&
    result.resultClass !== undefined &&
    result.resultClass !== 'critical_problem' &&
    result.resultClass !== 'serious_problem'
  ) {
    return null;
  }
  if (result.resultClass === undefined && result.severity === 'recommendation') return null;
  if (result.scoringOwner !== undefined) return result.scoringOwner;

  // Crawl diagnostics need explicit ownership: generic `crawl` is not an SEO score module.
  switch (result.check) {
    // Advisory metadata quality heuristics are visible in reports but do not change Health Score.
    case 'title_quality':
    case 'meta_description_quality':
    case 'h1_quality':
    case 'missing_main_landmark':
    case 'semantic_section_headings':
      return null;
    case 'crawl_page_errors':
      return 'http_status_availability';
    case 'crawl_blocked':
      return null;
    case 'crawl_skipped_urls':
    case 'html_extraction_incomplete':
      return null;
    default:
      return resolveScoreModule(result.category);
  }
}

function scoreModule(
  moduleId: ScoreModuleId,
  weight: number,
  results: ScoringCheckResult[],
  totalPages: number,
  config: ScoringConfig,
  notApplicable: boolean,
): ScoreModuleResult {
  const insufficientDataChecks = results.filter(
    (result) => result.status === 'insufficient_data',
  ).length;
  const skippedChecks = results.filter((result) => result.status === 'skipped').length;

  // Advisory and informational failed checks must not dilute coverage or change the score.
  // Coverage notes remain in the denominator only when the execution status is incomplete.
  const scoreRelevantResults = results.filter((result) => {
    if (result.status !== 'failed' || result.resultClass === undefined) return true;
    return result.resultClass === 'critical_problem' || result.resultClass === 'serious_problem';
  });

  if (notApplicable) {
    return {
      module: moduleId,
      weight,
      score: null,
      penalty: 0,
      status: 'not_applicable',
      totalChecks: scoreRelevantResults.length,
      testedChecks: 0,
      insufficientDataChecks,
      skippedChecks,
      failedChecks: 0,
      affectedPages: 0,
      explanation: 'Модуль не застосовується до цього аудиту.',
    };
  }
  const tested = scoreRelevantResults.filter(
    (result) => result.status === 'passed' || result.status === 'failed',
  );
  if (tested.length === 0) {
    const hasInsufficientData = insufficientDataChecks > 0;
    return {
      module: moduleId,
      weight,
      score: null,
      penalty: 0,
      status: hasInsufficientData ? 'insufficient_data' : 'not_tested',
      totalChecks: scoreRelevantResults.length,
      testedChecks: 0,
      insufficientDataChecks,
      skippedChecks,
      failedChecks: 0,
      affectedPages: 0,
      explanation: hasInsufficientData
        ? `Недостатньо даних для оцінювання модуля; пропущено перевірок: ${skippedChecks}.`
        : skippedChecks > 0
          ? `Модуль не оцінено: усі ${skippedChecks} перевірок пропущено.`
          : 'У цьому аудиті модуль не перевірявся.',
    };
  }

  const failed = tested.filter(
    (result) =>
      result.status === 'failed' &&
      (result.resultClass === undefined
        ? result.severity !== 'recommendation'
        : result.resultClass === 'critical_problem' || result.resultClass === 'serious_problem'),
  );
  const failedByRule = new Map<string, ScoringCheckResult[]>();
  for (const result of failed) {
    const groupKey = result.scoringGroupId ?? result.check;
    const group = failedByRule.get(groupKey) ?? [];
    group.push(result);
    failedByRule.set(groupKey, group);
  }

  let penalty = 0;
  const affectedUrls = new Set<string>();
  let siteWideFailure = false;

  for (const ruleResults of failedByRule.values()) {
    const effectiveSeverity = (result: ScoringCheckResult): ScoringCheckResult['severity'] => {
      if (result.resultClass === 'critical_problem') return 'critical';
      if (result.resultClass === 'serious_problem') return 'error';
      return result.severity;
    };
    const firstSeverity = ruleResults[0] ? effectiveSeverity(ruleResults[0]) : undefined;
    if (!firstSeverity) continue;
    // A rule's penalty must not depend on the order in which page results arrive.
    const severity = ruleResults.reduce(
      (highest, result) =>
        SEVERITY_ORDER[effectiveSeverity(result)] < SEVERITY_ORDER[highest]
          ? effectiveSeverity(result)
          : highest,
      firstSeverity,
    );

    const urls = new Set(
      ruleResults.map((result) => result.url).filter((url): url is string => Boolean(url)),
    );
    urls.forEach((url) => affectedUrls.add(url));

    const explicitRatios = ruleResults
      .map((result) => result.affectedRatio)
      .filter((ratio): ratio is number => ratio !== undefined);
    const explicitAffectedRatio =
      explicitRatios.length > 0 ? Math.max(...explicitRatios) : undefined;
    const affectsWholeSite = ruleResults.some((result) => result.scope === 'site');
    siteWideFailure ||= affectsWholeSite && explicitAffectedRatio === undefined;
    const affectedRatio =
      explicitAffectedRatio !== undefined
        ? clamp(explicitAffectedRatio, 0, 1)
        : affectsWholeSite
          ? 1
          : totalPages > 0
            ? clamp(urls.size / totalPages, 0, 1)
            : urls.size > 0
              ? 1
              : 0;

    penalty += weight * config.severityPenaltyFactors[severity] * affectedRatio;
  }

  const cappedPenalty = clamp(penalty, 0, weight);
  const failedChecks = failedByRule.size;
  const incompleteChecks = insufficientDataChecks + skippedChecks;

  return {
    module: moduleId,
    weight,
    score: round(weight - cappedPenalty),
    penalty: round(cappedPenalty),
    status:
      failedChecks > 0 ? 'issues_found' : incompleteChecks > 0 ? 'partially_tested' : 'passed',
    totalChecks: scoreRelevantResults.length,
    testedChecks: tested.length,
    insufficientDataChecks,
    skippedChecks,
    failedChecks,
    affectedPages: siteWideFailure
      ? totalPages
      : Math.max(
          affectedUrls.size,
          Math.round(
            totalPages *
              [...failedByRule.values()].reduce(
                (maximum, ruleResults) =>
                  Math.max(maximum, ...ruleResults.map((result) => result.affectedRatio ?? 0)),
                0,
              ),
          ),
        ),
    explanation:
      failedChecks > 0
        ? `${failedChecks} правил(а) виявили проблеми; знято ${round(cappedPenalty)} із ${weight} балів ваги модуля.${incompleteChecks > 0 ? ` Ще ${incompleteChecks} перевірок не виконано (без даних: ${insufficientDataChecks}, пропущено: ${skippedChecks}).` : ''}`
        : incompleteChecks > 0
          ? `Виконано ${tested.length} із ${scoreRelevantResults.length} перевірок; без достатніх даних: ${insufficientDataChecks}, пропущено: ${skippedChecks}.`
          : 'Усі виконані перевірки модуля пройдено.',
  };
}

/**
 * Calculates a reproducible 0–100 health score from normalized check results.
 * It never fetches URLs and does not mutate the supplied results.
 */
export function calculateHealthScore(input: CalculateHealthScoreInput): HealthScoreResult {
  if (!Number.isInteger(input.totalPages) || input.totalPages < 0) {
    throw new RangeError('totalPages must be a non-negative integer');
  }

  const config = resolveConfig(input.config);
  for (const [module, weight] of Object.entries(config.moduleWeights)) {
    if (!Number.isFinite(weight) || weight < 0) {
      throw new RangeError(`Weight for ${module} must be a finite non-negative number`);
    }
  }
  const totalConfiguredWeight = Object.values(config.moduleWeights).reduce(
    (sum, weight) => sum + weight,
    0,
  );
  if (!Number.isFinite(totalConfiguredWeight) || Math.abs(totalConfiguredWeight - 100) > 0.001) {
    throw new RangeError('Configured module weights must sum to 100');
  }
  for (const [severity, factor] of Object.entries(config.severityPenaltyFactors)) {
    if (!Number.isFinite(factor) || factor < 0 || factor > 1) {
      throw new RangeError(`Penalty factor for ${severity} must be between 0 and 1`);
    }
  }

  const byModule = new Map<ScoreModuleId, ScoringCheckResult[]>();
  for (const result of input.results) {
    const ownerModule = resolveOwnerModule(result);
    if (!ownerModule) continue;
    const group = byModule.get(ownerModule) ?? [];
    group.push(result);
    byModule.set(ownerModule, group);
  }

  const notApplicable = new Set(input.notApplicableModules ?? []);
  const modules = MODULE_IDS.map((moduleId) =>
    scoreModule(
      moduleId,
      config.moduleWeights[moduleId],
      byModule.get(moduleId) ?? [],
      input.totalPages,
      config,
      notApplicable.has(moduleId),
    ),
  );

  const applicable = modules.filter((item) => item.status !== 'not_applicable');
  const applicableWeight = applicable.reduce((sum, item) => sum + item.weight, 0);
  // Partial modules contribute only the proportion of their weight covered by executed checks.
  const testedWeight = applicable.reduce((sum, item) => {
    if (item.score === null || item.totalChecks === 0) return sum;
    const checkCoverage = item.testedChecks / item.totalChecks;
    return sum + item.weight * checkCoverage;
  }, 0);

  // Normalize module scores against the same effective weight used for coverage.
  const earnedPoints = applicable.reduce((sum, item) => {
    if (item.score === null || item.totalChecks === 0) return sum;
    const checkCoverage = item.testedChecks / item.totalChecks;
    return sum + item.score * checkCoverage;
  }, 0);
  const overallScore =
    testedWeight > 0 ? round(clamp((earnedPoints / testedWeight) * 100, 0, 100)) : null;
  const coverage = applicableWeight > 0 ? round((testedWeight / applicableWeight) * 100) : 100;
  const criticalIssueKeys = new Set(
    input.results.flatMap((result) => {
      const ownerModule = resolveOwnerModule(result);
      const isCritical =
        result.resultClass === undefined
          ? result.severity === 'critical'
          : result.resultClass === 'critical_problem';
      return ownerModule != null &&
        !notApplicable.has(ownerModule) &&
        result.status === 'failed' &&
        isCritical
        ? [result.scoringGroupId ?? result.check]
        : [];
    }),
  );
  const criticalIssues = criticalIssueKeys.size;

  return {
    version: config.version,
    overallScore,
    coverage,
    applicableWeight: round(applicableWeight),
    testedWeight: round(testedWeight),
    criticalIssues,
    modules,
    explanation:
      overallScore === null
        ? 'Оцінку не розраховано: немає модулів із достатніми результатами перевірок.'
        : `Оцінка ${overallScore}/100 розрахована за ${round(coverage)}% покриття перевірок. Критичні проблеми: ${criticalIssues}.`,
  };
}
