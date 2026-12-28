import {
  fetchRobotsTxt,
  type RobotsFetchOptions,
  type RobotsFetchResult,
} from './robots-fetcher.js';
import { evaluateRobotsAccess, type RobotsDecision } from './robots-parser.js';
import {
  fetchSitemapTree,
  type SitemapFetchOptions,
  type SitemapTreeResult,
} from './sitemap-fetcher.js';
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
  /** Requested sitemap document budget; the fetcher enforces a hard ceiling of 12. */
  maxSitemapDocuments?: number;
  maxDurationMs?: number;
  /** Absolute Pro execution deadline shared with preflight and graph traversal. */
  deadlineAt?: number;
  timeoutMs?: number;
  userAgent?: string;
  signal?: AbortSignal;
}

export interface SiteDiscoveryResult {
  robots: RobotsFetchResult;
  /** Robots policies keyed by exact origin (scheme, host, and port). */
  robotsByOrigin: Record<string, RobotsFetchResult>;
  sitemap: SitemapTreeResult;
  urls: SiteDiscoveryUrl[];
  crawlReady: boolean;
  crawlBlockedReason: string | null;
}

type FetchDocument = (url: string, options: HttpFetcherOptions) => Promise<HttpFetchResult>;

/**
 * Coordinates robots.txt and sitemap discovery without fetching page HTML.
 * Each candidate is evaluated against the robots policy for its exact origin.
 * URLs with unknown robots policy are held back rather than crawled optimistically.
 */
export async function discoverSiteUrls(
  options: SiteDiscoveryOptions,
  fetchDocument?: FetchDocument,
): Promise<SiteDiscoveryResult> {
  const startUrl = normalizeUrl(options.startUrl);
  const discoveryStartedAt = Date.now();
  const localDeadlineAt =
    discoveryStartedAt + Math.max(1, Math.floor(options.maxDurationMs ?? 30_000));
  const deadlineAt = Math.min(options.deadlineAt ?? Number.POSITIVE_INFINITY, localDeadlineAt);
  const remainingMs = (): number => Math.max(0, deadlineAt - Date.now());
  if (remainingMs() <= 0) throw new Error('execution_time_budget_reached');
  const robotsOptions: RobotsFetchOptions = {
    startUrl,
    timeoutMs: Math.max(1, Math.min(options.timeoutMs ?? 15_000, remainingMs())),
    ...(options.userAgent === undefined ? {} : { userAgent: options.userAgent }),
    ...(options.signal ? { signal: options.signal } : {}),
  };
  const robots = await fetchRobotsTxt(robotsOptions, fetchDocument);
  const sitemapRemainingMs = remainingMs();
  if (sitemapRemainingMs <= 0) throw new Error('execution_time_budget_reached');
  const sitemapOptions: SitemapFetchOptions = {
    startUrl,
    includeSubdomains: options.includeSubdomains ?? false,
    maxDocuments: options.maxSitemapDocuments ?? 12,
    maxDurationMs: Math.min(options.maxDurationMs ?? 30_000, sitemapRemainingMs),
    deadlineAt,
    timeoutMs: Math.max(1, Math.min(options.timeoutMs ?? 15_000, sitemapRemainingMs)),
    ...(options.userAgent === undefined ? {} : { userAgent: options.userAgent }),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(robots.status === 'available' && robots.sitemapUrls.length > 0
      ? { sitemapUrls: robots.sitemapUrls }
      : {}),
  };
  const sitemap = await fetchSitemapTree(sitemapOptions, fetchDocument);
  const candidates = new Map<
    string,
    { sources: Array<'start_url' | 'sitemap'>; sitemapLastmod?: string }
  >();
  candidates.set(startUrl, { sources: ['start_url'] });

  for (const entry of sitemap.entries) {
    let url: string;
    try {
      url = normalizeUrl(entry.loc);
    } catch {
      continue;
    }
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

  const robotsByOrigin: Record<string, RobotsFetchResult> = {
    [new URL(startUrl).origin]: robots,
  };
  const candidateUrls = [...candidates.keys()];
  const origins = [...new Set(candidateUrls.map((url) => new URL(url).origin))];
  await Promise.all(
    origins.map(async (origin) => {
      if (robotsByOrigin[origin]) return;
      const representativeUrl = candidateUrls.find((url) => new URL(url).origin === origin);
      if (!representativeUrl) return;
      const remaining = remainingMs();
      if (remaining <= 0) {
        robotsByOrigin[origin] = {
          url: new URL('/robots.txt', representativeUrl).toString(),
          finalUrl: null,
          httpStatus: null,
          status: 'unreachable',
          parsed: null,
          sitemapUrls: [],
          failureReason: 'Pro execution time budget reached before robots.txt could be fetched',
        };
        return;
      }
      robotsByOrigin[origin] = await fetchRobotsTxt(
        {
          startUrl: representativeUrl,
          timeoutMs: Math.max(1, Math.min(options.timeoutMs ?? 15_000, remaining)),
          ...(options.userAgent === undefined ? {} : { userAgent: options.userAgent }),
          ...(options.signal ? { signal: options.signal } : {}),
        },
        fetchDocument,
      );
    }),
  );

  const urls: SiteDiscoveryUrl[] = [...candidates.entries()].map(([normalizedUrl, value]) => {
    const originRobots = robotsByOrigin[new URL(normalizedUrl).origin]!;
    if (originRobots.status === 'forbidden') {
      return { normalizedUrl, ...value, robotsStatus: 'blocked', robotsDecision: null };
    }
    if (originRobots.status === 'unreachable') {
      return { normalizedUrl, ...value, robotsStatus: 'unknown', robotsDecision: null };
    }
    if (originRobots.status === 'not_found' || originRobots.status === 'unavailable') {
      return { normalizedUrl, ...value, robotsStatus: 'allowed', robotsDecision: null };
    }
    const decision = evaluateRobotsAccess(
      originRobots.parsed!,
      normalizedUrl,
      options.userAgent ?? 'SEO-Site-Inspector',
    );
    return {
      normalizedUrl,
      ...value,
      robotsStatus: decision.allowed ? 'allowed' : 'blocked',
      robotsDecision: decision,
    };
  });

  const hasAllowedUrls = urls.some((item) => item.robotsStatus === 'allowed');
  const hasUnknownUrls = urls.some((item) => item.robotsStatus === 'unknown');
  const crawlReady = hasAllowedUrls;
  const crawlBlockedReason = !hasAllowedUrls
    ? hasUnknownUrls
      ? 'robots.txt could not be verified for one or more origins; crawling is paused until the policy can be read.'
      : 'robots.txt disallows every discovered URL.'
    : null;

  return { robots, robotsByOrigin, sitemap, urls, crawlReady, crawlBlockedReason };
}
