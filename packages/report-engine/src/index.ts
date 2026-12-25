export const PACKAGE_NAME = '@seo-inspector/report-engine';

export { generateSeoAuditReport } from './report.js';
export type {
  ActionableIssue,
  ActionableIssueCauseConfidence,
  GenerateReportInput,
  ReportAuditMetadata,
  ReportFinding,
  ReportFindingEvidence,
  ReportSummary,
  SitemapProfile,
  SeoAuditReport,
} from './types.js';
