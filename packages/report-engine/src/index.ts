export const PACKAGE_NAME = '@seo-inspector/report-engine';

export { generateSeoAuditReport } from './report.js';
export type {
  GenerateReportInput,
  ReportAuditMetadata,
  ReportFinding,
  ReportFindingEvidence,
  ReportSummary,
  SeoAuditReport,
} from './types.js';
