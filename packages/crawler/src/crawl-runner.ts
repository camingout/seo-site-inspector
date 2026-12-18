import { evaluateRobotsAccess } from './robots-parser.js';
import { fetchRobotsTxt, type RobotsFetchResult } from './robots-fetcher.js';
import { fetchSitemapTree, type SitemapTreeResult } from './sitemap-fetcher.js';
import { fetchHttpPage, type HttpFetchResult, type HttpFetcherOptions } from './http-fetcher.js';
import { parseHtmlPage, type ParsedPage } from './html-parser.js';
import { isWithinCrawlScope } from './url-scope.js';
import { normalizeUrl } from './url-normalizer.js';
import { UrlQueue, type UrlQueueItem, type UrlQueueSnapshot } from './url-queue.js';

export type CrawlMode = 'combined' | 'sitemap' | 'crawl';

export interface CrawlRunnerOptions {
  startUrl: string;
  mode?: CrawlMode;
  includeSubdomains?: boolean;
  maxPages?: number;
  concurrency?: number;
  timeoutMs?: number;
  maxHtmlBytes?: number;
  maxDepth?: number;
  maxRedirects?: number;
  userAgent?: string;
  snapshot?: UrlQueueSnapshot;
}

export interface CrawledPageResult {
  requestedUrl: string;
  finalUrl: string | null;
  depth: number;
  status: number | null;
  contentType: string | null;
  redirectChain: HttpFetchResult['redirectChain'];
  parsed: ParsedPage | null;
  error: string | null;
  skipReason: string | null;
}

export interface CrawlRunnerResult {
  startUrl: string;
  mode: CrawlMode;
  robots: RobotsFetchResult;
  sitemap: SitemapTreeResult | null;
  pages: CrawledPageResult[];
  queue: UrlQueueItem[];
  queueSnapshot: UrlQueueSnapshot;
  counts: ReturnType<UrlQueue['counts']>;
  crawlBlockedReason: string | null;
}

type FetchDocument = (url: string, options: HttpFetcherOptions) => Promise<HttpFetchResult>;

function boundedInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(Math.floor(value), max));
}

/**
 * Runs a bounded, robots-aware crawl. All network access goes through the
 * injected fetcher (SSRF-safe by default), making the runner deterministic in tests.
 */
export async function runCrawl(
  input: CrawlRunnerOptions,
  fetchDocument: FetchDocument = fetchHttpPage,
): Promise<CrawlRunnerResult> {
  const startUrl = normalizeUrl(input.startUrl);
  const mode = input.mode ?? 'combined';
  const includeSubdomains = input.includeSubdomains ?? false;
  const timeoutMs = boundedInteger(input.timeoutMs, 15_000, 1_000, 60_000);
  const maxHtmlBytes = boundedInteger(input.maxHtmlBytes, 5 * 1024 * 1024, 1_024, 20 * 1024 * 1024);
  const maxPages = boundedInteger(input.maxPages, 500, 1, 10_000);
  const maxDepth = boundedInteger(input.maxDepth, 10, 0, 100);
  const concurrency = boundedInteger(input.concurrency, 3, 1, 10);
  const userAgent = input.userAgent ?? 'SEO-Site-Inspector';

  const robots = await fetchRobotsTxt({ startUrl, timeoutMs, userAgent }, fetchDocument);
  const sitemap = mode === 'crawl' ? null : await fetchSitemapTree({
    startUrl,
    includeSubdomains,
    timeoutMs,
    userAgent,
    ...(robots.status === 'available' && robots.sitemapUrls.length > 0
      ? { sitemapUrls: robots.sitemapUrls }
      : {}),
  }, fetchDocument);

  const queue = new UrlQueue({ maxPages, maxDepth }, input.snapshot);
  if (input.snapshot) queue.recoverInterrupted();

  const seedUrls = new Map<string, { depth: number; source: string }>();
  if (mode !== 'sitemap') seedUrls.set(startUrl, { depth: 0, source: 'start_url' });
  if (sitemap) {
    for (const entry of sitemap.entries) {
      try {
        const url = normalizeUrl(entry.loc);
        if (isWithinCrawlScope(url, startUrl, includeSubdomains) && !seedUrls.has(url)) {
          seedUrls.set(url, { depth: 0, source: 'sitemap' });
        } else if (seedUrls.has(url)) {
          seedUrls.get(url)!.source = 'start_url+sitemap';
        }
      } catch {
        // Invalid sitemap locations are already retained by sitemap parsing.
      }
    }
  }

  let crawlBlockedReason: string | null = null;
  if (robots.status === 'unreachable') {
    crawlBlockedReason = 'robots.txt could not be verified; page crawling is paused.';
  } else if (robots.status === 'forbidden') {
    crawlBlockedReason = 'robots.txt returned HTTP 401/403; page crawling is blocked.';
  }

  for (const [url, seed] of seedUrls) {
    const item = queue.enqueue(url, seed.depth, seed.source);
    if (item.status !== 'queued') continue;
    if (robots.status === 'unreachable' || robots.status === 'forbidden') {
      queue.skip(url, crawlBlockedReason!);
    } else if (robots.status === 'available' && robots.parsed) {
      const decision = evaluateRobotsAccess(robots.parsed, url, userAgent);
      if (!decision.allowed) queue.skip(url, `Blocked by robots.txt rule: ${decision.matchedRule ?? 'disallow'}`);
    }
  }

  const pages: CrawledPageResult[] = [];
  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      const item = queue.claim();
      if (!item) return;

      try {
        const response = await fetchDocument(item.url, {
          startUrl,
          includeSubdomains,
          maxRedirects: boundedInteger(input.maxRedirects, 5, 0, 10),
          timeoutMs,
          maxBytes: maxHtmlBytes,
          userAgent,
        });
        const contentType = String(response.headers['content-type'] ?? '').toLowerCase();
        const isHtml = /(?:text\/html|application\/xhtml\+xml)/i.test(contentType);
        let parsed: ParsedPage | null = null;

        if (response.status >= 200 && response.status < 300 && isHtml) {
          parsed = parseHtmlPage(response.text, response.finalUrl);
          if (mode !== 'sitemap') for (const link of parsed.links) {
            if (!link.resolvedUrl || !isWithinCrawlScope(link.resolvedUrl, startUrl, includeSubdomains)) continue;
            const discovered = queue.enqueue(link.resolvedUrl, item.depth + 1, 'internal_link');
            if (discovered.status !== 'queued') continue;
            if (robots.status === 'available' && robots.parsed) {
              const decision = evaluateRobotsAccess(robots.parsed, discovered.url, userAgent);
              if (!decision.allowed) queue.skip(discovered.url, `Blocked by robots.txt rule: ${decision.matchedRule ?? 'disallow'}`);
            } else if (robots.status !== 'not_found') {
              queue.skip(discovered.url, 'Robots policy is unavailable; crawling is paused.');
            }
          }
        }

        pages.push({
          requestedUrl: item.url,
          finalUrl: response.finalUrl,
          depth: item.depth,
          status: response.status,
          contentType: contentType || null,
          redirectChain: response.redirectChain,
          parsed,
          error: null,
          skipReason: response.status >= 200 && response.status < 300 && !isHtml
            ? 'Response is not HTML; document was not parsed.'
            : null,
        });
        queue.complete(item.url);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown crawl error';
        pages.push({
          requestedUrl: item.url,
          finalUrl: null,
          depth: item.depth,
          status: null,
          contentType: null,
          redirectChain: [],
          parsed: null,
          error: message,
          skipReason: null,
        });
        queue.fail(item.url, message);
      }
    }
  });

  await Promise.all(workers);
  pages.sort((a, b) => a.depth - b.depth || a.requestedUrl.localeCompare(b.requestedUrl));

  return {
    startUrl,
    mode,
    robots,
    sitemap,
    pages,
    queue: queue.list(),
    queueSnapshot: queue.snapshot(),
    counts: queue.counts(),
    crawlBlockedReason,
  };
}
