import type { CheckContext, CheckResult, CheckRunOptions } from '@seo-inspector/checks-engine';
import type { ReportAuditMetadata, SeoAuditReport } from '@seo-inspector/report-engine';
import type { CalculateHealthScoreInput, ScoreModuleId } from '@seo-inspector/scoring-engine';

export interface AnalyzeCrawledPagesInput {
  audit: ReportAuditMetadata;
  generatedAt: string;
  pages: CheckContext[];
  checkOptions?: CheckRunOptions;
  notApplicableModules?: ScoreModuleId[];
  scoringConfig?: CalculateHealthScoreInput['config'];
}

export interface AuditAnalysisResult {
  report: SeoAuditReport;
  checkResults: CheckResult[];
}
