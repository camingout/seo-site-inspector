import { fetchRobotsTxt, type RobotsFetchOptions, type RobotsFetchResult } from './robots-fetcher.js';
import { evaluateRobotsAccess, type RobotsDecision } from './robots-parser.js';
import { fetchSitemapTree, type SitemapFetchOptions, type SitemapTreeResult } from './sitemap-fetcher.js';
import type { HttpFetchResult, HttpFetcherOptions } from './http-fetcher.js';
import { normalizeUrl } from './url-normalizer.js';
import { isWithinCrawlScope } from './url-scope.js';

export type RobotsAccessStatus = 'allowed' | 'blocked' | 'unknown';

export interface SiteDiscoveryUrl {
  normalizedUrl: string;
  sources: Array<'start_url' | 'sitemap'>;
  sitemapLastmod?: string;
  robotsStatus: RobotsAccessStatus;
  robotsDecision: RobotsDecision | null;
}

export interface SiteDiscoveryOptions {
  startUrl: string;
  includeSubdomains?: boolean;
  maxSitemapDocuments?: number;
  timeoutMs?: number;
  userAgent?: string;
}

export interface SiteDiscoveryResult {
  robots: RobotsFetchResult;
  sitemap: SitemapTreeResult;
  urls: SiteDiscoveryUrl[];
  crawlReady: boolean;
  crawlBlockedReason: string | null;
}

type FetchDocument = (url: string, options: HttpFetcherOptions) => Promise<HttpFetchResult>;

/**
 * Coordinates robots.txt and sitemap discovery without fetching page HTML.
 * URLs with unknown robots policy are held back rather than crawled optimistically.
 */
export async function discoverSiteUrls(
  options: SiteDiscoveryOptions,
  fetchDocument?: FetchDocument,
): Promise<SiteDiscoveryResult> {
  const startUrl = normalizeUrl(options.startUrl);
  const robotsOptions: RobotsFetchOptions = {
    startUrl,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.userAgent === undefined ? {} : { userAgent: options.userAgent }),
  };
  const robots = await fetchRobotsTxt(robotsOptions, fetchDocument);
  const sitemapOptions: SitemapFetchOptions = {
    startUrl,
    includeSubdomains: options.includeSubdomains ?? false,
    maxDocuments: options.maxSitemapDocuments ?? 100,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.userAgent === undefined ? {} : { userAgent: options.userAgent }),
    ...(robots.status === 'available' && robots.sitemapUrls.length > 0
      ? { sitemapUrls: robots.sitemapUrls }
      : {}),
  };
  const sitemap = await fetchSitemapTree(sitemapOptions, fetchDocument);
  const candidates = new Map<string, { sources: Array<'start_url' | 'sitemap'>; sitemapLastmod?: string }>();
  candidates.set(startUrl, { sources: ['start_url'] });

  for (const entry of sitemap.entries) {
    let url: string;
    try {
      url = normalizeUrl(entry.loc);
    } catch {
      continue;
    }
    // Match initializeCrawl: sitemap entries outside the configured host/port
    // boundary must not be presented as crawl candidates.
    if (!isWithinCrawlScope(url, startUrl, options.includeSubdomains ?? false)) continue;
    const current = candidates.get(url);
    if (current) {
      if (!current.sources.includes('sitemap')) current.sources.push('sitemap');
      if (entry.lastmod && !current.sitemapLastmod) current.sitemapLastmod = entry.lastmod;
    } else {
      candidates.set(url, {
        sources: ['sitemap'],
        ...(entry.lastmod ? { sitemapLastmod: entry.lastmod } : {}),
      });
    }
  }

  const urls: SiteDiscoveryUrl[] = [...candidates.entries()].map(([normalizedUrl, value]) => {
    if (robots.status === 'forbidden') {
      return { normalizedUrl, ...value, robotsStatus: 'blocked', robotsDecision: null };
    }
    if (robots.status === 'unreachable') {
      return { normalizedUrl, ...value, robotsStatus: 'unknown', robotsDecision: null };
    }
    if (robots.status === 'not_found' || robots.status === 'unavailable') {
      return { normalizedUrl, ...value, robotsStatus: 'allowed', robotsDecision: null };
    }
    const decision = evaluateRobotsAccess(robots.parsed!, normalizedUrl, options.userAgent ?? 'SEO-Site-Inspector');
    return {
      normalizedUrl,
      ...value,
      robotsStatus: decision.allowed ? 'allowed' : 'blocked',
      robotsDecision: decision,
    };
  });

  // RFC 9309 treats ordinary 4xx responses (except 429) as unavailable policy;
  // crawling may proceed. 401/403 remain forbidden and 429/network/5xx pause.
  const policyReadable = robots.status === 'available' || robots.status === 'not_found' || robots.status === 'unavailable';
  const hasAllowedUrls = urls.some((item) => item.robotsStatus === 'allowed');
  const crawlReady = policyReadable && hasAllowedUrls;
  const crawlBlockedReason = robots.status === 'forbidden'
    ? 'robots.txt returned HTTP 401/403; crawling is blocked.'
    : robots.status === 'unreachable'
      ? 'robots.txt could not be verified; crawling is paused until the policy can be read.'
      : policyReadable && !hasAllowedUrls
        ? 'robots.txt disallows every discovered URL.'
        : null;

  return { robots, sitemap, urls, crawlReady, crawlBlockedReason };
}
