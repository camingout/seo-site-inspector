export type ScoringSeverity = 'critical' | 'error' | 'warning' | 'notice' | 'recommendation';

export type ScoringResultStatus = 'passed' | 'failed' | 'skipped' | 'insufficient_data';

export type ScoreModuleStatus =
  | 'passed'
  | 'issues_found'
  | 'partially_tested'
  | 'not_applicable'
  | 'not_tested'
  | 'insufficient_data';

export type ScoreModuleId =
  | 'crawlability_indexability'
  | 'http_status_availability'
  | 'canonical'
  | 'metadata'
  | 'internal_links'
  | 'sitemap'
  | 'headings'
  | 'semantic_structure'
  | 'images'
  | 'structured_data'
  | 'international_seo';

export type ScoringResultClass =
  | 'critical_problem'
  | 'serious_problem'
  | 'recommendation'
  | 'heuristic_signal'
  | 'information'
  | 'coverage_note';

export interface ScoringCheckResult {
  check: string;
  category: string;
  scope: 'page' | 'site' | 'link';
  severity: ScoringSeverity;
  status: ScoringResultStatus;
  /** Shared checks-engine classification; omitted only for legacy direct callers. */
  resultClass?: ScoringResultClass;
  /** Explicit shared root-cause key; checks without one are grouped by check ID. */
  scoringGroupId?: string;
  url?: string | null;
  /** Explicit null excludes audit-quality diagnostics from SEO scoring. */
  scoringOwner?: ScoreModuleId | null;
  /** Optional affected-page ratio for aggregate findings whose scope is site-level. */
  affectedRatio?: number;
}

export interface ScoringConfig {
  version: string;
  moduleWeights: Record<ScoreModuleId, number>;
  severityPenaltyFactors: Record<ScoringSeverity, number>;
}

export interface ScoreModuleResult {
  module: ScoreModuleId;
  weight: number;
  score: number | null;
  penalty: number;
  status: ScoreModuleStatus;
  totalChecks: number;
  testedChecks: number;
  insufficientDataChecks: number;
  skippedChecks: number;
  failedChecks: number;
  affectedPages: number;
  explanation: string;
}

export interface HealthScoreResult {
  version: string;
  overallScore: number | null;
  coverage: number;
  applicableWeight: number;
  testedWeight: number;
  criticalIssues: number;
  modules: ScoreModuleResult[];
  explanation: string;
}

export interface CalculateHealthScoreInput {
  results: ScoringCheckResult[];
  totalPages: number;
  notApplicableModules?: ScoreModuleId[];
  config?: Partial<Omit<ScoringConfig, 'moduleWeights' | 'severityPenaltyFactors'>> & {
    moduleWeights?: Partial<Record<ScoreModuleId, number>>;
    severityPenaltyFactors?: Partial<Record<ScoringSeverity, number>>;
  };
}
