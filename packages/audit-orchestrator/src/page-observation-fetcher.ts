import { randomUUID } from 'node:crypto';
import {
  createPageObservationCacheKey,
  type PageFetchPolicy,
} from '@seo-inspector/shared';
import {
  fetchHttpPage,
  normalizeUrl,
  type HttpFetchResult,
  type HttpFetcherOptions,
  parseHtmlPage,
  type ParsedPage,
} from '@seo-inspector/crawler';
import type { PostgresPageObservationRepository } from '@seo-inspector/database';

type ObservationRepository = Pick<
  PostgresPageObservationRepository,
  'claim' | 'complete' | 'abandon' | 'renew'
>;

interface StoredHttpResponse {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  headers: HttpFetchResult['headers'];
  parsedPage: ParsedPage | null;
  redirectChain: HttpFetchResult['redirectChain'];
}

function serializeResponse(response: HttpFetchResult): StoredHttpResponse {
  // Persist only response metadata consumed by the crawler. In particular,
  // never retain unrelated headers such as Set-Cookie in the shared cache.
  const headers: HttpFetchResult['headers'] = {};
  const contentType = response.headers['content-type'];
  const xRobotsTag = response.headers['x-robots-tag'];
  if (contentType !== undefined) headers['content-type'] = contentType;
  if (xRobotsTag !== undefined) headers['x-robots-tag'] = xRobotsTag;

  return {
    requestedUrl: response.requestedUrl,
    finalUrl: response.finalUrl,
    status: response.status,
    headers,
    parsedPage: response.parsedPage ?? null,
    redirectChain: response.redirectChain,
  };
}

function restoreResponse(value: Record<string, unknown>): HttpFetchResult {
  const response = value as unknown as StoredHttpResponse;
  if (
    typeof response.requestedUrl !== 'string' ||
    typeof response.finalUrl !== 'string' ||
    !Number.isInteger(response.status) ||
    !(response.parsedPage === null || (response.parsedPage !== undefined && typeof response.parsedPage === 'object')) ||
    !response.headers || typeof response.headers !== 'object' ||
    !Array.isArray(response.redirectChain)
  ) {
    throw new Error('Stored page observation has an invalid HTTP response envelope');
  }
  return {
    requestedUrl: response.requestedUrl,
    finalUrl: response.finalUrl,
    status: response.status,
    headers: response.headers,
    // The persisted observation contains parsed facts, not a second copy of the HTML.
    body: Buffer.alloc(0),
    text: '',
    parsedPage: response.parsedPage,
    redirectChain: response.redirectChain,
  };
}

function requestPolicy(options: HttpFetcherOptions): PageFetchPolicy {
  return {
    userAgent: options.userAgent ?? 'SEO-Site-Inspector',
    // Parsed facts are reusable only while the deterministic HTML parser contract is unchanged.
    parserVersion: 'html-parser-v1',
    redirectPolicyVersion: [
      'crawler-redirect-v1',
      options.startUrl,
      options.includeSubdomains ? 'include-subdomains' : 'root-host-only',
      options.allowCrossOriginRedirects ? 'cross-origin' : 'same-policy',
    ].join(':'),
    maxRedirects: options.maxRedirects ?? 5,
    requestHeadersFingerprint: 'default-headers-v1',
    timeoutMs: options.timeoutMs ?? 15_000,
    maxResponseBytes: options.maxBytes ?? 5 * 1024 * 1024,
  };
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Page observation wait cancelled'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(signal?.reason ?? new Error('Page observation wait cancelled'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Shares immutable page HTTP observations across crawl sessions belonging to
 * one audit. Robots/sitemap requests bypass this cache; page requests are
 * identified by the crawler's redirect-policy callback.
 */
export function createAuditScopedPageFetcher(input: {
  auditId: string;
  repository: ObservationRepository;
  fetchDocument?: (url: string, options: HttpFetcherOptions) => Promise<HttpFetchResult>;
  waitPollMs?: number;
  maxWaitMs?: number;
}): (url: string, options: HttpFetcherOptions) => Promise<HttpFetchResult> {
  if (!input.auditId.trim()) throw new TypeError('auditId must be non-empty');
  const fetchDocument = input.fetchDocument ?? fetchHttpPage;
  const waitPollMs = input.waitPollMs ?? 200;
  const maxWaitMs = input.maxWaitMs ?? 110_000;
  if (!Number.isInteger(waitPollMs) || waitPollMs < 25 || waitPollMs > 2_000) {
    throw new RangeError('waitPollMs must be between 25 and 2000');
  }
  if (!Number.isInteger(maxWaitMs) || maxWaitMs < 1_000 || maxWaitMs > 120_000) {
    throw new RangeError('maxWaitMs must be between 1000 and 120000');
  }

  return async (url, options) => {
    // Initialization and robots policy requests do not carry validateRedirect.
    // They retain their existing behavior and are not stored as page snapshots.
    if (!options.validateRedirect) return fetchDocument(url, options);

    const normalizedRequestedUrl = normalizeUrl(url);
    const policy = requestPolicy(options);
    const cacheKey = createPageObservationCacheKey({
      auditId: input.auditId,
      normalizedRequestedUrl,
      policy,
    });
    const waitDeadline = Date.now() + maxWaitMs;

    while (true) {
      options.signal?.throwIfAborted();
      const now = new Date().toISOString();
      const leaseToken = randomUUID();
      const claim = await input.repository.claim({
        cacheKey,
        auditId: input.auditId,
        requestedUrl: normalizedRequestedUrl,
        fetchPolicy: policy,
        leaseToken,
        now,
        leaseMs: 120_000,
      });

      options.signal?.throwIfAborted();
      if (claim.action === 'reuse') return { ...restoreResponse(claim.response), observationCacheKey: cacheKey };
      if (claim.action === 'wait') {
        if (Date.now() >= waitDeadline) {
          throw new Error('Timed out waiting for another worker to fetch this page');
        }
        await delay(Math.min(waitPollMs, Math.max(1, waitDeadline - Date.now())), options.signal);
        continue;
      }

      const heartbeat = setInterval(() => {
        void input.repository.renew({
          cacheKey,
          auditId: input.auditId,
          leaseToken: claim.leaseToken,
          now: new Date().toISOString(),
          leaseMs: 120_000,
        }).catch(() => false);
      }, 30_000);
      try {
        const response = await fetchDocument(url, options);
        options.signal?.throwIfAborted();
        const contentType = String(response.headers['content-type'] ?? '').trim();
        const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
        const isHtml = mediaType === 'text/html' || mediaType === 'application/xhtml+xml';
        const parsedPage = response.status >= 200 && response.status < 300 && response.status !== 206 && isHtml
          ? parseHtmlPage(response.text, response.finalUrl)
          : null;
        const observedResponse: HttpFetchResult = { ...response, parsedPage, observationCacheKey: cacheKey };
        clearInterval(heartbeat);
        const completed = await input.repository.complete({
          cacheKey,
          auditId: input.auditId,
          leaseToken: claim.leaseToken,
          now: new Date().toISOString(),
          response: serializeResponse(observedResponse) as unknown as Record<string, unknown>,
        });
        // If the lease expired while the HTTP request was in flight, this worker
        // may use its own response but must not overwrite the newer lease owner's result.
        if (!completed) return observedResponse;
        return observedResponse;
      } catch (error) {
        clearInterval(heartbeat);
        await input.repository.abandon({
          cacheKey,
          auditId: input.auditId,
          leaseToken: claim.leaseToken,
          now: new Date().toISOString(),
        }).catch(() => false);
        throw error;
      }
    }
  };
}
