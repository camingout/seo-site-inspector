import { normalizeUrl } from './url-normalizer.js';
import { isWithinCrawlScope } from './url-scope.js';
import { parseSitemap, type SitemapLocation } from './sitemap-parser.js';

export type DiscoverySource = 'start_url' | 'sitemap' | 'internal_link';

export interface DiscoveredUrl {
  normalizedUrl: string;
  sources: DiscoverySource[];
  sitemapLastmod?: string;
}

export interface DiscoveryInput {
  startUrl: string;
  sitemapXml?: string;
  /** Additional sitemap XML documents, keyed by their absolute sitemap URL. */
  sitemapDocuments?: Record<string, string>;
  internalLinks?: string[];
  includeSubdomains?: boolean;
  maxSitemapDocuments?: number;
}

function boundedInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(Math.floor(value), max));
}

export function discoverUrls(input: DiscoveryInput): DiscoveredUrl[] {
  const discovered = new Map<string, DiscoveredUrl>();
  let startUrl: string;
  try {
    startUrl = normalizeUrl(input.startUrl);
  } catch {
    return [];
  }
  const includeSubdomains = input.includeSubdomains ?? false;

  const add = (value: string, source: DiscoverySource, entry?: SitemapLocation) => {
    let normalizedUrl: string;
    try {
      normalizedUrl = normalizeUrl(value);
      if (!isWithinCrawlScope(normalizedUrl, startUrl, includeSubdomains)) return;
    } catch {
      return;
    }

    const existing = discovered.get(normalizedUrl);
    if (existing) {
      if (!existing.sources.includes(source)) existing.sources.push(source);
      if (entry?.lastmod && !existing.sitemapLastmod) existing.sitemapLastmod = entry.lastmod;
      return;
    }

    discovered.set(normalizedUrl, {
      normalizedUrl,
      sources: [source],
      ...(entry?.lastmod ? { sitemapLastmod: entry.lastmod } : {}),
    });
  };

  add(startUrl, 'start_url');

  if (input.sitemapXml) {
    const documents = new Map<string, string>();
    for (const [url, xml] of Object.entries(input.sitemapDocuments ?? {})) {
      try {
        documents.set(normalizeUrl(url), xml);
      } catch {
        // Ignore malformed sitemap document keys.
      }
    }

    const visited = new Set<string>();
    const pending = [input.sitemapXml];
    const maxDocuments = boundedInteger(input.maxSitemapDocuments, 100, 1, 500);
    let processed = 0;

    while (pending.length > 0 && processed < maxDocuments) {
      const xml = pending.shift();
      if (xml === undefined) continue;
      processed += 1;

      const sitemap = parseSitemap(xml);
      if (sitemap.type === 'urlset') {
        for (const entry of sitemap.entries) add(entry.loc, 'sitemap', entry);
        continue;
      }

      for (const entry of sitemap.entries) {
        let childUrl: string;
        try {
          childUrl = normalizeUrl(entry.loc);
        } catch {
          continue;
        }
        if (!isWithinCrawlScope(childUrl, startUrl, includeSubdomains) || visited.has(childUrl)) continue;
        visited.add(childUrl);
        const childXml = documents.get(childUrl);
        if (childXml !== undefined) pending.push(childXml);
      }
    }
  }

  for (const link of input.internalLinks ?? []) add(link, 'internal_link');

  return [...discovered.values()];
}
