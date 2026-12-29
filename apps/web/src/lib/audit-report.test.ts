import { describe, expect, it } from 'vitest';
import type { ReportFinding } from '@seo-inspector/report-engine';
import {
  effectiveFindingSeverity,
  getFindingModulePages,
  getFindingModuleSeverities,
  getSitemapFindingDetails,
  isInternalLinkFinding,
  isProblemFinding,
  isReportSeverity,
  paginateReportFindings,
} from './audit-report.js';

function finding(check: string, severity: ReportFinding['severity']): ReportFinding {
  return {
    check,
    category: 'metadata',
    scope: 'page',
    status: 'failed',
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

describe('result-class severity policy', () => {
  it('promotes serious findings and excludes recommendation and heuristic findings', () => {
    const serious = finding('hreflang_reciprocity', 'warning');
    serious.resultClass = 'serious_problem';
    const recommendation = finding('missing_meta_description', 'error');
    recommendation.resultClass = 'recommendation';
    const heuristic = finding('title_quality', 'error');
    heuristic.resultClass = 'heuristic_signal';

    expect(effectiveFindingSeverity(serious)).toBe('error');
    expect(effectiveFindingSeverity(recommendation)).toBe('recommendation');
    expect(effectiveFindingSeverity(heuristic)).toBe('notice');
    expect(isProblemFinding(serious)).toBe(true);
    expect(isProblemFinding(recommendation)).toBe(false);
    expect(isProblemFinding(heuristic)).toBe(false);
  });
});

describe('internal link finding evidence', () => {
  it('exposes detail rows for every internal-link diagnostic category', () => {
    for (const check of [
      'internal_link_broken',
      'internal_link_redirect',
      'internal_link_target_blocked',
      'internal_link_target_unverified',
      'internal_link_target_status',
      'internal_link_not_crawled',
    ]) {
      expect(isInternalLinkFinding(check), check).toBe(true);
    }
    expect(isInternalLinkFinding('sitemap_duplicate_urls')).toBe(false);
  });
});

describe('sitemap finding evidence', () => {
  it('exposes duplicate URL groups and their source sitemaps', () => {
    const item = finding('sitemap_duplicate_urls', 'warning');
    item.evidence = [
      {
        url: 'https://example.com/',
        evidence: {
          duplicates: [
            {
              normalizedUrl: 'https://example.com/a',
              occurrenceCount: 2,
              sourceSitemaps: [
                'https://example.com/sitemap-a.xml',
                'https://example.com/sitemap-b.xml',
              ],
            },
          ],
        },
      },
    ];
    expect(getSitemapFindingDetails(item)).toEqual([
      {
        url: 'https://example.com/a',
        count: 2,
        sources: [],
        sourceSitemaps: ['https://example.com/sitemap-a.xml', 'https://example.com/sitemap-b.xml'],
        relatedUrls: [],
        finalUrl: null,
        redirectCount: null,
      },
    ]);
  });

  it('exposes redirected sitemap document destinations', () => {
    const item = finding('sitemap_document_redirect', 'warning');
    item.evidence = [
      {
        url: 'https://example.com/sitemap.xml',
        evidence: { finalUrl: 'https://cdn.example.com/sitemap.xml', redirectCount: 1 },
      },
    ];
    expect(getSitemapFindingDetails(item)).toMatchObject([
      {
        url: 'https://example.com/sitemap.xml',
        finalUrl: 'https://cdn.example.com/sitemap.xml',
        redirectCount: 1,
      },
    ]);
  });
});

describe('report module page mapping', () => {
  it('finds the first page for each module after applying the severity filter', () => {
    const items: ReportFinding[] = Array.from({ length: 205 }, (_, index) => ({
      check: 'finding_' + index,
      category: index === 204 ? 'Semantic structure' : 'Metadata',
      scope: 'page',
      status: 'failed',
      severity: index === 204 ? 'error' : 'warning',
      message: 'Finding ' + index,
      recommendation: null,
      occurrences: 1,
      affectedUrls: ['https://example.com/' + index],
      evidence: [],
    }));
    expect(getFindingModulePages(items, 100)).toEqual({ metadata: 1, semantic_structure: 3 });
    expect(getFindingModulePages(items, 100, 'error')).toEqual({ semantic_structure: 1 });
    expect(getFindingModuleSeverities(items)).toEqual({ semantic_structure: 'error' });
  });
});
