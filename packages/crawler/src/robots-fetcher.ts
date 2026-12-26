import { fetchHttpPage, HttpFetcherError, type HttpFetchResult, type HttpFetcherOptions } from './http-fetcher.js';
import { parseRobotsTxt, type ParsedRobotsTxt } from './robots-parser.js';

export type RobotsFetchStatus = 'available' | 'not_found' | 'unavailable' | 'forbidden' | 'unreachable';

export interface RobotsFetchOptions {
  startUrl: string;
  timeoutMs?: number;
  maxBytes?: number;
  userAgent?: string;
  signal?: AbortSignal;
}

export interface RobotsFetchResult {
  url: string;
  finalUrl: string | null;
  httpStatus: number | null;
  status: RobotsFetchStatus;
  parsed: ParsedRobotsTxt | null;
  sitemapUrls: string[];
  failureReason: string | null;
}

/**
 * Fetches /robots.txt from the crawl origin.
 * 4xx responses mean the policy is unavailable; 401/403 remain conservatively
 * blocked, and 429 pauses crawling to respect rate limiting. Network errors and
 * 5xx responses are unreachable and must not be interpreted as permission to crawl.
 */
export async function fetchRobotsTxt(
  options: RobotsFetchOptions,
  fetchDocument: (url: string, fetchOptions: HttpFetcherOptions) => Promise<HttpFetchResult> = fetchHttpPage,
): Promise<RobotsFetchResult> {
  const origin = new URL(options.startUrl);
  const url = new URL('/robots.txt', origin).toString();
  const fetchOptions: HttpFetcherOptions = {
    startUrl: options.startUrl,
    timeoutMs: options.timeoutMs ?? 15_000,
    maxBytes: options.maxBytes ?? 512 * 1024,
    userAgent: options.userAgent ?? 'SEO-Site-Inspector',
    // RFC 9309 requires following at least five consecutive redirects, including across authorities.
    maxRedirects: 5,
    allowCrossOriginRedirects: true,
    ...(options.signal ? { signal: options.signal } : {}),
  };

  options.signal?.throwIfAborted();

  let response: HttpFetchResult;
  try {
    response = await fetchDocument(url, fetchOptions);
    options.signal?.throwIfAborted();
  } catch (error) {
    // Cancellation is control flow, not a robots availability result. Preserve it
    // so initialization cannot continue with an incomplete discovery snapshot.
    if (options.signal?.aborted) throw options.signal.reason ?? error;
    if (error instanceof HttpFetcherError && error.code === 'request_aborted') throw error;
    return {
      url, finalUrl: null, httpStatus: null, status: 'unreachable',
      parsed: null, sitemapUrls: [],
      failureReason: error instanceof HttpFetcherError || error instanceof Error ? error.message : 'Unknown robots.txt fetch error',
    };
  }

  if (response.status === 401 || response.status === 403) {
    return { url, finalUrl: response.finalUrl, httpStatus: response.status, status: 'forbidden', parsed: null, sitemapUrls: [], failureReason: null };
  }

  if (response.status >= 400 && response.status < 500 && response.status !== 429) {
    return { url, finalUrl: response.finalUrl, httpStatus: response.status, status: response.status === 404 ? 'not_found' : 'unavailable', parsed: null, sitemapUrls: [], failureReason: null };
  }

  if (response.status < 200 || response.status >= 300) {
    return {
      url, finalUrl: response.finalUrl, httpStatus: response.status, status: 'unreachable',
      parsed: null, sitemapUrls: [], failureReason: `HTTP status ${response.status}`,
    };
  }

  const parsed = parseRobotsTxt(response.text);
  return {
    url, finalUrl: response.finalUrl, httpStatus: response.status, status: 'available',
    parsed, sitemapUrls: parsed.sitemaps, failureReason: null,
  };
}
