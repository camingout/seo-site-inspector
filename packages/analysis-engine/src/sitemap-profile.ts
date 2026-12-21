import type { SitemapTreeResult } from '@seo-inspector/crawler';
import type { SitemapProfile } from '@seo-inspector/report-engine';

/**
 * Summarizes only the sitemap facts already retained by the crawler.
 * Prefixes are deliberately hints, not language or content classifications.
 */
export function buildSitemapProfile(sitemap: SitemapTreeResult): SitemapProfile {
  const entries = sitemap.entries;
  const validLastmodCount = entries.filter((entry) => typeof entry.lastmod === 'string' && entry.lastmod.length > 0).length;
  const urlsetDocuments = new Set(
    sitemap.documents.filter((document) => document.type === 'urlset').map((document) => document.url),
  );
  // A sitemap index lastmod describes a child sitemap document, not a page URL.
  const invalidLastmodCount = sitemap.warnings.filter((warning) =>
    warning.code === 'invalid_lastmod' &&
    warning.sourceSitemap !== undefined &&
    urlsetDocuments.has(warning.sourceSitemap),
  ).length;
  const missingLastmodCount = Math.max(0, entries.length - validLastmodCount - invalidLastmodCount);
  const lastmodTimestamps = entries.flatMap((entry) => {
    if (!entry.lastmod) return [];
    const value = /^\\d{4}-\\d{2}-\\d{2}$/.test(entry.lastmod)
      ? entry.lastmod + 'T00:00:00.000Z'
      : entry.lastmod;
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? [timestamp] : [];
  });
  const oldestLastmod = lastmodTimestamps.length ? Math.min(...lastmodTimestamps) : null;
  const newestLastmod = lastmodTimestamps.length ? Math.max(...lastmodTimestamps) : null;
  const pathDepths = new Map<number, number>();
  const localePrefixes = new Map<string, number>();

  for (const entry of entries) {
    let url: URL;
    try {
      url = new URL(entry.loc);
    } catch {
      continue;
    }
    const segments = url.pathname.split('/').filter(Boolean);
    const depth = segments.length;
    pathDepths.set(depth, (pathDepths.get(depth) ?? 0) + 1);
    const firstSegment = segments[0]?.toLowerCase();
    if (firstSegment && /^[a-z]{2}(?:-[a-z]{2})?$/.test(firstSegment)) {
      localePrefixes.set(firstSegment, (localePrefixes.get(firstSegment) ?? 0) + 1);
    }
  }

  const fetchFailureCount = sitemap.failures.length;
  return {
    inventory: !sitemap.truncated && fetchFailureCount === 0 ? 'complete' : 'partial',
    sampledUrlCount: entries.length,
    documentCount: sitemap.documents.length,
    fetchFailureCount,
    truncated: sitemap.truncated,
    lastmod: {
      validCount: validLastmodCount,
      invalidCount: invalidLastmodCount,
      missingCount: missingLastmodCount,
      validCoveragePercent: entries.length === 0 ? 0 : Number((validLastmodCount / entries.length * 100).toFixed(1)),
      oldestAt: oldestLastmod === null ? null : new Date(oldestLastmod).toISOString(),
      newestAt: newestLastmod === null ? null : new Date(newestLastmod).toISOString(),
    },
    pathDepthDistribution: [...pathDepths.entries()]
      .sort(([a], [b]) => a - b)
      .map(([depth, urlCount]) => ({ depth, urlCount })),
    // Require at least two URLs before surfacing a prefix as a possible locale.
    localePrefixHints: [...localePrefixes.entries()]
      .filter(([, urlCount]) => urlCount >= 2)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([prefix, urlCount]) => ({ prefix, urlCount })),
  };
}
