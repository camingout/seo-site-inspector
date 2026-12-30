import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as httpRequest, type ClientRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { TextDecoder } from 'node:util';
import { isWithinCrawlScope } from './url-scope.js';
import { validateRedirectTarget } from './redirect-validation.js';
import { validateCrawlTargetUrl, validateResolvedAddresses } from './target-validation.js';
import type { ParsedPage } from './html-parser.js';

export interface HttpFetcherOptions {
  startUrl: string;
  includeSubdomains?: boolean;
  maxRedirects?: number;
  timeoutMs?: number;
  maxBytes?: number;
  /** When false, validate status and redirects from headers without downloading the body. */
  readBody?: boolean;
  userAgent?: string;
  /** Returns a rejection reason when a redirect destination must not be fetched. */
  validateRedirect?: (targetUrl: string) => string | null | Promise<string | null>;
  /** Allows cross-authority redirects for RFC 9309 robots.txt retrieval only. */
  allowCrossOriginRedirects?: boolean;
  /** Exact additional origins permitted as redirect destinations for a narrowly scoped diagnostic. */
  allowedRedirectOrigins?: readonly string[];
  /** Cancels DNS waiting and any active HTTP request/redirect hop. */
  signal?: AbortSignal;
}

export interface HttpRedirectHop {
  from: string;
  to: string;
  status: number;
}

export interface HttpFetchResult {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  text: string;
  redirectChain: HttpRedirectHop[];
  /** Present when the response was served through the audit-scoped observation cache. */
  observationCacheKey?: string;
  /** Present when a shared observation has already crossed the HTML parser boundary. */
  parsedPage?: ParsedPage | null;
}

export type HttpFetcherErrorCode =
  | 'invalid_target'
  | 'dns_resolution_failed'
  | 'dns_no_addresses'
  | 'dns_resolved_non_public_ip'
  | 'dns_returned_invalid_address'
  | 'redirect_rejected'
  | 'too_many_redirects'
  | 'redirect_loop'
  | 'request_timeout'
  | 'request_aborted'
  | 'response_too_large'
  | 'request_failed';

export interface HttpFetcherDiagnostics {
  status?: number;
  responseHeaders?: {
    location?: string;
    contentType?: string;
    contentLength?: string;
    server?: string;
  };
  bytesReceived?: number;
  responseComplete?: boolean;
  redirectChain?: HttpRedirectHop[];
}

export class HttpFetcherError extends Error {
  constructor(
    message: string,
    public readonly code: HttpFetcherErrorCode,
    public readonly url: string,
    public readonly diagnostics?: HttpFetcherDiagnostics,
  ) {
    super(message);
    this.name = 'HttpFetcherError';
  }
}

interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function responseCharset(contentType: string | string[] | undefined): string | undefined {
  const header = Array.isArray(contentType) ? contentType.join(';') : (contentType ?? '');
  const match = /(?:^|;)\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(header);
  return (match?.[1] ?? match?.[2] ?? match?.[3])?.trim();
}

function parseHtmlTagAttributes(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  const attributePattern = /\s*([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<> \x60]+)))?/gy;
  attributePattern.lastIndex = 5; // Skip the opening "<meta".
  while (attributePattern.lastIndex < tag.length) {
    const match = attributePattern.exec(tag);
    if (!match) break;
    const name = match[1]?.toLowerCase();
    if (name && !attributes.has(name)) {
      attributes.set(name, match[2] ?? match[3] ?? match[4] ?? '');
    }
  }
  return attributes;
}

function htmlMetaCharset(body: Buffer): string | undefined {
  // The HTML encoding prescan is limited to the first 1024 bytes.
  const prefix = body.subarray(0, 1024).toString('latin1');
  for (const tag of prefix.match(/<meta\b[^>]*>/gi) ?? []) {
    const attributes = parseHtmlTagAttributes(tag);
    const direct = attributes.get('charset')?.trim();
    if (direct) return direct;

    if (attributes.get('http-equiv')?.trim().toLowerCase() !== 'content-type') continue;
    const content = attributes.get('content') ?? '';
    const match = /(?:^|;)\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(content);
    const charset = (match?.[1] ?? match?.[2] ?? match?.[3])?.trim();
    if (charset) return charset;
  }
  return undefined;
}

function decodeResponseText(body: Buffer, contentType: string | string[] | undefined): string {
  const header = Array.isArray(contentType) ? contentType.join(';') : (contentType ?? '');
  const mediaType = header.split(';', 1)[0]?.trim().toLowerCase();
  const isHtml = mediaType === 'text/html' || mediaType === 'application/xhtml+xml';

  // A Unicode BOM is authoritative; otherwise the HTTP charset takes precedence over
  // an in-document declaration. Meta sniffing is only valid for HTML documents.
  let charset: string | undefined;
  if (body.length >= 3 && body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf)
    charset = 'utf-8';
  else if (body.length >= 2 && body[0] === 0xff && body[1] === 0xfe) charset = 'utf-16le';
  else if (body.length >= 2 && body[0] === 0xfe && body[1] === 0xff) charset = 'utf-16be';
  else
    charset =
      responseCharset(contentType) ?? (isHtml ? htmlMetaCharset(body) : undefined) ?? 'utf-8';

  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    // Invalid or unsupported labels must not make an otherwise readable page fail.
    return new TextDecoder('utf-8').decode(body);
  }
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(Math.floor(value), max));
}

/** Closes a redirect response without downloading its potentially unbounded body. */
export function discardRedirectResponseBody(response: { destroy(): unknown }): void {
  response.destroy();
}

function abortError(url: string): HttpFetcherError {
  return new HttpFetcherError('HTTP fetch was cancelled', 'request_aborted', url);
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  url: string,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(url));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new HttpFetcherError('DNS resolution timed out', 'request_timeout', url));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(abortError(url));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

async function resolvePinnedAddresses(
  hostname: string,
  timeoutMs: number,
  url: string,
  signal?: AbortSignal,
): Promise<PinnedAddress[]> {
  const ipVersion = isIP(hostname);
  if (ipVersion === 4 || ipVersion === 6) {
    return [{ address: hostname, family: ipVersion }];
  }

  let records: LookupAddress[];
  try {
    records = await withTimeout(
      lookup(hostname, { all: true, verbatim: true }),
      timeoutMs,
      url,
      signal,
    );
  } catch (error) {
    if (error instanceof HttpFetcherError) throw error;
    throw new HttpFetcherError('DNS resolution failed', 'dns_resolution_failed', url);
  }

  if (records.length === 0) {
    throw new HttpFetcherError('DNS returned no addresses', 'dns_no_addresses', url);
  }

  const validation = validateResolvedAddresses(records.map((record) => record.address));
  if (!validation.ok) {
    throw new HttpFetcherError(
      'DNS returned a non-public or invalid address',
      validation.reason as HttpFetcherErrorCode,
      url,
    );
  }

  const addresses: PinnedAddress[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    const family = isIP(record.address);
    if ((family !== 4 && family !== 6) || record.family !== family) {
      throw new HttpFetcherError(
        'DNS returned an unsupported or mismatched address family',
        'dns_returned_invalid_address',
        url,
      );
    }
    const key = record.address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    addresses.push({ address: record.address, family });
  }
  return addresses;
}

function canRetryWithAnotherAddress(error: unknown): error is HttpFetcherError {
  if (!(error instanceof HttpFetcherError)) return false;
  if (error.code !== 'request_failed' && error.code !== 'request_timeout') return false;
  // Retry only failures that occurred before any HTTP response or body bytes arrived.
  // Once a server has responded, do not replay the request against another address.
  return (
    error.diagnostics?.status === undefined &&
    (error.diagnostics?.bytesReceived ?? 0) === 0 &&
    error.diagnostics?.responseComplete !== true
  );
}

function requestOnce(
  url: URL,
  pinned: PinnedAddress,
  timeoutMs: number,
  maxBytes: number,
  userAgent: string,
  readBody: boolean,
  signal?: AbortSignal,
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:';
    const requestFn = secure ? httpsRequest : httpRequest;
    const port = url.port ? Number(url.port) : secure ? 443 : 80;
    const path = `${url.pathname || '/'}${url.search}`;
    const hostHeader = url.host;
    let settled = false;
    let request: ClientRequest | undefined;
    let activeResponse: import('node:http').IncomingMessage | undefined;
    let responseStatus: number | undefined;
    let responseHeaders: IncomingHttpHeaders | undefined;
    let bytesReceived = 0;
    let responseComplete = false;
    const deadline = setTimeout(() => {
      request?.destroy(
        new HttpFetcherError('HTTP request timed out', 'request_timeout', url.toString()),
      );
    }, timeoutMs);

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      signal?.removeEventListener('abort', onAbort);
      const enriched =
        error instanceof HttpFetcherError
          ? error
          : new HttpFetcherError(error.message, 'request_failed', url.toString());
      reject(
        new HttpFetcherError(enriched.message, enriched.code, enriched.url, {
          ...enriched.diagnostics,
          ...(responseStatus === undefined ? {} : { status: responseStatus }),
          ...(responseHeaders === undefined
            ? {}
            : {
                responseHeaders: {
                  ...(typeof responseHeaders.location === 'string'
                    ? { location: responseHeaders.location }
                    : {}),
                  ...(typeof responseHeaders['content-type'] === 'string'
                    ? { contentType: responseHeaders['content-type'] }
                    : {}),
                  ...(typeof responseHeaders['content-length'] === 'string'
                    ? { contentLength: responseHeaders['content-length'] }
                    : {}),
                  ...(typeof responseHeaders.server === 'string'
                    ? { server: responseHeaders.server }
                    : {}),
                },
              }),
          bytesReceived,
          responseComplete,
        }),
      );
    };

    const onAbort = () => {
      activeResponse?.destroy();
      request?.destroy(abortError(url.toString()));
      fail(abortError(url.toString()));
    };

    const requestOptions = {
      protocol: url.protocol,
      hostname: pinned.address,
      family: pinned.family,
      port,
      method: 'GET',
      path,
      agent: false,
      ...(secure && isIP(url.hostname.replace(/^\[|\]$/g, '')) === 0
        ? { servername: url.hostname }
        : {}),
      headers: {
        host: hostHeader,
        'user-agent': userAgent,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-encoding': 'identity',
        connection: 'close',
      },
    };

    const normalizeRequestError = (error: unknown): HttpFetcherError =>
      error instanceof HttpFetcherError
        ? error
        : new HttpFetcherError(
            error instanceof Error ? error.message : 'HTTP request failed',
            'request_failed',
            url.toString(),
          );

    try {
      request = requestFn(requestOptions, (response) => {
        activeResponse = response;
        const status = response.statusCode ?? 0;
        const headers = response.headers;
        responseStatus = status;
        responseHeaders = headers;

        if (REDIRECT_STATUSES.has(status) && typeof headers.location === 'string') {
          discardRedirectResponseBody(response);
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          signal?.removeEventListener('abort', onAbort);
          resolve({ status, headers, body: Buffer.alloc(0) });
          return;
        }

        // These statuses do not carry a message body. In particular, a 304
        // Content-Length describes the selected representation, not this response.
        if (status === 204 || status === 205 || status === 304) {
          response.destroy();
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          if (onAbort) signal?.removeEventListener('abort', onAbort);
          resolve({ status, headers, body: Buffer.alloc(0) });
          return;
        }

        if (!readBody) {
          if (settled) return;
          settled = true;
          clearTimeout(deadline);
          signal?.removeEventListener('abort', onAbort);
          response.destroy();
          resolve({ status, headers, body: Buffer.alloc(0) });
          return;
        }

        const declaredLength = Number(headers['content-length']);
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
          response.destroy();
          request?.destroy();
          fail(
            new HttpFetcherError(
              'Response exceeds configured byte limit',
              'response_too_large',
              url.toString(),
            ),
          );
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;

        response.on('data', (chunk: Buffer | string) => {
          if (settled) return;
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buffer.length;
          bytesReceived = totalBytes;
          if (totalBytes > maxBytes) {
            response.destroy();
            request?.destroy();
            fail(
              new HttpFetcherError(
                'Response exceeds configured byte limit',
                'response_too_large',
                url.toString(),
              ),
            );
            return;
          }
          chunks.push(buffer);
        });

        response.on('end', () => {
          if (settled) return;
          settled = true;
          responseComplete = true;
          clearTimeout(deadline);
          if (onAbort) signal?.removeEventListener('abort', onAbort);
          resolve({ status, headers, body: Buffer.concat(chunks, totalBytes) });
        });

        response.on('aborted', () =>
          fail(new HttpFetcherError('HTTP response was aborted', 'request_failed', url.toString())),
        );
        response.on('close', () => {
          if (!response.complete) {
            fail(
              new HttpFetcherError(
                'HTTP response closed before the body was complete',
                'request_failed',
                url.toString(),
              ),
            );
          }
        });
        response.on('error', (error: Error) =>
          fail(new HttpFetcherError(error.message, 'request_failed', url.toString())),
        );
      });
    } catch (error) {
      fail(normalizeRequestError(error));
      return;
    }

    request.on('error', (error: Error) => fail(normalizeRequestError(error)));
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      request.setTimeout(timeoutMs, () => {
        request?.destroy(
          new HttpFetcherError('HTTP request timed out', 'request_timeout', url.toString()),
        );
      });
      request.end();
    } catch (error) {
      try {
        request.destroy();
      } catch {
        // Preserve the original synchronous request error.
      }
      fail(normalizeRequestError(error));
    }
  });
}

/**
 * Performs a bounded GET request with DNS validation and IP pinning.
 * Redirects are followed manually and revalidated on every hop.
 */
export async function fetchHttpPage(
  input: string,
  options: HttpFetcherOptions,
): Promise<HttpFetchResult> {
  const maxRedirects = boundedInteger(options.maxRedirects, 5, 0, 10);
  const timeoutMs = boundedInteger(options.timeoutMs, 15_000, 1_000, 60_000);
  const maxBytes = boundedInteger(options.maxBytes, 5 * 1024 * 1024, 1_024, 20 * 1024 * 1024);
  const userAgent = options.userAgent ?? 'SEO-Site-Inspector';
  if (options.signal?.aborted) throw abortError(input);

  const startValidation = validateCrawlTargetUrl(options.startUrl);
  if (!startValidation.ok) {
    throw new HttpFetcherError(
      `Invalid crawl start URL: ${startValidation.reason}`,
      'invalid_target',
      options.startUrl,
    );
  }

  const initial = validateCrawlTargetUrl(input);
  if (!initial.ok) {
    throw new HttpFetcherError(`Target rejected: ${initial.reason}`, 'invalid_target', input);
  }

  if (!isWithinCrawlScope(initial.url, startValidation.url, options.includeSubdomains ?? false)) {
    throw new HttpFetcherError(
      'Target is outside the configured crawl scope',
      'invalid_target',
      input,
    );
  }

  let currentUrl = initial.url;
  const redirectChain: HttpRedirectHop[] = [];
  const visitedUrls = new Set<string>([currentUrl]);
  // The timeout bounds the entire fetch, including DNS resolution and every redirect hop.
  const deadlineAt = Date.now() + timeoutMs;

  for (let redirectCount = 0; ; redirectCount += 1) {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      throw new HttpFetcherError('Overall fetch deadline exceeded', 'request_timeout', currentUrl);
    }
    const current = new URL(currentUrl);
    const currentValidation = validateCrawlTargetUrl(currentUrl);
    if (!currentValidation.ok) {
      throw new HttpFetcherError(
        `Target rejected: ${currentValidation.reason}`,
        'invalid_target',
        currentUrl,
      );
    }

    const pinnedAddresses = await resolvePinnedAddresses(
      currentValidation.hostname,
      remainingMs,
      currentUrl,
      options.signal,
    );
    let response: RawResponse | undefined;
    let lastTransportError: HttpFetcherError | undefined;
    for (let addressIndex = 0; addressIndex < pinnedAddresses.length; addressIndex += 1) {
      if (options.signal?.aborted) throw abortError(currentUrl);
      const requestBudgetMs = deadlineAt - Date.now();
      if (requestBudgetMs <= 0) {
        throw new HttpFetcherError(
          'Overall fetch deadline exceeded',
          'request_timeout',
          currentUrl,
          {
            redirectChain: [...redirectChain],
          },
        );
      }

      const addressesRemaining = pinnedAddresses.length - addressIndex;
      const attemptTimeoutMs = Math.max(1, Math.floor(requestBudgetMs / addressesRemaining));
      try {
        response = await requestOnce(
          current,
          pinnedAddresses[addressIndex]!,
          attemptTimeoutMs,
          maxBytes,
          userAgent,
          options.readBody !== false,
          options.signal,
        );
        break;
      } catch (error) {
        if (options.signal?.aborted) throw abortError(currentUrl);
        if (!canRetryWithAnotherAddress(error) || addressIndex === pinnedAddresses.length - 1) {
          if (error instanceof HttpFetcherError) {
            throw new HttpFetcherError(error.message, error.code, error.url, {
              ...error.diagnostics,
              redirectChain: [...redirectChain],
            });
          }
          throw error;
        }
        lastTransportError = error;
      }
    }
    if (!response) {
      const error =
        lastTransportError ??
        new HttpFetcherError('All validated DNS addresses failed', 'request_failed', currentUrl);
      throw new HttpFetcherError(error.message, error.code, error.url, {
        ...error.diagnostics,
        redirectChain: [...redirectChain],
      });
    }
    if (options.signal?.aborted) throw abortError(currentUrl);
    const location = response.headers.location;

    if (!REDIRECT_STATUSES.has(response.status) || typeof location !== 'string') {
      return {
        requestedUrl: input,
        finalUrl: currentUrl,
        status: response.status,
        headers: response.headers,
        body: response.body,
        text: decodeResponseText(response.body, response.headers['content-type']),
        redirectChain,
      };
    }

    if (redirectCount >= maxRedirects) {
      throw new HttpFetcherError(
        'Too many redirects (limit: ' + maxRedirects + ')',
        'too_many_redirects',
        currentUrl,
        {
          status: response.status,
          responseHeaders: {
            ...(typeof location === 'string' ? { location } : {}),
            ...(typeof response.headers['content-type'] === 'string'
              ? { contentType: response.headers['content-type'] }
              : {}),
            ...(typeof response.headers['content-length'] === 'string'
              ? { contentLength: response.headers['content-length'] }
              : {}),
            ...(typeof response.headers.server === 'string'
              ? { server: response.headers.server }
              : {}),
          },
          redirectChain: [...redirectChain],
        },
      );
    }

    const allowedRedirectOrigins = new Set(
      (options.allowedRedirectOrigins ?? []).flatMap((origin) => {
        try {
          const parsed = new URL(origin);
          if (
            !['http:', 'https:'].includes(parsed.protocol) ||
            parsed.username ||
            parsed.password ||
            parsed.pathname !== '/' ||
            parsed.search ||
            parsed.hash
          )
            return [];
          return [parsed.origin];
        } catch {
          return [];
        }
      }),
    );
    let allowListedCrossOrigin = false;
    try {
      allowListedCrossOrigin = allowedRedirectOrigins.has(new URL(location, current).origin);
    } catch {
      // validateRedirectTarget below returns the canonical redirect_rejected error.
    }
    const next = validateRedirectTarget(
      location,
      currentUrl,
      options.startUrl,
      options.includeSubdomains ?? false,
      (options.allowCrossOriginRedirects ?? false) || allowListedCrossOrigin,
    );
    if (!next.ok) {
      throw new HttpFetcherError(
        `Redirect rejected: ${next.reason}`,
        'redirect_rejected',
        currentUrl,
      );
    }
    const policyRejection = await options.validateRedirect?.(next.url);
    if (policyRejection) {
      throw new HttpFetcherError(
        `Redirect target rejected: ${policyRejection}`,
        'redirect_rejected',
        next.url,
      );
    }

    const hop = { from: currentUrl, to: next.url, status: response.status };
    redirectChain.push(hop);
    if (visitedUrls.has(next.url)) {
      throw new HttpFetcherError(
        'Redirect loop detected: URL repeated in redirect chain',
        'redirect_loop',
        next.url,
        {
          status: response.status,
          responseHeaders: {
            location,
            ...(typeof response.headers.server === 'string'
              ? { server: response.headers.server }
              : {}),
          },
          redirectChain: [...redirectChain],
        },
      );
    }
    visitedUrls.add(next.url);
    currentUrl = next.url;
  }
}
