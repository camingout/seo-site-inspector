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

interface RootCausePenalty {
  scoringGroupId: string;
  ownerModule: ScoreModuleId;
  severity: ScoringCheckResult['severity'];
  affectedRatio: number;
  affectedUrls: string[];
  siteWideFailure: boolean;
}

function normalizeScoringResult(result: ScoringCheckResult): ScoringCheckResult {
  if (result.resultClass === 'critical_problem') {
    return { ...result, severity: 'critical' };
  }
  if (result.resultClass === 'serious_problem') {
    return { ...result, severity: 'error' };
  }
  if (result.resultClass === 'coverage_note' && result.status === 'failed') {
    return { ...result, status: 'insufficient_data' };
  }
  return result;
}

function resolveRootCausePenalties(
  results: ScoringCheckResult[],
  totalPages: number,
  config: ScoringConfig,
  notApplicable: Set<ScoreModuleId>,
): RootCausePenalty[] {
  const groups = new Map<string, ScoringCheckResult[]>();
  for (const result of results) {
    if (result.status !== 'failed' || !result.scoringGroupId?.trim()) continue;
    if (!resolveOwnerModule(result)) continue;
    const group = groups.get(result.scoringGroupId) ?? [];
    group.push(result);
    groups.set(result.scoringGroupId, group);
  }

  return [...groups.entries()].flatMap(([scoringGroupId, group]) => {
    const firstSeverity = group[0]?.severity;
    if (!firstSeverity) return [];
    const severity = group.reduce(
      (highest, result) =>
        SEVERITY_ORDER[result.severity] < SEVERITY_ORDER[highest]
          ? result.severity
          : highest,
      firstSeverity,
    );
    const affectedUrls = new Set(
      group.flatMap((result) =>
        result.affectedUrls?.length
          ? result.affectedUrls
          : result.url
            ? [result.url]
            : [],
      ),
    );
    const explicitRatios = group
      .map((result) => result.affectedRatio)
      .filter((ratio): ratio is number => ratio !== undefined);
    const explicitAffectedRatio = explicitRatios.length
      ? Math.max(...explicitRatios)
      : undefined;
    const siteWideFailure =
      explicitAffectedRatio === undefined &&
      affectedUrls.size === 0 &&
      group.some((result) => result.scope === 'site');
    const inferredAffectedRatio =
      affectedUrls.size > 0
        ? totalPages > 0
          ? affectedUrls.size / totalPages
          : 1
        : 0;
    const affectedRatio = clamp(
      Math.max(
        explicitAffectedRatio ?? 0,
        inferredAffectedRatio,
        siteWideFailure ? 1 : 0,
      ),
      0,
      1,
    );
    const candidateImpacts = new Map<ScoreModuleId, number>();
    for (const result of group) {
      const ownerModule = resolveOwnerModule(result);
      if (!ownerModule || notApplicable.has(ownerModule)) continue;
      const impact =
        config.moduleWeights[ownerModule] *
        config.severityPenaltyFactors[severity] *
        affectedRatio;
      candidateImpacts.set(
        ownerModule,
        Math.max(candidateImpacts.get(ownerModule) ?? 0, impact),
      );
    }
    const ownerModule = [...candidateImpacts.entries()].sort(
      ([moduleA, impactA], [moduleB, impactB]) =>
        impactB - impactA || moduleA.localeCompare(moduleB),
    )[0]?.[0];
    if (!ownerModule) return [];
    return [{
      scoringGroupId,
      ownerModule,
      severity,
      affectedRatio,
      affectedUrls: [...affectedUrls],
      siteWideFailure,
    }];
  });
}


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
  // Explicit eligibility is authoritative, including for passed results whose
  // presentation class is "information".
  if (result.scoringEligibility === 'excluded') return null;
  // Legacy callers without the shared eligibility field retain conservative fallbacks.
  if (
    result.scoringEligibility === undefined &&
    (
      result.resultClass === 'recommendation' ||
      result.resultClass === 'heuristic_signal' ||
      (result.resultClass === 'information' && result.status === 'failed') ||
      result.severity === 'recommendation'
    )
  ) {
    return null;
  }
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
  rootCausePenalties: RootCausePenalty[],
  totalPages: number,
  config: ScoringConfig,
  notApplicable: boolean,
): ScoreModuleResult {
  const insufficientDataChecks = results.filter(
    (result) => result.status === 'insufficient_data',
  ).length;
  const skippedChecks = results.filter((result) => result.status === 'skipped').length;

  if (notApplicable) {
    return {
      module: moduleId, weight, score: null, penalty: 0, status: 'not_applicable',
      totalChecks: results.length, testedChecks: 0, insufficientDataChecks, skippedChecks,
      failedChecks: 0, affectedPages: 0,
      explanation: 'Модуль не застосовується до цього аудиту.',
    };
  }

  const tested = results.filter(
    (result) => result.status === 'passed' || result.status === 'failed',
  );
  if (tested.length === 0) {
    const hasInsufficientData = insufficientDataChecks > 0;
    return {
      module: moduleId, weight, score: null, penalty: 0,
      status: hasInsufficientData ? 'insufficient_data' : 'not_tested',
      totalChecks: results.length, testedChecks: 0, insufficientDataChecks, skippedChecks,
      failedChecks: 0, affectedPages: 0,
      explanation: hasInsufficientData
        ? `Недостатньо даних для оцінювання модуля; пропущено перевірок: ${skippedChecks}.`
        : skippedChecks > 0
          ? `Модуль не оцінено: усі ${skippedChecks} перевірок пропущено.`
          : 'У цьому аудиті модуль не перевірявся.',
    };
  }

  const failed = tested.filter((result) => result.status === 'failed');
  const failedByRule = new Map<string, ScoringCheckResult[]>();
  const penaltyByRule = new Map<string, ScoringCheckResult[]>();
  for (const result of failed) {
    const group = failedByRule.get(result.check) ?? [];
    group.push(result);
    failedByRule.set(result.check, group);
    if (result.scoringGroupId) continue;
    const penaltyGroup = penaltyByRule.get(result.check) ?? [];
    penaltyGroup.push(result);
    penaltyByRule.set(result.check, penaltyGroup);
  }

  let penalty = 0;
  const affectedUrls = new Set<string>();
  let siteWideFailure = false;

  for (const ruleResults of penaltyByRule.values()) {
    const firstSeverity = ruleResults[0]?.severity;
    if (!firstSeverity) continue;
    // A rule's penalty must not depend on the order in which page results arrive.
    const severity = ruleResults.reduce(
      (highest, result) => SEVERITY_ORDER[result.severity] < SEVERITY_ORDER[highest]
        ? result.severity
        : highest,
      firstSeverity,
    );

    const urls = new Set(
      ruleResults.flatMap((result) =>
        result.affectedUrls?.length
          ? result.affectedUrls
          : result.url
            ? [result.url]
            : [],
      ),
    );
    urls.forEach((url) => affectedUrls.add(url));

    const explicitRatios = ruleResults
      .map((result) => result.affectedRatio)
      .filter((ratio): ratio is number => ratio !== undefined);
    const explicitAffectedRatio = explicitRatios.length > 0
      ? Math.max(...explicitRatios)
      : undefined;
    const affectsWholeSite = ruleResults.some((result) => result.scope === 'site');
    siteWideFailure ||= affectsWholeSite && explicitAffectedRatio === undefined;
    const affectedRatio = explicitAffectedRatio !== undefined
      ? clamp(explicitAffectedRatio, 0, 1)
      : affectsWholeSite
        ? 1
        : totalPages > 0
          ? clamp(urls.size / totalPages, 0, 1)
          : (urls.size > 0 ? 1 : 0);

    penalty += weight * config.severityPenaltyFactors[severity] * affectedRatio;
  }

  const moduleRootCausePenalties = rootCausePenalties.filter(
    (item) => item.ownerModule === moduleId,
  );
  for (const rootCause of moduleRootCausePenalties) {
    penalty += weight * config.severityPenaltyFactors[rootCause.severity] * rootCause.affectedRatio;
    rootCause.affectedUrls.forEach((url) => affectedUrls.add(url));
    siteWideFailure ||= rootCause.siteWideFailure;
  }

  const cappedPenalty = clamp(penalty, 0, weight);
  const failedChecks = failedByRule.size;
  const rootCauseAffectedRatio = moduleRootCausePenalties.reduce(
    (maximum, item) => Math.max(maximum, item.affectedRatio),
    0,
  );
  const ruleAffectedRatio = [...failedByRule.values()].reduce(
    (maximum, ruleResults) =>
      Math.max(maximum, ...ruleResults.map((result) => result.affectedRatio ?? 0)),
    0,
  );
  const maxAffectedRatio = Math.max(rootCauseAffectedRatio, ruleAffectedRatio);
  const incompleteChecks = insufficientDataChecks + skippedChecks;

  return {
    module: moduleId,
    weight,
    score: round(weight - cappedPenalty),
    penalty: round(cappedPenalty),
    status:
      failedChecks > 0
        ? 'issues_found'
        : incompleteChecks > 0
          ? 'partially_tested'
          : 'passed',
    totalChecks: results.length,
    testedChecks: tested.length,
    insufficientDataChecks,
    skippedChecks,
    failedChecks,
    affectedPages: siteWideFailure
      ? totalPages
      : Math.max(affectedUrls.size, Math.round(totalPages * maxAffectedRatio)),
    explanation:
      failedChecks > 0
        ? `${failedChecks} правил(а) виявили проблеми; знято ${round(cappedPenalty)} із ${weight} балів ваги модуля.${incompleteChecks > 0 ? ` Ще ${incompleteChecks} перевірок не виконано (без даних: ${insufficientDataChecks}, пропущено: ${skippedChecks}).` : ''}`
        : incompleteChecks > 0
          ? `Виконано ${tested.length} із ${results.length} перевірок; без достатніх даних: ${insufficientDataChecks}, пропущено: ${skippedChecks}.`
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

  const normalizedResults = input.results.map(normalizeScoringResult);
  const notApplicable = new Set(input.notApplicableModules ?? []);
  const rootCausePenalties = resolveRootCausePenalties(
    normalizedResults,
    input.totalPages,
    config,
    notApplicable,
  );
  const byModule = new Map<ScoreModuleId, ScoringCheckResult[]>();
  for (const result of normalizedResults) {
    const ownerModule = resolveOwnerModule(result);
    if (!ownerModule) continue;
    const group = byModule.get(ownerModule) ?? [];
    group.push(result);
    byModule.set(ownerModule, group);
  }

  const modules = MODULE_IDS.map((moduleId) =>
    scoreModule(
      moduleId,
      config.moduleWeights[moduleId],
      byModule.get(moduleId) ?? [],
      rootCausePenalties,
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
  const overallScore = testedWeight > 0
    ? round(clamp((earnedPoints / testedWeight) * 100, 0, 100))
    : null;
  const coverage = applicableWeight > 0
    ? round((testedWeight / applicableWeight) * 100)
    : 100;
  const criticalIssueKeys = new Set<string>();
  for (const result of normalizedResults) {
    const ownerModule = resolveOwnerModule(result);
    if (
      ownerModule == null ||
      notApplicable.has(ownerModule) ||
      result.status !== 'failed' ||
      (result.resultClass !== undefined
        ? result.resultClass !== 'critical_problem'
        : result.severity !== 'critical')
    ) {
      continue;
    }
    criticalIssueKeys.add(
      result.scoringGroupId
        ? 'root:' + result.scoringGroupId
        : 'check:' + result.check + ':' + (result.url ?? 'site'),
    );
  }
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
