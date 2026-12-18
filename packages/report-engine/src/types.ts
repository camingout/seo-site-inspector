import type { CheckResult } from '@seo-inspector/checks-engine';
import type { HealthScoreResult } from '@seo-inspector/scoring-engine';

export interface ReportAuditMetadata {
  id: string;
  siteUrl: string;
  startedAt: string;
  completedAt: string;
  totalPages: number;
  discoveredUrls: number;
  crawledPages: number;
}

export interface GenerateReportInput {
  audit: ReportAuditMetadata;
  generatedAt: string;
  checkResults: CheckResult[];
  healthScore: HealthScoreResult;
}

export interface ReportFindingEvidence {
  url: string;
  evidence: Record<string, unknown>;
}

export interface ReportFinding {
  check: string;
  category: string;
  scope: CheckResult['scope'];
  severity: CheckResult['severity'];
  message: string;
  recommendation: string | null;
  occurrences: number;
  affectedUrls: string[];
  evidence: ReportFindingEvidence[];
}

export interface ReportSummary {
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  skippedChecks: number;
  insufficientDataChecks: number;
  findingGroups: number;
  affectedPages: number;
}

export interface SeoAuditReport {
  schemaVersion: '1.0';
  generatedAt: string;
  audit: ReportAuditMetadata;
  summary: ReportSummary;
  healthScore: HealthScoreResult;
  findings: ReportFinding[];
  recommendations: Array<{
    check: string;
    severity: CheckResult['severity'];
    text: string;
    affectedUrls: string[];
  }>;
}
