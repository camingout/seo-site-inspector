import { DEFAULT_SCORING_CONFIG, resolveScoreModule } from './defaults.js';
import type {
  CalculateHealthScoreInput,
  HealthScoreResult,
  ScoreModuleId,
  ScoreModuleResult,
  ScoreModuleStatus,
  ScoringCheckResult,
  ScoringConfig,
} from './types.js';

const MODULE_IDS = Object.keys(DEFAULT_SCORING_CONFIG.moduleWeights) as ScoreModuleId[];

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
    minimumConfidence: input?.minimumConfidence ?? DEFAULT_SCORING_CONFIG.minimumConfidence,
  };
}

function scoreModule(
  module: ScoreModuleId,
  weight: number,
  results: ScoringCheckResult[],
  totalPages: number,
  config: ScoringConfig,
  notApplicable: boolean,
): ScoreModuleResult {
  if (notApplicable) {
    return {
      module,
      weight,
      score: null,
      penalty: 0,
      status: 'not_applicable',
      testedChecks: 0,
      failedChecks: 0,
      affectedPages: 0,
      explanation: 'Модуль не застосовується до цього аудиту.',
    };
  }

  const tested = results.filter((result) => result.status === 'passed' || result.status === 'failed');
  if (tested.length === 0) {
    const hasInsufficientData = results.some((result) => result.status === 'insufficient_data');
    return {
      module,
      weight,
      score: null,
      penalty: 0,
      status: hasInsufficientData ? 'insufficient_data' : 'not_tested',
      testedChecks: 0,
      failedChecks: 0,
      affectedPages: 0,
      explanation: hasInsufficientData
        ? 'Недостатньо даних для оцінювання модуля.'
        : 'У цьому аудиті модуль не перевірявся.',
    };
  }

  const failed = tested.filter((result) => result.status === 'failed');
  const failedByRule = new Map<string, ScoringCheckResult[]>();
  for (const result of failed) {
    const group = failedByRule.get(result.check) ?? [];
    group.push(result);
    failedByRule.set(result.check, group);
  }

  let penalty = 0;
  const affectedUrls = new Set<string>();
  for (const [rule, ruleResults] of failedByRule) {
    const severity = ruleResults[0]?.severity;
    if (!severity) continue;
    const urls = new Set(ruleResults.map((result) => result.url).filter((url): url is string => Boolean(url)));
    urls.forEach((url) => affectedUrls.add(url));
    const affectedRatio = totalPages > 0
      ? clamp(urls.size / totalPages, 0, 1)
      : (urls.size > 0 ? 1 : 0);
    penalty += weight * config.severityPenaltyFactors[severity] * affectedRatio;
  }

  const cappedPenalty = clamp(penalty, 0, weight);
  const score = round(weight - cappedPenalty);
  const failedChecks = failedByRule.size;

  return {
    module,
    weight,
    score,
    penalty: round(cappedPenalty),
    status: failedChecks > 0 ? 'issues_found' : 'passed',
    testedChecks: tested.length,
    failedChecks,
    affectedPages: affectedUrls.size,
    explanation: failedChecks > 0
      ? `${failedChecks} правил(а) виявили проблеми; знято ${round(cappedPenalty)} із ${weight} балів ваги модуля.`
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
  const totalConfiguredWeight = Object.values(config.moduleWeights).reduce((sum, weight) => sum + weight, 0);
  if (Math.abs(totalConfiguredWeight - 100) > 0.001) {
    throw new RangeError('Configured module weights must sum to 100');
  }
  for (const [severity, factor] of Object.entries(config.severityPenaltyFactors)) {
    if (!Number.isFinite(factor) || factor < 0 || factor > 1) {
      throw new RangeError(`Penalty factor for ${severity} must be between 0 and 1`);
    }
  }

  const byModule = new Map<ScoreModuleId, ScoringCheckResult[]>();
  for (const result of input.results) {
    const module = result.scoringOwner ?? resolveScoreModule(result.category);
    if (!module) continue;
    const group = byModule.get(module) ?? [];
    group.push(result);
    byModule.set(module, group);
  }

  const notApplicable = new Set(input.notApplicableModules ?? []);
  const modules = MODULE_IDS.map((module) =>
    scoreModule(
      module,
      config.moduleWeights[module],
      byModule.get(module) ?? [],
      input.totalPages,
      config,
      notApplicable.has(module),
    ),
  );

  const applicable = modules.filter((module) => module.status !== 'not_applicable');
  const tested = applicable.filter((module) => module.score !== null);
  const applicableWeight = applicable.reduce((sum, module) => sum + module.weight, 0);
  const testedWeight = tested.reduce((sum, module) => sum + module.weight, 0);
  const weightedScore = tested.reduce(
    (sum, module) => sum + (module.score ?? 0) * module.weight,
    0,
  );
  const overallScore = testedWeight > 0
    ? round(clamp(weightedScore / testedWeight, 0, 100))
    : null;
  const coverage = applicableWeight > 0
    ? round((testedWeight / applicableWeight) * 100)
    : 100;
  const criticalIssues = input.results.filter(
    (result) => result.status === 'failed' && result.severity === 'critical',
  ).length;

  return {
    version: config.version,
    overallScore,
    coverage,
    applicableWeight: round(applicableWeight),
    testedWeight: round(testedWeight),
    criticalIssues,
    modules,
    explanation: overallScore === null
      ? 'Оцінку не розраховано: немає модулів із достатніми результатами перевірок.'
      : `Оцінка ${overallScore}/100 розрахована за ${round(coverage)}% покриття. Критичні проблеми: ${criticalIssues}.`,
  };
}
