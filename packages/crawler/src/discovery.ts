import { normalizeUrl } from './url-normalizer.js';
import { isWithinCrawlScope } from './url-scope.js';
import { parseSitemap, type SitemapLocation } from './sitemap-parser.js';

export type DiscoverySource = 'start_url' | 'sitemap' | 'internal_link' | 'structured_data_relationship';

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
  /**
   * Offline helper limit for sitemap XML documents already supplied in memory.
   * Defaults to 100 and is capped at 500; live network discovery uses the
   * stricter 12-document ceiling enforced by fetchSitemapTree.
   */
  maxSitemapDocuments?: number;
  /** Maximum number of unique URLs to retain. Defaults to 50,000 and is capped at 100,000. */
  maxUrls?: number;
}

export interface DiscoveryResult {
  urls: DiscoveredUrl[];
  /** True when a URL or sitemap-document limit prevented complete discovery. */
  truncated: boolean;
  processedSitemapDocuments: number;
}

function boundedInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(Math.floor(value), max));
}

/**
 * Discovers URLs with explicit resource limits and a completeness indicator.
 * It performs no network requests.
 */
export function discoverUrlsWithDiagnostics(input: DiscoveryInput): DiscoveryResult {
  const discovered = new Map<string, DiscoveredUrl>();
  let startUrl: string;
  try {
    startUrl = normalizeUrl(input.startUrl);
  } catch {
    return { urls: [], truncated: false, processedSitemapDocuments: 0 };
  }
  const includeSubdomains = input.includeSubdomains ?? false;
  const maxUrls = boundedInteger(input.maxUrls, 50_000, 1, 100_000);
  const maxDocuments = boundedInteger(input.maxSitemapDocuments, 100, 1, 500);
  let truncated = false;
  let urlLimitReached = false;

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

    if (discovered.size >= maxUrls) {
      truncated = true;
      urlLimitReached = true;
      return;
    }

    discovered.set(normalizedUrl, {
      normalizedUrl,
      sources: [source],
      ...(entry?.lastmod ? { sitemapLastmod: entry.lastmod } : {}),
    });
  };

  add(startUrl, 'start_url');

  let processedSitemapDocuments = 0;
  if (input.sitemapXml) {
    const documents = new Map<string, string>();
    let suppliedDocumentCount = 0;
    let suppliedDocumentsTruncated = false;
    const suppliedDocuments = input.sitemapDocuments ?? {};
    for (const url in suppliedDocuments) {
      if (!Object.prototype.hasOwnProperty.call(suppliedDocuments, url)) continue;
      if (suppliedDocumentCount >= maxDocuments) {
        suppliedDocumentsTruncated = true;
        break;
      }
      suppliedDocumentCount += 1;
      try {
        documents.set(normalizeUrl(url), suppliedDocuments[url] as string);
      } catch {
        // Ignore malformed sitemap document keys.
      }
    }

    const visited = new Set<string>();
    const pending = [input.sitemapXml];

    while (pending.length > 0 && processedSitemapDocuments < maxDocuments && !urlLimitReached) {
      const xml = pending.shift();
      if (xml === undefined) continue;
      processedSitemapDocuments += 1;

      const sitemap = parseSitemap(xml);
      if (sitemap.type === 'urlset') {
        for (const entry of sitemap.entries) {
          add(entry.loc, 'sitemap', entry);
          if (urlLimitReached) break;
        }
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
        else if (suppliedDocumentsTruncated) truncated = true;
      }
    }

    if (pending.length > 0 && processedSitemapDocuments >= maxDocuments) truncated = true;
  }

  if (!urlLimitReached) {
    for (const link of input.internalLinks ?? []) {
      add(link, 'internal_link');
      if (urlLimitReached) break;
    }
  }

  return { urls: [...discovered.values()], truncated, processedSitemapDocuments };
}

/**
 * Backwards-compatible URL-only helper. Prefer discoverUrlsWithDiagnostics
 * when callers need to know whether configured limits truncated discovery.
 */
export function discoverUrls(input: DiscoveryInput): DiscoveredUrl[] {
  return discoverUrlsWithDiagnostics(input).urls;
}
