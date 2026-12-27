import {
  fetchHttpPage,
  parseHtmlPage,
  type HttpFetchResult,
  type HttpFetcherOptions,
} from '@seo-inspector/crawler';
import { toProPageFacts } from './route-model.js';
import type { ProFetchedRoutePage } from './graph-traversal.js';

export interface ProRoutePageFetcherOptions {
  primaryOrigin: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  userAgent?: string;
  signal?: AbortSignal;
}

export type ProRouteDocumentFetcher = (url: string, options: HttpFetcherOptions) => Promise<HttpFetchResult>;

function normalizedOrigin(value: string): string {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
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
  return [...new Set([
    primary.origin,
    sibling.origin,
    new URL(primaryOrigin.replace(/^https:/u, 'http:')).origin,
    new URL(sibling.origin.replace(/^https:/u, 'http:')).origin,
  ])];
}

function isHtmlResponse(result: HttpFetchResult): boolean {
  const header = result.headers['content-type'];
  const contentType = Array.isArray(header) ? header.join(';') : header ?? '';
  return /(?:^|;)\s*(?:text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(contentType);
}

function isIndexable(metaRobots: string | null, xRobotsHeader: string | string[] | undefined): boolean {
  const directives = [metaRobots ?? '', ...(Array.isArray(xRobotsHeader) ? xRobotsHeader : [xRobotsHeader ?? ''])]
    .join(',').toLowerCase();
  return !/(?:^|[,\s])noindex(?:$|[,\s])/u.test(directives);
}

/**
 * Creates the production Pro fetch adapter. Every URL is fetched through the
 * crawler's DNS-pinned transport; apex/www redirects are explicitly allowlisted,
 * while cross-domain hreflang targets are restricted to their own origin.
 */
export function createProRoutePageFetcher(
  options: ProRoutePageFetcherOptions,
  fetchDocument: ProRouteDocumentFetcher = fetchHttpPage,
): (url: string, signal?: AbortSignal) => Promise<ProFetchedRoutePage> {
  const primaryOrigin = normalizedOrigin(options.primaryOrigin);
  const siteOrigins = allowedSiteOrigins(primaryOrigin);

  return async (inputUrl, signal) => {
    const target = new URL(inputUrl);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
      throw new TypeError('Pro route target must be a credential-free HTTP(S) URL');
    }

    const sameSite = siteOrigins.includes(target.origin);
    // The initial target must share its scheme/port with startUrl. Redirects
    // may then converge to the selected primary origin through the allowlist.
    const startUrl = target.origin;
    const alternateScheme = new URL(target.origin);
    alternateScheme.protocol = alternateScheme.protocol === 'https:' ? 'http:' : 'https:';
    const allowedRedirectOrigins = sameSite
      ? siteOrigins
      : [target.origin, alternateScheme.origin];

    const result = await fetchDocument(inputUrl, {
      startUrl,
      timeoutMs: options.timeoutMs ?? 15_000,
      maxBytes: options.maxBytes ?? 5 * 1024 * 1024,
      maxRedirects: options.maxRedirects ?? 5,
      userAgent: options.userAgent ?? 'SEO-Site-Inspector',
      allowedRedirectOrigins,
      ...(signal ?? options.signal ? { signal: signal ?? options.signal } : {}),
    });

    const header = result.headers['content-type'];
    const contentType = Array.isArray(header) ? header.join(';') : header ?? null;
    if (result.status !== 200 || !isHtmlResponse(result)) {
      return {
        requestedUrl: result.requestedUrl,
        finalUrl: result.finalUrl,
        status: result.status,
        contentType,
        pageFacts: null,
        internalLinks: [],
        indexable: null,
        canonicalUrl: null,
        redirectChain: result.redirectChain,
        failureReason: result.status !== 200
          ? 'HTTP status ' + result.status
          : 'Terminal response is not HTML',
      };
    }

    const parsed = parseHtmlPage(result.text, result.finalUrl, { includeDomBreadcrumbs: true });
    const xRobots = result.headers['x-robots-tag'];
    return {
      requestedUrl: result.requestedUrl,
      finalUrl: result.finalUrl,
      status: result.status,
      contentType,
      pageFacts: toProPageFacts(parsed),
      internalLinks: parsed.links
        .filter((link) => link.isInternal === true && link.resolvedUrl !== null && !link.rel.includes('nofollow'))
        .map((link) => link.resolvedUrl as string),
      indexable: isIndexable(parsed.metaRobots, xRobots),
      canonicalUrl: parsed.canonical,
      redirectChain: result.redirectChain,
      failureReason: null,
    };
  };
}
