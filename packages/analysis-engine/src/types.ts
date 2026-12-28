import type { CheckContext, CheckResult, CheckRunOptions } from '@seo-inspector/checks-engine';
import type { ReportAuditMetadata, SeoAuditReport } from '@seo-inspector/report-engine';
import type { CalculateHealthScoreInput, ScoreModuleId } from '@seo-inspector/scoring-engine';

/** Compact, serializable page context and standard findings for resumable analysis. */
export interface AnalyzedPageSnapshot {
  context: CheckContext;
  checkResults: CheckResult[];
}

export interface AnalyzeCrawledPagesInput {
  audit: ReportAuditMetadata;
  generatedAt: string;
  pages: CheckContext[];
  checkOptions?: CheckRunOptions;
  notApplicableModules?: ScoreModuleId[];
  scoringConfig?: CalculateHealthScoreInput['config'];
}

export interface IeaShadowCrawlEvaluation {
  mode: 'shadow';
  policyVersion: string;
  maxUrlBudget: 25;
  status: 'completed' | 'partial' | 'skipped';
  evaluatedPageCount: number;
  evaluations: Array<{
    url: string;
    observationId: string;
    selectedRole: string;
    confidence: string;
    normalizedScore: number;
    abstentionReason: string | null;
    hardGatesPassed: boolean;
    error?: string;
  }>;
  skippedReason?:
    'inventory_exceeds_budget' | 'template_selection_exceeds_budget' | 'no_parsed_pages';
}

export interface AuditAnalysisResult {
  report: SeoAuditReport;
  checkResults: CheckResult[];
  /** In-memory shadow diagnostics only; never included in the report or persisted. */
  ieaShadow?: IeaShadowCrawlEvaluation;
}
