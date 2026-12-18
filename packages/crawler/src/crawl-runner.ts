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

export interface ResolvedCrawlOptions {
  startUrl: string;
  mode: CrawlMode;
  includeSubdomains: boolean;
  maxPages: number;
  concurrency: number;
  timeoutMs: number;
  maxHtmlBytes: number;
  maxDepth: number;
  maxRedirects: number;
  userAgent: string;
}

/** Serializable state required to resume a crawl without repeating initialization. */
export interface CrawlSessionState {
  version: 1;
  options: ResolvedCrawlOptions;
  robots: RobotsFetchResult;
  sitemap: SitemapTreeResult | null;
  pages: CrawledPageResult[];
  queueSnapshot: UrlQueueSnapshot;
  crawlBlockedReason: string | null;
}

export interface CrawlBatchResult {
  state: CrawlSessionState;
  processed: number;
  hasMore: boolean;
}

function boundedInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(Math.floor(value), max));
}

function resolveOptions(input: CrawlRunnerOptions): ResolvedCrawlOptions {
  return {
    startUrl: normalizeUrl(input.startUrl),
    mode: input.mode ?? 'combined',
    includeSubdomains: input.includeSubdomains ?? false,
    timeoutMs: boundedInteger(input.timeoutMs, 15_000, 1_000, 60_000),
    maxHtmlBytes: boundedInteger(input.maxHtmlBytes, 5 * 1024 * 1024, 1_024, 20 * 1024 * 1024),
    maxPages: boundedInteger(input.maxPages, 500, 1, 10_000),
    maxDepth: boundedInteger(input.maxDepth, 10, 0, 100),
    concurrency: boundedInteger(input.concurrency, 3, 1, 10),
    maxRedirects: boundedInteger(input.maxRedirects, 5, 0, 10),
    userAgent: input.userAgent ?? 'SEO-Site-Inspector',
  };
}

/**
 * Performs one-time robots/sitemap discovery and creates a serializable crawl session.
 * The returned state contains everything needed by processCrawlBatch after persistence.
 */
export async function initializeCrawl(
  input: CrawlRunnerOptions,
  fetchDocument: FetchDocument = fetchHttpPage,
): Promise<CrawlSessionState> {
  const options = resolveOptions(input);
  const { startUrl, mode, includeSubdomains, timeoutMs, userAgent } = options;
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

  const queue = new UrlQueue({ maxPages: options.maxPages, maxDepth: options.maxDepth }, input.snapshot);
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
        // Invalid sitemap locations are retained by sitemap parsing.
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

  return {
    version: 1,
    options,
    robots,
    sitemap,
    pages: [],
    queueSnapshot: queue.snapshot(),
    crawlBlockedReason,
  };
}

/**
 * Processes at most batchSize URLs. Initialization is never repeated; callers can
 * persist state.queueSnapshot and state.pages between invocations.
 */
export async function processCrawlBatch(
  state: CrawlSessionState,
  batchSize = 25,
  fetchDocument: FetchDocument = fetchHttpPage,
): Promise<CrawlBatchResult> {
  if (state.version !== 1) throw new Error('Unsupported crawl session state version.');
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1_000) {
    throw new RangeError('Batch size must be an integer between 1 and 1000.');
  }

  const options = state.options;
  const { startUrl, mode, includeSubdomains, userAgent } = options;
  const queue = new UrlQueue({ maxPages: options.maxPages, maxDepth: options.maxDepth }, state.queueSnapshot);
  queue.recoverInterrupted();
  const claimed = queue.claimBatch(batchSize);
  const pages = [...state.pages];
  let nextIndex = 0;

  const processItem = async (item: UrlQueueItem): Promise<void> => {
    try {
      const response = await fetchDocument(item.url, {
        startUrl,
        includeSubdomains,
        maxRedirects: options.maxRedirects,
        timeoutMs: options.timeoutMs,
        maxBytes: options.maxHtmlBytes,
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
          if (state.robots.status === 'available' && state.robots.parsed) {
            const decision = evaluateRobotsAccess(state.robots.parsed, discovered.url, userAgent);
            if (!decision.allowed) queue.skip(discovered.url, `Blocked by robots.txt rule: ${decision.matchedRule ?? 'disallow'}`);
          } else if (state.robots.status !== 'not_found') {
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
  };

  const worker = async (): Promise<void> => {
    while (nextIndex < claimed.length) {
      const item = claimed[nextIndex++];
      if (!item) return;
      await processItem(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.concurrency, claimed.length) }, () => worker()));

  pages.sort((a, b) => a.depth - b.depth || a.requestedUrl.localeCompare(b.requestedUrl));
  const counts = queue.counts();
  const nextState: CrawlSessionState = {
    ...state,
    pages,
    queueSnapshot: queue.snapshot(),
  };
  return {
    state: nextState,
    processed: claimed.length,
    hasMore: counts.queued > 0 || counts.processing > 0,
  };
}

/** Backwards-compatible convenience API that drains the session in bounded batches. */
export async function runCrawl(
  input: CrawlRunnerOptions,
  fetchDocument: FetchDocument = fetchHttpPage,
): Promise<CrawlRunnerResult> {
  let state = await initializeCrawl(input, fetchDocument);
  let batch: CrawlBatchResult;
  do {
    batch = await processCrawlBatch(state, 1_000, fetchDocument);
    state = batch.state;
  } while (batch.hasMore);

  const queue = new UrlQueue(
    { maxPages: state.options.maxPages, maxDepth: state.options.maxDepth },
    state.queueSnapshot,
  );
  return {
    startUrl: state.options.startUrl,
    mode: state.options.mode,
    robots: state.robots,
    sitemap: state.sitemap,
    pages: state.pages,
    queue: queue.list(),
    queueSnapshot: state.queueSnapshot,
    counts: queue.counts(),
    crawlBlockedReason: state.crawlBlockedReason,
  };
}
