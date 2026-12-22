import type { SitemapTreeResult } from '@seo-inspector/crawler';
import type { SitemapProfile } from '@seo-inspector/report-engine';

/**
 * Summarizes only the sitemap facts already retained by the crawler.
 * Prefixes are deliberately hints, not language or content classifications.
 */
export function buildSitemapProfile(sitemap: SitemapTreeResult): SitemapProfile {
  const entries = sitemap.entries;
  const urlsetDocuments = new Set(
    sitemap.documents.filter((document) => document.type === 'urlset').map((document) => document.url),
  );
  // Invalid page-level values are tracked by the parser. Index-level lastmod
  // warnings describe child sitemap documents and must not affect page counts.
  const invalidLastmodUrls = new Set(
    sitemap.warnings
      .filter((warning) =>
        warning.code === 'invalid_lastmod' &&
        warning.sourceSitemap !== undefined &&
        urlsetDocuments.has(warning.sourceSitemap),
      )
      .map((warning) => warning.url),
  );
  const validLastmodEntries = entries.filter((entry) =>
    typeof entry.lastmod === 'string' &&
    entry.lastmod.length > 0 &&
    !invalidLastmodUrls.has(entry.loc) &&
    Number.isFinite(Date.parse(entry.lastmod)),
  );
  const validLastmodCount = validLastmodEntries.length;
  const invalidLastmodCount = invalidLastmodUrls.size;
  const missingLastmodCount = Math.max(0, entries.length - validLastmodCount - invalidLastmodCount);
  const lastmodTimestamps = validLastmodEntries.flatMap((entry) => {
    const timestamp = Date.parse(entry.lastmod as string);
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

  // Out-of-scope references are intentionally ignored by this crawler. They do
  // not make the in-scope sitemap inventory incomplete and are not fetch failures.
  const fetchFailureCount = sitemap.failures.filter((failure) => failure.code !== 'outside_scope').length;
  return {
    inventory: !sitemap.truncated && fetchFailureCount === 0 ? 'complete' : 'partial',
    sampledUrlCount: entries.length,
    documentCount: sitemap.documents.length,
    fetchFailureCount,
    truncated: sitemap.truncated,
    ...(sitemap.fetchedAt ? { fetchedAt: sitemap.fetchedAt } : {}),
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
