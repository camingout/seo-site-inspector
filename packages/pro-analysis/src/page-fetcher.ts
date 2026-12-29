import { analyzeParsedPage } from '@seo-inspector/analysis-engine';
import {
  evaluateRobotsAccess,
  fetchHttpPage,
  fetchRobotsTxt,
  isWithinCrawlScope,
  parseHtmlPage,
  type HttpFetchResult,
  type HttpFetcherOptions,
} from '@seo-inspector/crawler';
import { toProPageFacts } from './route-model.js';
import type { ProFetchedRoutePage } from './graph-traversal.js';
import type { RobotsFetchResult } from '@seo-inspector/crawler';

export interface ProRoutePageFetcherOptions {
  primaryOrigin: string;
  timeoutMs?: number;
  /** Absolute deadline shared with the enclosing Pro execution. */
  deadlineAt?: number;
  maxBytes?: number;
  maxRedirects?: number;
  userAgent?: string;
  signal?: AbortSignal;
}

export type ProRouteDocumentFetcher = (
  url: string,
  options: HttpFetcherOptions,
) => Promise<HttpFetchResult>;

function normalizedOrigin(value: string): string {
  const url = new URL(value);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new TypeError('primaryOrigin must be a plain HTTP(S) origin');
  }
  return url.origin;
}

function allowedSiteOrigins(primaryOrigin: string): string[] {
  const primary = new URL(primaryOrigin);
  const siblingHost = primary.hostname.startsWith('www.')
    ? primary.hostname.slice(4)
    : 'www.' + primary.hostname;
  const sibling = new URL(primaryOrigin);
  sibling.hostname = siblingHost;
  return [
    ...new Set([
      primary.origin,
      sibling.origin,
      new URL(primaryOrigin.replace(/^https:/u, 'http:')).origin,
      new URL(sibling.origin.replace(/^https:/u, 'http:')).origin,
    ]),
  ];
}

function isHtmlResponse(result: HttpFetchResult): boolean {
  const header = result.headers['content-type'];
  const contentType = Array.isArray(header) ? header.join(';') : (header ?? '');
  return /(?:^|;)\s*(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(contentType);
}

function isIndexable(
  metaRobots: string | null,
  xRobotsHeader: string | string[] | undefined,
): boolean {
  const directives = [
    metaRobots ?? '',
    ...(Array.isArray(xRobotsHeader) ? xRobotsHeader : [xRobotsHeader ?? '']),
  ]
    .join(',')
    .toLowerCase();
  return !/(?:^|[,\s])noindex(?:$|[,\s])/u.test(directives);
}

/**
 * Creates the production Pro fetch adapter. Every URL is fetched through the
 * crawler's DNS-pinned transport; only the root host and its www equivalent
 * are allowed as targets and redirect destinations.
 */
export function createProRoutePageFetcher(
  options: ProRoutePageFetcherOptions,
  fetchDocument: ProRouteDocumentFetcher = fetchHttpPage,
): (url: string, signal?: AbortSignal) => Promise<ProFetchedRoutePage> {
  const primaryOrigin = normalizedOrigin(options.primaryOrigin);
  const siteOrigins = allowedSiteOrigins(primaryOrigin);
  const robotsCache = new Map<string, Promise<RobotsFetchResult>>();
  const remainingTimeoutMs = (): number => {
    const remaining =
      options.deadlineAt === undefined
        ? (options.timeoutMs ?? 15_000)
        : Math.min(options.timeoutMs ?? 15_000, options.deadlineAt - Date.now());
    if (remaining <= 0) throw new Error('execution_time_budget_reached');
    return Math.max(1, remaining);
  };

  const getRobotsPolicy = (origin: string, signal?: AbortSignal): Promise<RobotsFetchResult> => {
    const cached = robotsCache.get(origin);
    if (cached) return cached;
    const pending = fetchRobotsTxt(
      {
        startUrl: origin,
        timeoutMs: remainingTimeoutMs(),
        userAgent: options.userAgent ?? 'SEO-Site-Inspector',
        ...(signal ? { signal } : {}),
      },
      fetchDocument,
    );
    robotsCache.set(origin, pending);
    return pending;
  };

  return async (inputUrl, signal) => {
    signal?.throwIfAborted();
    remainingTimeoutMs();
    const target = new URL(inputUrl);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
      throw new TypeError('Pro route target must be a credential-free HTTP(S) URL');
    }

    const sameSite = siteOrigins.includes(target.origin);
    if (!sameSite) {
      throw new TypeError('Pro route target is outside the root/www host scope');
    }
    // The initial target must share its scheme/port with startUrl. Redirects
    // may then converge only between the selected root and www origins.
    const startUrl = target.origin;
    const allowedRedirectOrigins = siteOrigins;

    const robots = await getRobotsPolicy(target.origin, signal ?? options.signal);
    let robotsAllowed = robots.status === 'not_found';
    let robotsMatchedRule: string | null = null;
    if (robots.status === 'available' && robots.parsed) {
      const decision = evaluateRobotsAccess(
        robots.parsed,
        inputUrl,
        options.userAgent ?? 'SEO-Site-Inspector',
      );
      robotsAllowed = decision.allowed;
      robotsMatchedRule = decision.matchedRule;
    }
    if (!robotsAllowed) {
      const reason =
        robots.status === 'available'
          ? 'Blocked by robots.txt' + (robotsMatchedRule ? ': ' + robotsMatchedRule : '')
          : 'Robots policy is ' +
            robots.status +
            (robots.httpStatus ? ' (HTTP ' + robots.httpStatus + ')' : '');
      return {
        requestedUrl: inputUrl,
        finalUrl: inputUrl,
        status: 0,
        contentType: null,
        pageFacts: null,
        internalLinks: [],
        indexable: null,
        robotsAllowed: false,
        robotsStatus: robots.status === 'available' ? 'disallowed' : robots.status,
        robotsHttpStatus: robots.httpStatus,
        robotsMatchedRule,
        canonicalUrl: null,
        redirectChain: [],
        failureReason: reason,
      };
    }

    const result = await fetchDocument(inputUrl, {
      startUrl,
      timeoutMs: remainingTimeoutMs(),
      maxBytes: options.maxBytes ?? 5 * 1024 * 1024,
      maxRedirects: options.maxRedirects ?? 5,
      userAgent: options.userAgent ?? 'SEO-Site-Inspector',
      allowedRedirectOrigins,
      validateRedirect: async (redirectUrl) => {
        const redirectOrigin = new URL(redirectUrl).origin;
        const redirectRobots = await getRobotsPolicy(redirectOrigin, signal ?? options.signal);
        if (redirectRobots.status === 'not_found') return null;
        if (redirectRobots.status === 'available' && redirectRobots.parsed) {
          const decision = evaluateRobotsAccess(
            redirectRobots.parsed,
            redirectUrl,
            options.userAgent ?? 'SEO-Site-Inspector',
          );
          return decision.allowed
            ? null
            : 'Robots policy blocks redirect target' +
                (decision.matchedRule ? ': ' + decision.matchedRule : '');
        }
        return 'Robots policy is ' + redirectRobots.status;
      },
      ...((signal ?? options.signal) ? { signal: signal ?? options.signal } : {}),
    });

    const header = result.headers['content-type'];
    const contentType = Array.isArray(header) ? header.join(';') : (header ?? null);
    const xRobots = result.headers['x-robots-tag'];
    const xRobotsTag = Array.isArray(xRobots) ? xRobots.join(', ') : (xRobots ?? null);
    if (result.status !== 200 || !isHtmlResponse(result)) {
      return {
        requestedUrl: result.requestedUrl,
        finalUrl: result.finalUrl,
        status: result.status,
        contentType,
        pageFacts: null,
        xRobotsTag,
        internalLinks: [],
        indexable: null,
        robotsAllowed: true,
        robotsStatus: robots.status,
        robotsHttpStatus: robots.httpStatus,
        robotsMatchedRule,
        canonicalUrl: null,
        redirectChain: result.redirectChain,
        failureReason:
          result.status !== 200 ? 'HTTP status ' + result.status : 'Terminal response is not HTML',
      };
    }

    const parsed = parseHtmlPage(result.text, result.finalUrl, { includeDomBreadcrumbs: true });
    const pageAnalysis = analyzeParsedPage(parsed);
    return {
      requestedUrl: result.requestedUrl,
      finalUrl: result.finalUrl,
      status: result.status,
      contentType,
      pageFacts: toProPageFacts(parsed),
      xRobotsTag,
      templateSignal: parsed.pageTemplateSignal,
      pageAnalysis,
      // Only navigational document links belong in Discovery's page queue.
      // <link> elements also contain stylesheets, icons, preloads, canonical and
      // hreflang declarations; those are retained in pageFacts and handled by
      // their dedicated relationship paths, never treated as crawlable pages.
      internalLinks: parsed.links
        .filter(
          (link) =>
            (link.linkKind === 'anchor' || link.linkKind === 'area') &&
            link.resolvedUrl !== null &&
            (link.isInternal === true || isWithinCrawlScope(link.resolvedUrl, result.finalUrl)) &&
            !link.rel.includes('nofollow'),
        )
        .map((link) => link.resolvedUrl as string),
      indexable: isIndexable(parsed.metaRobots, xRobots),
      robotsAllowed: true,
      robotsStatus: robots.status,
      robotsHttpStatus: robots.httpStatus,
      robotsMatchedRule,
      canonicalUrl: parsed.canonical,
      redirectChain: result.redirectChain,
      failureReason: null,
    };
  };
}
