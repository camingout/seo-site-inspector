import type { ReportFinding } from '@seo-inspector/report-engine';

export type ReportSeverity = ReportFinding['severity'];
export const REPORT_SEVERITIES: ReportSeverity[] = [
  'critical',
  'error',
  'warning',
  'notice',
  'recommendation',
];

export function effectiveFindingSeverity(
  finding: Pick<ReportFinding, 'severity' | 'resultClass'>,
): ReportSeverity {
  switch (finding.resultClass) {
    case 'critical_problem':
      return 'critical';
    case 'serious_problem':
      return 'error';
    case 'recommendation':
      return 'recommendation';
    case 'heuristic_signal':
    case 'coverage_note':
    case 'information':
      return 'notice';
    default:
      return finding.severity;
  }
}

export function isProblemFinding(
  finding: Pick<ReportFinding, 'severity' | 'resultClass'>,
): boolean {
  if (finding.resultClass !== undefined) {
    return (
      finding.resultClass === 'critical_problem' ||
      finding.resultClass === 'serious_problem'
    );
  }
  return finding.severity === 'critical' || finding.severity === 'error';
}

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
    const key =
      finding.check === 'sitemap_duplicate_urls'
        ? 'duplicates'
        : finding.check === 'sitemap_duplicate_documents'
          ? 'duplicates'
          : finding.check === 'sitemap_duplicate_references'
            ? 'duplicates'
            : finding.check === 'sitemap_document_aliases'
              ? 'aliases'
              : null;
    if (key) {
      const groups = Array.isArray(evidence[key]) ? evidence[key] : [];
      for (const group of groups) {
        if (typeof group !== 'object' || group === null) continue;
        const value = group as Record<string, unknown>;
        details.push({
          url:
            typeof value.normalizedUrl === 'string'
              ? value.normalizedUrl
              : typeof value.normalizedFinalUrl === 'string'
                ? value.normalizedFinalUrl
                : item.url,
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

const findingModuleByCategory: Record<string, string> = {
  crawlability: 'crawlability_indexability',
  indexability: 'crawlability_indexability',
  'http & status codes': 'http_status_availability',
  'http status': 'http_status_availability',
  canonical: 'canonical',
  metadata: 'metadata',
  'internal links': 'internal_links',
  'external links': 'internal_links',
  sitemap: 'sitemap',
  headings: 'headings',
  'semantic structure': 'semantic_structure',
  images: 'images',
  'structured data': 'structured_data',
  'international seo': 'international_seo',
};

export function findingModuleId(category: string): string | null {
  return findingModuleByCategory[category.trim().toLowerCase()] ?? null;
}

/** Returns the highest finding severity for each module across the filtered report. */
export function getFindingModuleSeverities(
  findings: ReportFinding[],
  severity: ReportSeverity | null = null,
): Record<string, ReportSeverity> {
  const rank: Record<ReportSeverity, number> = {
    critical: 0,
    error: 1,
    warning: 2,
    notice: 3,
    recommendation: 4,
  };
  const problemFindings = findings.filter(
    (finding) => finding.status !== 'insufficient_data' && isProblemFinding(finding),
  );
  const filtered =
    severity === null
      ? problemFindings
      : problemFindings.filter((finding) => effectiveFindingSeverity(finding) === severity);
  const severities: Record<string, ReportSeverity> = {};
  for (const finding of filtered) {
    const moduleId = findingModuleId(finding.category);
    if (
      moduleId !== null &&
      (severities[moduleId] === undefined ||
        rank[effectiveFindingSeverity(finding)] < rank[severities[moduleId]])
    ) {
      severities[moduleId] = effectiveFindingSeverity(finding);
    }
  }
  return severities;
}

/** Maps each module to the first findings page containing one of its findings. */
export function getFindingModulePages(
  findings: ReportFinding[],
  pageSize: number,
  severity: ReportSeverity | null = null,
): Record<string, number> {
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new RangeError('pageSize must be an integer between 1 and 100');
  }
  const filtered =
    severity === null
      ? findings
      : findings.filter((finding) => effectiveFindingSeverity(finding) === severity);
  const pages: Record<string, number> = {};
  filtered.forEach((finding, index) => {
    const moduleId = findingModuleId(finding.category);
    if (moduleId !== null && pages[moduleId] === undefined) {
      pages[moduleId] = Math.floor(index / pageSize) + 1;
    }
  });
  return pages;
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

  const filtered =
    severity === null
      ? findings
      : findings.filter((finding) => effectiveFindingSeverity(finding) === severity);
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
