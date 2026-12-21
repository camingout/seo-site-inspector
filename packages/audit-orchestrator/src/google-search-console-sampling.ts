export const GOOGLE_INSPECTION_MAX_URLS_PER_AUDIT = 50;

export type GoogleInspectionSampleSkipReason = 'invalid_url' | 'outside_property' | 'duplicate' | 'limit_reached';
export interface GoogleInspectionSampleInput {
  siteUrl: string;
  homepageUrl: string;
  sitemapUrls: string[];
  crawledUrls: string[];
  priorityUrls?: string[];
  maxUrls?: number;
}
export interface GoogleInspectionSample {
  siteUrl: string;
  urls: string[];
  maxUrls: number;
  selectionStrategy: 'homepage_then_priority_then_round_robin_sitemap_and_crawled';
  consideredCount: number;
  skipped: Record<GoogleInspectionSampleSkipReason, number>;
}

function normalizeDomainProperty(propertyValue: string): string | null {
  if (!propertyValue.startsWith('sc-domain:')) return null;
  const domain = propertyValue.slice(10).toLowerCase().replace(/^\.+|\.+$/g, '');
  const labels = domain.split('.');
  if (labels.length < 2 || labels.some((label) =>
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)
  )) return null;
  return domain;
}

/** Validates a URL-prefix or sc-domain Search Console property without network access. */
export function isValidGoogleSearchConsoleProperty(propertyValue: string): boolean {
  if (typeof propertyValue !== 'string' || !propertyValue.trim()) return false;
  const value = propertyValue.trim();
  if (value.startsWith('sc-domain:')) return normalizeDomainProperty(value) !== null;
  let property: URL;
  try { property = new URL(value); } catch { return false; }
  return ['http:', 'https:'].includes(property.protocol) &&
    !property.username && !property.password && !property.search && !property.hash &&
    value.endsWith('/');
}

/** Checks URL-prefix and sc-domain property membership without network access. */
export function isUrlWithinGoogleSearchConsoleProperty(urlValue: string, propertyValue: string): boolean {
  let url: URL;
  try { url = new URL(urlValue); } catch { return false; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) return false;
  const normalizedPropertyValue = propertyValue.trim();
  if (!isValidGoogleSearchConsoleProperty(normalizedPropertyValue)) return false;
  if (normalizedPropertyValue.startsWith('sc-domain:')) {
    const domain = normalizeDomainProperty(normalizedPropertyValue);
    const host = url.hostname.toLowerCase();
    return domain !== null && (host === domain || host.endsWith('.' + domain));
  }
  const property = new URL(normalizedPropertyValue);
  return url.origin === property.origin && url.pathname.startsWith(property.pathname);
}

function normalizeCandidate(value: string): string | null {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    return url.toString();
  } catch { return null; }
}

function roundRobin(left: string[], right: string[]): string[] {
  const result: string[] = [];
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (index < left.length) result.push(left[index]!);
    if (index < right.length) result.push(right[index]!);
  }
  return result;
}

/**
 * Builds a deterministic, property-bounded sample. The homepage is first,
 * explicitly prioritized URLs follow, then sitemap and crawled URLs alternate.
 * No API calls or quota consumption occur here.
 */
export function selectGoogleInspectionSample(input: GoogleInspectionSampleInput): GoogleInspectionSample {
  if (typeof input.siteUrl !== 'string' || !input.siteUrl.trim()) throw new TypeError('siteUrl is required');
  const maxUrls = input.maxUrls ?? GOOGLE_INSPECTION_MAX_URLS_PER_AUDIT;
  if (!Number.isInteger(maxUrls) || maxUrls < 1 || maxUrls > GOOGLE_INSPECTION_MAX_URLS_PER_AUDIT) {
    throw new RangeError('maxUrls must be an integer between 1 and 50');
  }
  const siteUrl = input.siteUrl.trim();
  if (!isValidGoogleSearchConsoleProperty(siteUrl)) {
    throw new TypeError('siteUrl must be a valid Search Console property');
  }

  const ordered = [
    input.homepageUrl,
    ...(input.priorityUrls ?? []),
    ...roundRobin(input.sitemapUrls ?? [], input.crawledUrls ?? []),
  ];
  const urls: string[] = [];
  const seen = new Set<string>();
  const skipped: Record<GoogleInspectionSampleSkipReason, number> = {
    invalid_url: 0, outside_property: 0, duplicate: 0, limit_reached: 0,
  };
  for (const candidate of ordered) {
    const normalized = normalizeCandidate(candidate);
    if (!normalized) { skipped.invalid_url += 1; continue; }
    if (seen.has(normalized)) { skipped.duplicate += 1; continue; }
    seen.add(normalized);
    if (!isUrlWithinGoogleSearchConsoleProperty(normalized, siteUrl)) {
      skipped.outside_property += 1;
      continue;
    }
    if (urls.length >= maxUrls) { skipped.limit_reached += 1; continue; }
    urls.push(normalized);
  }
  return {
    siteUrl,
    urls,
    maxUrls,
    selectionStrategy: 'homepage_then_priority_then_round_robin_sitemap_and_crawled',
    consideredCount: ordered.length,
    skipped,
  };
}
