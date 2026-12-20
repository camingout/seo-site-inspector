import type { ReportFinding } from '@seo-inspector/report-engine';

export type ReportSeverity = ReportFinding['severity'];
export const REPORT_SEVERITIES: ReportSeverity[] = [
  'critical',
  'error',
  'warning',
  'notice',
  'recommendation',
];

export interface ReportFindingPage {
  findings: ReportFinding[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export function isReportSeverity(value: string): value is ReportSeverity {
  return REPORT_SEVERITIES.includes(value as ReportSeverity);
}

export function paginateReportFindings(
  findings: ReportFinding[],
  page: number,
  pageSize: number,
  severity: ReportSeverity | null = null,
): ReportFindingPage {
  if (!Number.isInteger(page) || page < 1) throw new RangeError('page must be a positive integer');
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new RangeError('pageSize must be an integer between 1 and 100');
  }

  const filtered = severity === null
    ? findings
    : findings.filter((finding) => finding.severity === severity);
  const total = filtered.length;
  const totalPages = Math.ceil(total / pageSize);
  const start = (page - 1) * pageSize;

  return {
    findings: filtered.slice(start, start + pageSize),
    page,
    pageSize,
    total,
    totalPages,
  };
}
