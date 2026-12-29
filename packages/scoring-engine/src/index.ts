export const PACKAGE_NAME = '@seo-inspector/scoring-engine';

export {
  DEFAULT_SCORING_CONFIG,
  MODULE_WEIGHTS,
  SEVERITY_PENALTY_FACTORS,
  resolveScoreModule,
} from './defaults.js';
export { calculateHealthScore } from './scorer.js';
export { resolveScoreModule } from './defaults.js';
export type {
  CalculateHealthScoreInput,
  HealthScoreResult,
  ScoreModuleId,
  ScoreModuleResult,
  ScoreModuleStatus,
  ScoringCheckResult,
  ScoringConfig,
  ScoringResultClass,
  ScoringEligibility,
  ScoringResultStatus,
  ScoringSeverity,
} from './types.js';
