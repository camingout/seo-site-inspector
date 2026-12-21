import type { ReportFinding } from '@seo-inspector/report-engine';

export type ReportSeverity = ReportFinding['severity'];
export const REPORT_SEVERITIES: ReportSeverity[] = [
  'critical',
  'error',
  'warning',
  'notice',
  'recommendation',
];

export interface SitemapFindingDetail {
  url: string;
  count: number | null;
  sources: string[];
  sourceSitemaps: string[];
  relatedUrls: string[];
  finalUrl: string | null;
  redirectCount: number | null;
}

const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

export function getSitemapFindingDetails(finding: ReportFinding): SitemapFindingDetail[] {
  const details: SitemapFindingDetail[] = [];
  for (const item of finding.evidence) {
    const evidence = item.evidence;
    const key = finding.check === 'sitemap_duplicate_urls' ? 'duplicates'
      : finding.check === 'sitemap_duplicate_documents' ? 'duplicates'
        : finding.check === 'sitemap_duplicate_references' ? 'duplicates'
          : finding.check === 'sitemap_document_aliases' ? 'aliases' : null;
    if (key) {
      const groups = Array.isArray(evidence[key]) ? evidence[key] : [];
      for (const group of groups) {
        if (typeof group !== 'object' || group === null) continue;
        const value = group as Record<string, unknown>;
        details.push({
          url: typeof value.normalizedUrl === 'string' ? value.normalizedUrl
            : typeof value.normalizedFinalUrl === 'string' ? value.normalizedFinalUrl : item.url,
          count: typeof value.occurrenceCount === 'number' ? value.occurrenceCount : null,
          sources: asStrings(value.sources),
          sourceSitemaps: asStrings(value.sourceSitemaps),
          relatedUrls: asStrings(value.requestedUrls),
          finalUrl: typeof value.normalizedFinalUrl === 'string' ? value.normalizedFinalUrl : null,
          redirectCount: null,
        });
      }
    } else if (finding.check === 'sitemap_document_redirect') {
      details.push({
        url: item.url,
        count: null,
        sources: [],
        sourceSitemaps: [],
        relatedUrls: [],
        finalUrl: typeof evidence.finalUrl === 'string' ? evidence.finalUrl : null,
        redirectCount: typeof evidence.redirectCount === 'number' ? evidence.redirectCount : null,
      });
    }
  }
  return details;
}

export function isInternalLinkFinding(check: string): boolean {
  return [
    'internal_link_broken',
    'internal_link_redirect',
    'internal_link_target_blocked',
    'internal_link_target_unverified',
    'internal_link_target_status',
    'internal_link_not_crawled',
  ].includes(check);
}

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
