import { describe, expect, it } from 'vitest';
import type { ReportFinding } from '@seo-inspector/report-engine';
import { isReportSeverity, paginateReportFindings } from './audit-report.js';

function finding(check: string, severity: ReportFinding['severity']): ReportFinding {
  return {
    check,
    category: 'metadata',
    scope: 'page',
    severity,
    message: check,
    recommendation: null,
    occurrences: 1,
    affectedUrls: ['https://example.com/' + check],
    evidence: [],
  };
}

describe('audit report pagination', () => {
  const findings = [
    finding('a', 'critical'),
    finding('b', 'error'),
    finding('c', 'warning'),
    finding('d', 'error'),
    finding('e', 'notice'),
  ];

  it('returns a stable page and total count', () => {
    expect(paginateReportFindings(findings, 2, 2)).toMatchObject({
      findings: [findings[2], findings[3]],
      page: 2,
      pageSize: 2,
      total: 5,
      totalPages: 3,
    });
  });

  it('filters by severity before pagination', () => {
    expect(paginateReportFindings(findings, 1, 1, 'error')).toMatchObject({
      findings: [findings[1]],
      total: 2,
      totalPages: 2,
    });
  });

  it('returns an empty page beyond the last page', () => {
    expect(paginateReportFindings(findings, 9, 2).findings).toEqual([]);
  });

  it('rejects invalid pagination values', () => {
    expect(() => paginateReportFindings(findings, 0, 10)).toThrow(RangeError);
    expect(() => paginateReportFindings(findings, 1, 101)).toThrow(RangeError);
  });

  it('recognizes only supported severity values', () => {
    expect(isReportSeverity('critical')).toBe(true);
    expect(isReportSeverity('urgent')).toBe(false);
  });
});
