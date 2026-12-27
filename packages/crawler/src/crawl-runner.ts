import { evaluateRobotsAccess } from './robots-parser.js';
import { fetchRobotsTxt, type RobotsFetchResult } from './robots-fetcher.js';
import { fetchSitemapTree, type SitemapTreeResult } from './sitemap-fetcher.js';
import { fetchHttpPage, type HttpFetchResult, type HttpFetcherOptions } from './http-fetcher.js';
import { parseHtmlPage, type ParsedPage } from './html-parser.js';
import { isWithinCrawlScope } from './url-scope.js';
import { normalizeUrl } from './url-normalizer.js';
import { UrlQueue, type UrlQueueItem, type UrlQueueSnapshot } from './url-queue.js';
import type { DiscoverySource } from './discovery.js';
import { createTemplateAuditPlan, expandTemplateAuditPlan, includeTemplateBreadcrumbGroup, includeTemplateHreflangGroup, MAX_TEMPLATE_AUDIT_PAGES, TEMPLATE_AUDIT_UNSELECTED_REASON, type TemplateAuditPlan } from './template-audit.js';

export const MAX_AUDIT_PAGES = 500;
export const EXPRESS_AUDIT_MAX_PAGES = 25;
export const MAX_STRUCTURED_RELATIONSHIP_TARGETS = 25;
export const MAX_HTTP_RETRY_ATTEMPTS = 3;
export const MAX_ORIGIN_COOLDOWN_MS = 60_000;
const HTTP_RETRY_STATUSES = new Set([429, 503]);

export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value || !value.trim()) return null;
  const raw = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const seconds = Number(raw);
    if (!Number.isFinite(seconds)) return null;
    return Math.max(0, Math.min(MAX_ORIGIN_COOLDOWN_MS, Math.round(seconds * 1_000)));
  }
  const timestamp = Date.parse(raw);
  if (!Number.isFinite(timestamp)) return null;
  return Math.max(0, Math.min(MAX_ORIGIN_COOLDOWN_MS, timestamp - now));
}

export interface ExpressAuditScope {
  kind: 'express';
  reason: 'robots_missing_and_sitemap_missing' | 'sitemap_inventory_incomplete' | 'site_exceeds_express_threshold';
  maxPages: 25;
  maxDepth: 1;
  selectionStrategy: 'homepage_then_first_unique_in_scope_links_in_document_order';
  message: string;
}

export class SitemapPageLimitError extends Error {
  constructor(pageCount: number, maxPages = MAX_AUDIT_PAGES) {
    super(`У sitemap знайдено ${pageCount} унікальних сторінок. Максимальний розмір сайту для аудиту — ${maxPages} сторінок.`);
    this.name = 'SitemapPageLimitError';
  }
}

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
  /** Disable the Express scope when initializing the independent Full session. */
  allowExpressFallback?: boolean;
  /** Initialize the standalone, globally bounded Template Deep Audit workflow. */
  templateDeepAudit?: boolean;
  /** Follow canonical, hreflang, ItemList and BreadcrumbList relationships; enabled by default. */
  followRelationshipTargets?: boolean;
  /** Cancels one-time robots/sitemap initialization, including active sitemap requests. */
  signal?: AbortSignal;
}

export interface CrawledPageResult {
  requestedUrl: string;
  finalUrl: string | null;
  depth: number;
  status: number | null;
  contentType: string | null;
  xRobotsTag?: string | null;
  observationCacheKey?: string;
  redirectChain: HttpFetchResult['redirectChain'];
  parsed: ParsedPage | null;
  error: string | null;
  skipReason: string | null;
  retryDiagnostics?: import('./url-queue.js').UrlRetryDiagnostic[];
}

export interface CrawlRunnerResult {
  startUrl: string;
  mode: CrawlMode;
  /** User-Agent used for every robots.txt policy decision in this crawl. */
  userAgent?: string;
  robots: RobotsFetchResult;
  /** Policy per exact origin (scheme, host, and port). */
  robotsByOrigin?: Record<string, RobotsFetchResult>;
  sitemap: SitemapTreeResult | null;
  pages: CrawledPageResult[];
  queue: UrlQueueItem[];
  queueSnapshot: UrlQueueSnapshot;
  counts: ReturnType<UrlQueue['counts']>;
  crawlBlockedReason: string | null;
  auditScope?: ExpressAuditScope;
  /** Final bounded template-discovery plan, including HTML-derived classifications. */
  templateAudit?: TemplateAuditSession;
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
  followRelationshipTargets?: boolean;
}

/** Serializable state required to resume a crawl without repeating initialization. */
export interface TemplateAuditDiagnosticEvent {
  sequence: number;
  at: string;
  type: 'initial_plan' | 'page_analyzed' | 'candidate_promoted' | 'hreflang_group_admitted' | 'budget_snapshot' | 'discovery_completed';
  summary: string;
  urls: string[];
  details: Record<string, string | number | boolean>;
}

export interface TemplateAuditSession {
  phase: 'discovery' | 'full_audit' | 'completed';
  plan: TemplateAuditPlan;
  discoveryMaxPages: number;
  fullAuditMaxPages: number;
  /** Bounded, durable decision timeline persisted with every crawl batch. */
  diagnostics?: TemplateAuditDiagnosticEvent[];
}

export interface CrawlSessionState {
  version: 1;
  options: ResolvedCrawlOptions;
  robots: RobotsFetchResult;
  /** Cached robots policies keyed by exact origin; optional for legacy persisted sessions. */
  robotsByOrigin?: Record<string, RobotsFetchResult>;
  sitemap: SitemapTreeResult | null;
  pages: CrawledPageResult[];
  queueSnapshot: UrlQueueSnapshot;
  crawlBlockedReason: string | null;
  /** Present only when discovery falls back to the deliberately limited Express Audit. */
  auditScope?: ExpressAuditScope;
  /** Durable two-stage template audit state; absent for ordinary and Express audits. */
  templateAudit?: TemplateAuditSession;
  /** Exact-origin HTTP 429/503 cooldown deadlines, persisted across worker batches. */
  originCooldowns?: Record<string, number>;
}

export interface CrawlBatchResult {
  state: CrawlSessionState;
  processedPages: CrawledPageResult[];
  changedQueueItems: UrlQueueItem[];
  newDiscoverySources: Array<{ url: string; source: DiscoverySource }>;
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
    maxPages: boundedInteger(input.maxPages, MAX_AUDIT_PAGES, 1, MAX_AUDIT_PAGES),
    maxDepth: boundedInteger(input.maxDepth, 10, 0, 100),
    concurrency: boundedInteger(input.concurrency, 3, 1, 10),
    maxRedirects: boundedInteger(input.maxRedirects, 5, 0, 10),
    userAgent: input.userAgent ?? 'SEO-Site-Inspector',
    followRelationshipTargets: input.followRelationshipTargets ?? true,
  };
}

function templateStructureSignature(page: ParsedPage): string {
  // Site-wide chrome is intentionally excluded: header, footer and nav
  // are not page-template distinctions for technical SEO analysis.
  const siteChrome = new Set(['header', 'footer', 'nav']);
  const presentElements = [...page.pageTemplateSignal.structuralFingerprint].sort();
  const landmarks = Object.keys(page.semanticStructure.landmarkCounts)
    .filter((name) => (page.semanticStructure.landmarkCounts[name] ?? 0) > 0 && !siteChrome.has(name))
    .sort();
  const headingLevels = [...new Set(page.headings.map((heading) => heading.level))].sort();
  return JSON.stringify({
    presentElements,
    landmarks,
    headingLevels,
    hasCanonical: Boolean(page.canonical),
    hasDescription: Boolean(page.metaDescription),
    hasHreflang: page.hreflang.length > 0,
  });
}

function hasNoFollowDirective(value: string | null | undefined): boolean {
  return (value ?? '').split(/[,\s:;]+/).some((directive) => {
    const normalizedDirective = directive.toLowerCase();
    return normalizedDirective === 'nofollow' || normalizedDirective === 'none';
  });
}

function countUniqueSitemapUrls(sitemap: SitemapTreeResult, startUrl?: string): number {
  const uniqueUrls = new Set<string>();
  for (const entry of sitemap.entries) {
    try {
      const url = normalizeUrl(entry.loc);
      // The product page cap applies to pages this crawler can actually visit.
      // Sitemap entries on arbitrary subdomains or external hosts are out of scope.
      if (!startUrl || isWithinCrawlScope(url, startUrl)) uniqueUrls.add(url);
    } catch {
      // Invalid sitemap locations are retained as sitemap diagnostics, not crawl candidates.
    }
  }
  return uniqueUrls.size;
}

/** Validates that a complete sitemap tree is available and within the product page limit. */
export function validateSitemapPageLimit(
  sitemap: SitemapTreeResult,
  maxPages = MAX_AUDIT_PAGES,
  startUrl?: string,
): void {
  // A bounded sample can still prove the site exceeds the product limit.
  // Check confirmed unique in-scope URLs before treating the remaining inventory
  // as incomplete; never turn a known >500 result into a generic sitemap error.
  const uniqueUrls = countUniqueSitemapUrls(sitemap, startUrl);
  if (uniqueUrls > maxPages) {
    throw new SitemapPageLimitError(uniqueUrls, maxPages);
  }

  // A partially readable sitemap may provide useful URLs, but cannot establish
  // that the inventory fits within the limit unless the full tree was inspected.
  if (sitemap.documents.length === 0 || sitemap.truncated) {
    throw new Error('Не вдалося повністю перевірити sitemap. Переконайтеся, що файл sitemap.xml доступний і всі вкладені sitemap завантажуються.');
  }
}

/**
 * Performs one-time robots/sitemap discovery and creates a serializable crawl session.
 * The returned state contains everything needed by processCrawlBatch after persistence.
 */
export async function initializeCrawl(
  input: CrawlRunnerOptions,
  fetchDocument: FetchDocument = fetchHttpPage,
): Promise<CrawlSessionState> {
  let options = resolveOptions(input);
  const { startUrl, mode, includeSubdomains, timeoutMs, userAgent } = options;
  input.signal?.throwIfAborted();
  const robots = await fetchRobotsTxt({ startUrl, timeoutMs, userAgent, ...(input.signal ? { signal: input.signal } : {}) }, fetchDocument);
  input.signal?.throwIfAborted();
  const robotsByOrigin: Record<string, RobotsFetchResult> = { [new URL(startUrl).origin]: robots };
  const sitemap = await fetchSitemapTree({
    startUrl,
    includeSubdomains,
    templateDeepAudit: input.templateDeepAudit ?? false,
    // Sitemap inventory must be independent from the crawl queue cap: inspect enough
    // entries to detect sites that exceed the product-wide 500-URL limit.
    maxEntries: 50_000,
    // Never mirror a large sitemap index: inspect one index and at most eleven
    // child documents. Aggregate budgets and a wall-clock deadline are enforced
    // inside fetchSitemapTree and are shared across every document.
    maxDocuments: 12,
    maxTotalCompressedBytes: 20 * 1024 * 1024,
    maxTotalDecompressedBytes: 30 * 1024 * 1024,
    maxDurationMs: 30_000,
    timeoutMs,
    userAgent,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(robots.status === 'available' && robots.sitemapUrls.length > 0
      ? { sitemapUrls: robots.sitemapUrls }
      : {}),
  }, fetchDocument);
  input.signal?.throwIfAborted();

  // Conservative fallback: when both standard discovery mechanisms are absent,
  // inspect only the homepage and direct links found there. This is not evidence
  // that the site is under development; it only limits what this audit can confirm.
  // A missing conventional /sitemap.xml probe is not an inventory failure
  // when robots.txt successfully declares an alternative sitemap. Other failures
  // (including failures in that alternative's child index) remain significant.
  const hasSuccessfulRobotsDeclaredSitemap = sitemap.references.some((reference) =>
    reference.source === 'robots_txt' &&
    reference.finalUrl !== null &&
    sitemap.documents.some((document) => document.finalUrl === reference.finalUrl),
  );
  const defaultSitemapReference = sitemap.references.find((reference) => reference.source === 'default');
  const sitemapInventoryFailures = sitemap.failures.filter((failure) => {
    const isMissingDefaultProbe = failure.code === 'http_error' &&
      failure.reason === 'HTTP status 404' &&
      defaultSitemapReference?.normalizedUrl === failure.url;
    return !(isMissingDefaultProbe && hasSuccessfulRobotsDeclaredSitemap);
  });
  const sitemapInventoryIncomplete = sitemap.truncated ||
    sitemapInventoryFailures.some((failure) => failure.code !== 'outside_scope');
  // A sitemap is confirmed absent only when the conventional probe received
  // HTTP 404 and no document or page entry was discovered. Timeouts, 5xx,
  // malformed XML, invalid declarations, and other failures are uncertainty,
  // not evidence that sitemap.xml is missing.
  const sitemapConfirmedMissing = sitemap.documents.length === 0 &&
    sitemap.entries.length === 0 &&
    !sitemap.truncated &&
    sitemap.failures.length > 0 &&
    sitemap.failures.every((failure) => failure.code === 'http_error' && failure.reason === 'HTTP status 404');
  const missingDiscovery = robots.status === 'not_found' && sitemapConfirmedMissing;
  const sitemapUrlCount = countUniqueSitemapUrls(sitemap, startUrl);
  const siteExceedsExpressThreshold = sitemapUrlCount > EXPRESS_AUDIT_MAX_PAGES;
  const useExpressFallback = !input.templateDeepAudit && input.allowExpressFallback !== false && (
    siteExceedsExpressThreshold ||
    (mode === 'combined' && (missingDiscovery || sitemapInventoryIncomplete))
  );
  const expressReason: ExpressAuditScope['reason'] = siteExceedsExpressThreshold
    ? 'site_exceeds_express_threshold'
    : missingDiscovery
      ? 'robots_missing_and_sitemap_missing'
      : 'sitemap_inventory_incomplete';
  const auditScope: ExpressAuditScope | undefined = useExpressFallback ? {
    kind: 'express',
    reason: expressReason,
    maxPages: EXPRESS_AUDIT_MAX_PAGES,
    maxDepth: 1,
    selectionStrategy: 'homepage_then_first_unique_in_scope_links_in_document_order',
    message: expressReason === 'site_exceeds_express_threshold'
      ? `У sitemap підтверджено ${sitemapUrlCount} унікальних сторінок. Спочатку виконується Express Audit на головній сторінці та до 24 прямих внутрішніх посиланнях; після нього автоматично продовжиться Full Audit.`
      : expressReason === 'robots_missing_and_sitemap_missing'
        ? 'Базові вимоги до SEO-підготовки сайту не забезпечені або не підтверджені. Express Audit перевіряє лише головну сторінку та до 24 унікальних внутрішніх посилань із неї; посилання з дочірніх сторінок не обходяться.'
        : 'Повний перелік сторінок із sitemap не вдалося підтвердити в межах лімітів збору. Це не означає, що сайт перевищує ліміт 500 URL. Express Audit перевіряє лише головну сторінку та до 24 унікальних внутрішніх посилань із неї; посилання з дочірніх сторінок не обходяться.',
  } : undefined;
  if (auditScope) {
    options = { ...options, mode: 'combined', maxPages: EXPRESS_AUDIT_MAX_PAGES, maxDepth: 1 };
  }

  // Enforce the sitemap inventory cap before fetching robots.txt from seed origins.
  // A large sitemap with many included subdomains must not trigger thousands of
  // policy requests before the audit is rejected.
  if (!input.templateDeepAudit && sitemapUrlCount > MAX_AUDIT_PAGES) {
    throw new SitemapPageLimitError(sitemapUrlCount);
  }

  const queue = new UrlQueue({ maxPages: options.maxPages, maxDepth: options.maxDepth }, input.snapshot);
  if (input.snapshot) queue.recoverInterrupted();

  const seedUrls = new Map<string, { depth: number; sources: DiscoverySource[] }>();
  // Reserve the bounded queue for sitemap inventory before adding the optional
  // start URL. Otherwise a 500-URL sitemap plus a start URL omitted from it
  // would silently drop the sitemap's final entry at the queue capacity.
  if (sitemap && (options.mode !== 'crawl' || input.templateDeepAudit) && !auditScope) {
    for (const entry of sitemap.entries) {
      try {
        const url = normalizeUrl(entry.loc);
        if (isWithinCrawlScope(url, startUrl, includeSubdomains) && !seedUrls.has(url)) {
          seedUrls.set(url, { depth: 0, sources: ['sitemap'] });
        }
      } catch {
        // Invalid sitemap locations are retained by sitemap parsing.
      }
    }
  }
  if (options.mode !== 'sitemap' || input.templateDeepAudit) {
    const existing = seedUrls.get(startUrl);
    if (existing) {
      if (!existing.sources.includes('start_url')) existing.sources.push('start_url');
    } else {
      seedUrls.set(startUrl, { depth: 0, sources: ['start_url'] });
    }
  }

  let crawlBlockedReason: string | null = null;
  if (robots.status === 'unreachable') {
    crawlBlockedReason = 'robots.txt could not be verified; page crawling is paused.';
  } else if (robots.status === 'forbidden') {
    crawlBlockedReason = 'robots.txt returned HTTP 401/403; page crawling is blocked.';
  }

  // Robots policy is scoped to an exact origin, not the root site.
  for (const url of seedUrls.keys()) {
    input.signal?.throwIfAborted();
    const origin = new URL(url).origin;
    if (!robotsByOrigin[origin]) {
      robotsByOrigin[origin] = await fetchRobotsTxt({
        startUrl: url,
        timeoutMs,
        userAgent,
        ...(input.signal ? { signal: input.signal } : {}),
      }, fetchDocument);
      input.signal?.throwIfAborted();
    }
  }

  let robotsAllowedSeedCount = 0;
  let robotsBlockedSeedCount = 0;
  for (const [url, seed] of seedUrls) {
    const firstSource = seed.sources[0];
    if (!firstSource) continue;
    const item = queue.enqueue(url, seed.depth, firstSource);
    for (const source of seed.sources.slice(1)) queue.discover(url, seed.depth, source);

    const originRobots = robotsByOrigin[new URL(url).origin]!;
    const robotsDecision = originRobots.status === 'available' && originRobots.parsed
      ? evaluateRobotsAccess(originRobots.parsed, url, userAgent)
      : null;
    if (robotsDecision) {
      if (robotsDecision.allowed) robotsAllowedSeedCount += 1;
      else robotsBlockedSeedCount += 1;
    }

    if (item.status !== 'queued') continue;
    if (originRobots.status === 'unreachable' || originRobots.status === 'forbidden') {
      queue.skip(url, originRobots.status === 'forbidden'
        ? 'robots.txt returned HTTP 401/403; page crawling is blocked.'
        : 'robots.txt could not be verified; page crawling is paused.');
    } else if (robotsDecision && !robotsDecision.allowed) {
      queue.skip(url, `Blocked by robots.txt rule: ${robotsDecision.matchedRule ?? 'disallow'}`);
    }
  }

  // A blocked policy on the start origin must not label the whole crawl as
  // blocked when another in-scope origin has at least one crawlable seed.
  if (queue.counts().queued > 0) crawlBlockedReason = null;

  if (
    robots.status === 'available' &&
    seedUrls.size > 0 &&
    robotsAllowedSeedCount === 0 &&
    robotsBlockedSeedCount === seedUrls.size
  ) {
    crawlBlockedReason = 'robots.txt disallows every discovered URL; page crawling is blocked.';
  }

  let queueSnapshot = queue.snapshot();
  let templateAudit: TemplateAuditSession | undefined;
  if (input.templateDeepAudit) {
    if (!sitemap || sitemap.entries.length === 0) {
      throw new Error('Для глибокого аудиту шаблонів потрібен доступний sitemap із URL сторінок.');
    }
    options = { ...options, followRelationshipTargets: true };
    const discoveryMaxPages = Math.min(MAX_TEMPLATE_AUDIT_PAGES, options.maxPages);
    const plan = createTemplateAuditPlan(sitemap.entries, startUrl, discoveryMaxPages);
    if (plan.inventoryUrlCount === 0 || plan.selectedUrlCount === 0) {
      throw new Error('У sitemap не знайдено придатних URL у межах основного домену.');
    }
    const selectedUrls = new Set(plan.templates.flatMap((group) => group.selectedUrls));
    const selectedOrder = new Map<string, number>(
      plan.templates.flatMap((group) => group.selectedUrls).map((url, index) => [url, index] as const),
    );
    const items = queueSnapshot.items.map((item) => {
      if (selectedUrls.has(item.url)) {
        const order = selectedOrder.get(item.url);
        if (order === undefined) return item;
        if (item.status === 'skipped' && item.skipReason === 'Maximum page count reached') {
          const promoted = {
            ...item,
            status: 'queued' as const,
            discoveredAt: order,
            updatedAt: Math.max(item.updatedAt, order),
          };
          delete promoted.skipReason;
          return promoted;
        }
        return {
          ...item,
          discoveredAt: order,
          updatedAt: Math.max(item.updatedAt, order),
        };
      }
      if (item.status !== 'queued') return item;
      return {
        ...item,
        status: 'skipped' as const,
        skipReason: TEMPLATE_AUDIT_UNSELECTED_REASON,
        updatedAt: Date.now(),
      };
    }).sort((a, b) =>
      (selectedOrder.get(a.url) ?? Number.MAX_SAFE_INTEGER) -
      (selectedOrder.get(b.url) ?? Number.MAX_SAFE_INTEGER) ||
      a.url.localeCompare(b.url),
    );
    queueSnapshot = new UrlQueue(
      { maxPages: options.maxPages, maxDepth: options.maxDepth },
      { ...queueSnapshot, items },
    ).snapshot();
    templateAudit = {
      phase: 'discovery',
      plan,
      discoveryMaxPages,
      fullAuditMaxPages: options.maxPages,
      diagnostics: [{
        sequence: 1,
        at: new Date().toISOString(),
        type: 'initial_plan',
        summary: 'Побудовано початковий план вибірки за URL-структурою sitemap.',
        urls: [...selectedUrls],
        details: {
          inventoryUrlCount: plan.inventoryUrlCount,
          selectedUrlCount: plan.selectedUrlCount,
          templateCount: plan.templates.length,
          pageBudget: discoveryMaxPages,
          remainingBudget: Math.max(0, discoveryMaxPages - plan.selectedUrlCount),
        },
      }],
    };
  }

  input.signal?.throwIfAborted();

  return {
    version: 1,
    options,
    robots,
    robotsByOrigin,
    sitemap,
    pages: [],
    queueSnapshot,
    crawlBlockedReason,
    ...(auditScope ? { auditScope } : {}),
    ...(templateAudit ? { templateAudit } : {}),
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
  signal?: AbortSignal,
): Promise<CrawlBatchResult> {
  if (state.version !== 1) throw new Error('Unsupported crawl session state version.');
  signal?.throwIfAborted();
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1_000) {
    throw new RangeError('Batch size must be an integer between 1 and 1000.');
  }

  const options = state.options;
  const { startUrl, mode, includeSubdomains, userAgent } = options;
  const queue = new UrlQueue({
    maxPages: state.templateAudit?.phase === 'discovery'
      ? state.templateAudit.discoveryMaxPages
      : options.maxPages,
    maxDepth: options.maxDepth,
  }, state.queueSnapshot);
  queue.recoverInterrupted();
  const beforeQueue = state.queueSnapshot;
  const pages = [...state.pages];
  const robotsByOrigin: Record<string, RobotsFetchResult> = {
    [new URL(startUrl).origin]: state.robots,
    ...(state.robotsByOrigin ?? {}),
  };
  const policyPromises = new Map<string, Promise<RobotsFetchResult>>();
  const ensureOriginRobots = (url: string): Promise<RobotsFetchResult> => {
    signal?.throwIfAborted();
    const origin = new URL(url).origin;
    if (robotsByOrigin[origin]) return Promise.resolve(robotsByOrigin[origin]!);
    const pending = policyPromises.get(origin);
    if (pending) return pending;
    const request = fetchRobotsTxt({ startUrl: url, timeoutMs: options.timeoutMs, userAgent, ...(signal ? { signal } : {}) }, fetchDocument)
      .then((policy) => { signal?.throwIfAborted(); robotsByOrigin[origin] = policy; return policy; })
      .finally(() => policyPromises.delete(origin));
    policyPromises.set(origin, request);
    return request;
  };
  const robotsRejection = (policy: RobotsFetchResult, url: string): string | null => {
    if (policy.status === 'forbidden') return 'robots.txt returned HTTP 401/403; page crawling is blocked.';
    if (policy.status === 'unreachable') return 'robots.txt could not be verified; page crawling is paused.';
    if (policy.status === 'available' && policy.parsed) {
      const decision = evaluateRobotsAccess(policy.parsed, url, userAgent);
      if (!decision.allowed) return 'Blocked by robots.txt rule: ' + (decision.matchedRule ?? 'disallow');
    }
    return null;
  };
  const processedPages: CrawledPageResult[] = [];
  const originCooldowns: Record<string, number> = { ...(state.originCooldowns ?? {}) };
  const waitForOriginCooldown = async (url: string): Promise<void> => {
    const origin = new URL(url).origin;
    const remaining = (originCooldowns[origin] ?? 0) - Date.now();
    if (remaining > 0) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          reject(signal?.reason ?? new Error('Crawl batch cancelled'));
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, remaining);
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    signal?.throwIfAborted();
    if ((originCooldowns[origin] ?? 0) <= Date.now()) delete originCooldowns[origin];
  };
  // Persisted page results make redirect-target deduplication work across batches.
  const processedFinalUrls = new Set(pages.flatMap((page) => page.finalUrl ? [page.finalUrl] : []));
  let nextTemplateAuditPlan = state.templateAudit?.plan;
  let nextIndex = 0;

  const processItem = async (item: UrlQueueItem): Promise<void> => {
    try {
      // A previously parsed redirect destination is already represented by its
      // original requested URL. Avoid fetching that destination again in a later batch.
      if (processedFinalUrls.has(item.url)) {
        const previouslyProcessed = pages.find((page) => page.finalUrl === item.url && page.status !== null);
        const pageResult: CrawledPageResult = {
          requestedUrl: item.url,
          finalUrl: item.url,
          depth: item.depth,
          status: previouslyProcessed?.status ?? null,
          contentType: previouslyProcessed?.contentType ?? null,
          xRobotsTag: previouslyProcessed?.xRobotsTag ?? null,
          redirectChain: [],
          parsed: null,
          error: previouslyProcessed?.error ?? null,
          skipReason: 'URL was already processed as the final destination of another request.',
        };
        pages.push(pageResult);
        processedPages.push(pageResult);
        queue.complete(item.url);
        return;
      }

      signal?.throwIfAborted();
      const itemRobots = await ensureOriginRobots(item.url);
      const itemRejection = robotsRejection(itemRobots, item.url);
      if (itemRejection) { queue.skip(item.url, itemRejection); return; }
      await waitForOriginCooldown(item.url);
      const response = await fetchDocument(item.url, {
        startUrl,
        includeSubdomains,
        maxRedirects: options.maxRedirects,
        timeoutMs: options.timeoutMs,
        maxBytes: options.maxHtmlBytes,
        userAgent,
        ...(signal ? { signal } : {}),
        validateRedirect: async (targetUrl: string) => {
          const targetRobots = await ensureOriginRobots(targetUrl);
          return robotsRejection(targetRobots, targetUrl);
        },
      });
      signal?.throwIfAborted();
      if (HTTP_RETRY_STATUSES.has(response.status)) {
        const rawRetryAfterValue = Object.entries(response.headers).find(([name]) => name.toLowerCase() === 'retry-after')?.[1];
        const rawRetryAfter = Array.isArray(rawRetryAfterValue) ? rawRetryAfterValue[0] ?? null : typeof rawRetryAfterValue === 'string' ? rawRetryAfterValue : null;
        const parsedCooldown = parseRetryAfter(rawRetryAfter);
        const canRetry = item.attempts < MAX_HTTP_RETRY_ATTEMPTS;
        const fallbackCooldown = Math.min(MAX_ORIGIN_COOLDOWN_MS, 2_000 * (2 ** Math.max(0, item.attempts - 1)));
        const cooldownMs = canRetry ? (parsedCooldown ?? fallbackCooldown) : 0;
        const exhausted = !canRetry;
        queue.recordRetryDiagnostic(item.url, {
          status: response.status as 429 | 503,
          attempt: item.attempts,
          retryAfter: rawRetryAfter,
          cooldownMs,
          reason: exhausted ? 'retry_budget_exhausted' : parsedCooldown !== null ? 'retry_after' : 'fallback_backoff',
          exhausted,
        });
        if (canRetry) {
          const origin = new URL(item.url).origin;
          originCooldowns[origin] = Math.max(originCooldowns[origin] ?? 0, Date.now() + cooldownMs);
          queue.fail(item.url, 'HTTP ' + response.status + '; retry scheduled after origin cooldown.');
          queue.retry(item.url);
          return;
        }
      }
      const isDuplicateFinalUrl = processedFinalUrls.has(response.finalUrl);
      processedFinalUrls.add(response.finalUrl);
      const contentType = String(response.headers['content-type'] ?? '').trim();
      const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
      const isHtml = mediaType === 'text/html' || mediaType === 'application/xhtml+xml';
      let parsed: ParsedPage | null = null;

      if (!isDuplicateFinalUrl && response.status >= 200 && response.status < 300 && response.status !== 206 && isHtml) {
        const parsedPage = response.parsedPage ?? parseHtmlPage(response.text, response.finalUrl);
        parsed = {
          ...parsedPage,
          // Keep link classification consistent with the crawler's configured scope.
          // In particular, included subdomains are internal even though their origin differs.
          links: parsedPage.links.map((link) => ({
            ...link,
            isInternal: link.resolvedUrl
              ? isWithinCrawlScope(link.resolvedUrl, startUrl, includeSubdomains)
              : null,
          })),
        };
        // A noindex page is still fetched and retained (especially when listed in
        // the sitemap), but its outgoing links must not expand the crawl frontier.
        const responseXRobotsTag = typeof response.headers['x-robots-tag'] === 'string'
          ? response.headers['x-robots-tag']
          : Array.isArray(response.headers['x-robots-tag'])
            ? response.headers['x-robots-tag'].join(', ')
            : null;
        // noindex controls indexing, not link following. Only nofollow (or
        // the combined "none" directive) should stop link discovery.
        const pageDisallowsFollowing = hasNoFollowDirective(parsed.metaRobots) ||
          hasNoFollowDirective(responseXRobotsTag);

        if (options.followRelationshipTargets &&
            (item.depth === 0 || state.templateAudit?.phase === 'discovery') &&
            !pageDisallowsFollowing) {
          const relationshipTargets = new Set<string>();
          const hreflangTargets = new Set<string>();
          const breadcrumbTargets = new Set<string>();
          const discovery = state.templateAudit?.phase === 'discovery';
          const relationshipUrls = discovery
            ? parsed.hreflang.map((alternate) => alternate.resolvedUrl)
            : [parsed.canonical, ...parsed.hreflang.map((alternate) => alternate.resolvedUrl)];
          for (const rawTarget of relationshipUrls) {
            if (!rawTarget) continue;
            try {
              const target = normalizeUrl(new URL(rawTarget, response.finalUrl).toString());
              if (isWithinCrawlScope(target, startUrl, includeSubdomains)) {
                relationshipTargets.add(target);
                hreflangTargets.add(target);
              }
            } catch {
              // Invalid canonical/hreflang targets remain visible to the SEO checks.
            }
          }
          // In Template Deep Audit, follow only BreadcrumbList ancestors during
          // discovery. ItemList is intentionally deferred: following it would
          // expand a category into many products and consume the sample budget.
          if (discovery) {
            for (const relationship of parsed.structuredDataRelationships ?? []) {
              if (relationship.kind !== 'breadcrumb') continue;
              try {
                const target = normalizeUrl(new URL(relationship.targetUrl, response.finalUrl).toString());
                if (target !== normalizeUrl(response.finalUrl) &&
                    isWithinCrawlScope(target, startUrl, includeSubdomains)) {
                  relationshipTargets.add(target);
                  breadcrumbTargets.add(target);
                }
              } catch {
                // Invalid or out-of-scope breadcrumb targets remain page evidence only.
              }
            }
          }
          const eligibleTargets: string[] = [];
          let hreflangGroupAllowed = true;
          for (const target of relationshipTargets) {
            const existing = queue.get(target);
            if (existing && ['queued', 'processing', 'completed', 'failed'].includes(existing.status)) continue;
            if (existing?.status === 'skipped' &&
                existing.skipReason !== TEMPLATE_AUDIT_UNSELECTED_REASON) {
              hreflangGroupAllowed = false;
              continue;
            }
            const targetRobots = await ensureOriginRobots(target);
            if (robotsRejection(targetRobots, target)) {
              hreflangGroupAllowed = false;
              continue;
            }
            eligibleTargets.push(target);
          }
          if (state.templateAudit?.phase === 'discovery') {
            // A locale group is indivisible: if any counterpart is blocked or
            // the full group cannot fit, admit none of its new URLs.
            const budget = state.templateAudit.discoveryMaxPages;
            const counts = queue.counts();
            const acceptedCount = counts.queued + counts.processing + counts.completed + counts.failed;
            const replacementCount = Math.max(0, acceptedCount + eligibleTargets.length - budget);
            const candidateGroups = state.templateAudit.plan.templates.flatMap((template) =>
              template.candidateGroups?.length
                ? template.candidateGroups
                : template.candidateUrls.map((url) => [url]),
            );
            const replaceableGroups = candidateGroups
              .map((group) => [...new Set(group)])
              .filter((group) => group.length > 0 && group.every((url) => {
                const candidate = queue.get(url);
                return candidate?.status === 'queued' &&
                  candidate.sources.includes('sitemap') &&
                  url !== startUrl &&
                  url !== item.url &&
                  !relationshipTargets.has(url) &&
                  candidate.skipReason !== TEMPLATE_AUDIT_UNSELECTED_REASON;
              }))
              .sort((a, b) =>
                Math.max(...b.map((url) => queue.get(url)?.discoveredAt ?? 0)) -
                Math.max(...a.map((url) => queue.get(url)?.discoveredAt ?? 0)),
              );
            const groupsToReplace: string[][] = [];
            let freedSlots = 0;
            for (const group of replaceableGroups) {
              if (freedSlots >= replacementCount) break;
              groupsToReplace.push(group);
              freedSlots += group.length;
            }
            if (hreflangGroupAllowed && freedSlots >= replacementCount) {
              const replacedUrls = groupsToReplace.flat();
              for (const url of replacedUrls) queue.skip(url, TEMPLATE_AUDIT_UNSELECTED_REASON);
              for (const target of eligibleTargets) queue.enqueue(target, item.depth + 1, 'internal_link');
              if (hreflangTargets.size > 0) {
                nextTemplateAuditPlan = includeTemplateHreflangGroup(
                  nextTemplateAuditPlan ?? state.templateAudit.plan,
                  item.url,
                  [...hreflangTargets],
                  replacedUrls,
                );
              }
              if (breadcrumbTargets.size > 0) {
                nextTemplateAuditPlan = includeTemplateBreadcrumbGroup(
                  nextTemplateAuditPlan ?? state.templateAudit.plan,
                  item.url,
                  [...breadcrumbTargets],
                  replacedUrls,
                );
              }
            }
          } else {
            for (const target of eligibleTargets) queue.enqueue(target, item.depth + 1, 'internal_link');
          }
        }

        // Structured-data relationships form a second discovery channel:
        // ItemList expands toward child/detail pages, while BreadcrumbList
        // can reveal parent category pages. Re-parse each fetched target and
        // repeat the process; UrlQueue deduplicates cycles and maxPages/maxDepth
        // keep the traversal bounded.
        if (options.followRelationshipTargets && !pageDisallowsFollowing && state.templateAudit?.phase !== 'discovery') {
          const structuredTargets = new Set<string>();
          for (const relationship of parsed.structuredDataRelationships ?? []) {
            try {
              const target = normalizeUrl(new URL(relationship.targetUrl, response.finalUrl).toString());
              if (target !== normalizeUrl(response.finalUrl) &&
                  isWithinCrawlScope(target, startUrl, includeSubdomains)) structuredTargets.add(target);
            } catch {
              // Malformed or out-of-scope relationship URLs remain page evidence only.
            }
          }
          // Keep relationship discovery bounded independently of the site's
          // full crawl limit. The marker is stored in the resumable queue snapshot,
          // so later batches cannot reset this 25-target discovery budget.
          let remainingRelationshipBudget = Math.max(
            0,
            MAX_STRUCTURED_RELATIONSHIP_TARGETS -
              queue.list().filter((queued) => queued.sources.includes('structured_data_relationship')).length,
          );
          for (const target of structuredTargets) {
            if (remainingRelationshipBudget <= 0) break;
            const existing = queue.get(target);
            if (existing?.sources.includes('structured_data_relationship')) continue;
            const targetRobots = await ensureOriginRobots(target);
            if (robotsRejection(targetRobots, target)) continue;
            // Recheck after the async robots lookup because other workers may
            // have reserved relationship targets while this worker was waiting.
            if (queue.list().filter((queued) => queued.sources.includes('structured_data_relationship')).length >=
                MAX_STRUCTURED_RELATIONSHIP_TARGETS) break;
            if (queue.get(target)?.sources.includes('structured_data_relationship')) continue;
            // Register the relationship source first. If the page cap is already
            // full, enqueue() must still admit the URL record and mark it skipped;
            // otherwise an internal_link overflow could leave a permanently
            // "discovered" item in resumable snapshots.
            queue.discover(target, item.depth + 1, 'structured_data_relationship');
            queue.enqueue(target, item.depth + 1, 'internal_link');
            remainingRelationshipBudget -= 1;
          }
        }

        if (mode !== 'sitemap' && !pageDisallowsFollowing && state.templateAudit?.phase !== 'discovery') for (const link of parsed.links) {
          if (link.linkKind !== 'anchor' && link.linkKind !== 'area') continue;
          // A link-level rel="nofollow" applies to this edge even when the
          // source document itself allows following other links.
          if (link.rel.includes('nofollow')) continue;
          if (!link.resolvedUrl || !isWithinCrawlScope(link.resolvedUrl, startUrl, includeSubdomains)) continue;

          // Check the cached policy before queue admission. Disallowed or unverifiable
          // destinations remain in the page's parsed link observations, but do not
          // consume queue memory, page capacity, or a crawl attempt.
          const discoveredRobots = await ensureOriginRobots(link.resolvedUrl);
          if (robotsRejection(discoveredRobots, link.resolvedUrl)) continue;

          queue.enqueue(link.resolvedUrl, item.depth + 1, 'internal_link');
        }
      }

      const pageResult: CrawledPageResult = {
        requestedUrl: item.url,
        finalUrl: response.finalUrl,
        depth: item.depth,
        status: response.status,
        contentType: contentType || null,
        xRobotsTag: typeof response.headers['x-robots-tag'] === 'string' ? response.headers['x-robots-tag'] : Array.isArray(response.headers['x-robots-tag']) ? response.headers['x-robots-tag'].join(', ') : null,
        ...(response.observationCacheKey ? { observationCacheKey: response.observationCacheKey } : {}),
        redirectChain: response.redirectChain,
        parsed,
        error: null,
        ...(queue.get(item.url)?.retryDiagnostics ? { retryDiagnostics: queue.get(item.url)!.retryDiagnostics! } : {}),
        skipReason: isDuplicateFinalUrl
          ? 'Final URL was already processed from another requested URL.'
          : response.status === 206
            ? 'HTTP 206 Partial Content; response is incomplete and was not parsed.'
            : response.status >= 200 && response.status < 300 && !isHtml
              ? 'Response is not HTML; document was not parsed.'
            : null,
      };
      pages.push(pageResult);
      processedPages.push(pageResult);
      queue.complete(item.url);
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      const message = error instanceof Error ? error.message : 'Unknown crawl error';
      const pageResult: CrawledPageResult = {
        requestedUrl: item.url,
        finalUrl: null,
        depth: item.depth,
        status: null,
        contentType: null,
        xRobotsTag: null,
        redirectChain: [],
        parsed: null,
        error: message,
        skipReason: null,
      };
      pages.push(pageResult);
      processedPages.push(pageResult);
      queue.fail(item.url, message);
    }
  };

  let claimed: UrlQueueItem[] = [];
  if (state.templateAudit?.phase === 'discovery') {
    // Process representatives sequentially within this batch so each page can
    // reserve a hreflang counterpart before the next sample is claimed. Keep
    // worst-case sequential fetch time below the same three-minute safety
    // budget used by the concurrent full-audit batch-size resolver.
    const discoveryBatchLimit = Math.min(
      batchSize,
      Math.max(1, Math.floor(180_000 / options.timeoutMs)),
    );
    for (let index = 0; index < discoveryBatchLimit; index += 1) {
      const item = queue.claim();
      if (!item) break;
      claimed.push(item);
      await processItem(item);
    }
  } else {
    claimed = queue.claimBatch(batchSize);
    const worker = async (): Promise<void> => {
      while (nextIndex < claimed.length) {
        const item = claimed[nextIndex++];
        if (!item) return;
        await processItem(item);
      }
    };
    await Promise.all(Array.from({ length: Math.min(options.concurrency, claimed.length) }, () => worker()));
  }

  signal?.throwIfAborted();
  if (!state.templateAudit && options.followRelationshipTargets && state.sitemap) {
    const plan = createTemplateAuditPlan(state.sitemap.entries, startUrl);
    for (const template of plan.templates) {
      if (template.candidateUrls.length <= template.selectedUrls.length) continue;
      const initialSampleFinished = template.selectedUrls.every((url) => {
        const item = queue.get(url);
        return !item || ['completed', 'failed', 'skipped'].includes(item.status);
      });
      if (!initialSampleFinished) continue;

      const initialPages = pages.filter((page) =>
        template.selectedUrls.includes(page.requestedUrl) && page.parsed !== null,
      );
      const initialSignatures = new Set(initialPages.map((page) => templateStructureSignature(page.parsed!)));
      if (initialSignatures.size <= 1) continue;
      const additionalPages = pages.filter((page) =>
        template.candidateUrls.includes(page.requestedUrl) &&
        !template.selectedUrls.includes(page.requestedUrl) &&
        page.parsed !== null,
      );
      // One adaptive expansion round is enough to confirm whether the
      // observed structural divergence repeats without turning this mode into a full crawl.
      if (additionalPages.length > 0) continue;

      const alreadySelectedCount = template.candidateUrls.filter((url) => {
        const item = queue.get(url);
        return item !== null && item.skipReason !== TEMPLATE_AUDIT_UNSELECTED_REASON;
      }).length;
      if (alreadySelectedCount >= 10) continue;
      const expansionCount = Math.min(2, 10 - alreadySelectedCount);
      const additionalUrls = template.candidateUrls.filter((url) =>
        queue.get(url)?.skipReason === TEMPLATE_AUDIT_UNSELECTED_REASON,
      ).slice(0, expansionCount);
      for (const url of additionalUrls) queue.enqueue(url, 0, 'internal_link');
    }
  }

  // Adapt the selected representatives using semantic HTML template signals.
  // Sampling stops once another representative confirms the same template;
  // additional candidates are fetched only when a new semantic variant appears.
  let nextTemplateAuditPhase = state.templateAudit?.phase;
  let adaptivePromotedUrls: string[] = [];
  if (state.templateAudit?.phase === 'discovery') {
    const discoveryCounts = queue.counts();
    const acceptedCount = discoveryCounts.queued + discoveryCounts.processing + discoveryCounts.completed + discoveryCounts.failed;
    const adaptive = expandTemplateAuditPlan(
      nextTemplateAuditPlan ?? state.templateAudit.plan,
      pages,
      queue.list().filter((item) => ['completed', 'failed', 'skipped'].includes(item.status)).map((item) => item.url),
      acceptedCount,
      state.templateAudit.discoveryMaxPages,
    );
    adaptivePromotedUrls = adaptive.promotedUrls;
    for (const url of adaptive.promotedUrls) {
      const existing = queue.get(url);
      if (existing?.status === 'skipped' && existing.skipReason === TEMPLATE_AUDIT_UNSELECTED_REASON) {
        queue.promote(url, TEMPLATE_AUDIT_UNSELECTED_REASON);
      }
      // A hreflang/relationship target may already have reserved this URL.
    }
    nextTemplateAuditPlan = adaptive.plan;
    const remainingDiscoveryCounts = queue.counts();
    if (remainingDiscoveryCounts.discovered === 0 && remainingDiscoveryCounts.queued === 0 && remainingDiscoveryCounts.processing === 0) {
      nextTemplateAuditPhase = 'completed';
    }
  }

  let nextTemplateAuditDiagnostics = state.templateAudit?.diagnostics ?? [];
  if (state.templateAudit?.phase === 'discovery') {
    const events = [...nextTemplateAuditDiagnostics];
    const appendEvent = (
      type: TemplateAuditDiagnosticEvent['type'],
      summary: string,
      urls: string[],
      details: Record<string, string | number | boolean>,
    ) => {
      events.push({
        sequence: (events.at(-1)?.sequence ?? 0) + 1,
        at: new Date().toISOString(),
        type,
        summary,
        urls: urls.slice(0, 25),
        details,
      });
    };

    for (const page of processedPages) {
      if (!page.parsed) continue;
      const signal = page.parsed.pageTemplateSignal;
      appendEvent(
        'page_analyzed',
        signal
          ? `Проаналізовано HTML: визначено сигнал шаблону «${signal.type}».`
          : 'Сторінку оброблено, але сигнал шаблону відсутній.',
        [page.requestedUrl],
        {
          templateType: signal?.type ?? 'unknown',
          confidence: signal?.confidence ?? 0,
          schemaTypeCount: signal?.schemaTypes.length ?? 0,
          evidenceCount: signal?.evidence.length ?? 0,
        },
      );
    }

    const loggedPromotions = new Set<string>();
    for (const promotedUrl of adaptivePromotedUrls) {
      const template = nextTemplateAuditPlan?.templates.find((item) =>
        item.candidateGroups?.some((group) => group.includes(promotedUrl)),
      );
      const group = template?.candidateGroups?.find((candidateGroup) => candidateGroup.includes(promotedUrl)) ?? [promotedUrl];
      const groupKey = JSON.stringify([...group].sort());
      if (loggedPromotions.has(groupKey)) continue;
      loggedPromotions.add(groupKey);
      appendEvent(
        'candidate_promoted',
        'Після завершення попередньої групи до вибірки додано наступну повну групу-кандидат.',
        group,
        {
          templateKey: template?.key ?? 'unknown',
          groupSize: group.length,
          reason: 'previous_representative_terminal_and_group_fits_remaining_budget',
        },
      );
    }

    const previousHreflang = new Set((state.templateAudit.plan.templates ?? [])
      .flatMap((template) => template.hreflangGroups ?? [])
      .map((group) => JSON.stringify([...group].sort())));
    for (const template of nextTemplateAuditPlan?.templates ?? []) {
      for (const group of template.hreflangGroups ?? []) {
        const key = JSON.stringify([...group].sort());
        if (!previousHreflang.has(key)) {
          appendEvent(
            'hreflang_group_admitted',
            'До вибірки атомарно додано мовну групу з HTML hreflang.',
            group,
            { templateKey: template.key, groupSize: group.length },
          );
          previousHreflang.add(key);
        }
      }
    }

    const afterCounts = queue.counts();
    const acceptedAfter = afterCounts.queued + afterCounts.processing + afterCounts.completed + afterCounts.failed;
    appendEvent(
      'budget_snapshot',
      'Зафіксовано стан вибірки після поточної ітерації.',
      [],
      {
        budget: state.templateAudit.discoveryMaxPages,
        accepted: acceptedAfter,
        remaining: Math.max(0, state.templateAudit.discoveryMaxPages - acceptedAfter),
        completed: afterCounts.completed,
        queued: afterCounts.queued,
        failed: afterCounts.failed,
        promotedThisIteration: adaptivePromotedUrls.length,
      },
    );
    if (nextTemplateAuditPhase === 'completed') {
      appendEvent(
        'discovery_completed',
        'Адаптивне виявлення шаблонів завершено: у черзі більше немає сторінок.',
        [],
        { accepted: acceptedAfter, budget: state.templateAudit.discoveryMaxPages },
      );
    }
    nextTemplateAuditDiagnostics = events.slice(-200);
  }

  pages.sort((a, b) => a.depth - b.depth || a.requestedUrl.localeCompare(b.requestedUrl));
  const nextQueueSnapshot = queue.snapshot();
  const previousByUrl = new Map(beforeQueue.items.map((item) => [item.url, item]));
  const changedQueueItems = nextQueueSnapshot.items.filter((item) =>
    JSON.stringify(previousByUrl.get(item.url)) !== JSON.stringify(item),
  );
  const previousSources = new Set(beforeQueue.items.flatMap((item) =>
    item.sources.map((source) => JSON.stringify([item.url, source])),
  ));
  const newDiscoverySources: Array<{ url: string; source: DiscoverySource }> = nextQueueSnapshot.items.flatMap((item) =>
    item.sources
      .filter((source): source is DiscoverySource =>
        (source === 'start_url' || source === 'sitemap' || source === 'internal_link' ||
          source === 'structured_data_relationship') &&
        !previousSources.has(JSON.stringify([item.url, source])),
      )
      .map((source) => ({ url: item.url, source })),
  );
  const counts = queue.counts();
  const nextState: CrawlSessionState = {
    ...state,
    robotsByOrigin,
    originCooldowns,
    pages,
    queueSnapshot: nextQueueSnapshot,
    ...(state.templateAudit && nextTemplateAuditPhase
      ? {
          templateAudit: {
            ...state.templateAudit,
            plan: nextTemplateAuditPlan ?? state.templateAudit.plan,
            phase: nextTemplateAuditPhase,
            diagnostics: nextTemplateAuditDiagnostics,
          },
        }
      : {}),
  };
  return {
    state: nextState,
    processedPages,
    changedQueueItems,
    newDiscoverySources,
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
    userAgent: state.options.userAgent,
    robots: state.robots,
    ...(state.robotsByOrigin ? { robotsByOrigin: state.robotsByOrigin } : {}),
    sitemap: state.sitemap,
    pages: state.pages,
    queue: queue.list(),
    queueSnapshot: state.queueSnapshot,
    counts: queue.counts(),
    crawlBlockedReason: state.crawlBlockedReason,
    ...(state.auditScope ? { auditScope: state.auditScope } : {}),
    ...(state.templateAudit ? { templateAudit: state.templateAudit } : {}),
  };
}
