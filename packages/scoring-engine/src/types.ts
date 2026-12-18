export type ScoringSeverity = 'critical' | 'error' | 'warning' | 'notice' | 'recommendation';

export type ScoringResultStatus = 'passed' | 'failed' | 'skipped' | 'insufficient_data';

export type ScoreModuleStatus = 'passed' | 'issues_found' | 'not_applicable' | 'not_tested' | 'insufficient_data';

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

export interface ScoringCheckResult {
  check: string;
  category: string;
  scope: 'page' | 'site' | 'link';
  severity: ScoringSeverity;
  status: ScoringResultStatus;
  url?: string | null;
  /** Optional explicit owner; when absent, category mapping is used. */
  scoringOwner?: ScoreModuleId;
}

export interface ScoringConfig {
  version: string;
  moduleWeights: Record<ScoreModuleId, number>;
  severityPenaltyFactors: Record<ScoringSeverity, number>;
  /** Minimum confidence is reserved for future evidence-aware rules. */
  minimumConfidence: number;
}

export interface ScoreModuleResult {
  module: ScoreModuleId;
  weight: number;
  score: number | null;
  penalty: number;
  status: ScoreModuleStatus;
  testedChecks: number;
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
