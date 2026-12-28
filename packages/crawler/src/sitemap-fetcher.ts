import { gunzipSync } from 'node:zlib';
import { fetchHttpPage, type HttpFetchResult, type HttpFetcherOptions } from './http-fetcher.js';
import { isWithinCrawlScope } from './url-scope.js';
import { parseSitemap, SitemapParseError, type ParsedSitemap } from './sitemap-parser.js';
import { normalizeUrl } from './url-normalizer.js';

export interface SitemapFetchOptions {
  startUrl: string;
  /** Retain the full bounded inventory for representative template selection. */
  templateDeepAudit?: boolean;
  sitemapUrl?: string;
  sitemapUrls?: string[];
  includeSubdomains?: boolean;
  /** Requested document budget; values above the hard safety ceiling of 12 are capped. */
  maxDocuments?: number;
  /** Maximum page URLs and child sitemap references retained per tree, with separate caps. */
  maxEntries?: number;
  timeoutMs?: number;
  maxCompressedBytes?: number;
  maxDecompressedBytes?: number;
  /** Aggregate compressed response-body budget across the entire sitemap tree. */
  maxTotalCompressedBytes?: number;
  /** Aggregate decompressed XML budget across the entire sitemap tree. */
  maxTotalDecompressedBytes?: number;
  /** Wall-clock budget for sitemap discovery, including all child documents. */
  maxDurationMs?: number;
  /** Absolute deadline shared with the enclosing Pro execution. */
  deadlineAt?: number;
  userAgent?: string;
  /** Cancels sitemap discovery and its currently active document request. */
  signal?: AbortSignal;
}

export interface SitemapDocumentResult {
  url: string;
  finalUrl: string;
  status: number;
  type: ParsedSitemap['type'];
  entryCount: number;
  redirectChain: HttpFetchResult['redirectChain'];
}

export interface SitemapFetchFailure {
  url: string;
  sourceSitemap?: string;
  reason: string;
  code:
    | 'invalid_url'
    | 'fetch_failed'
    | 'http_error'
    | 'unsupported_content'
    | 'invalid_xml'
    | 'invalid_entry'
    | 'decompression_failed'
    | 'decompressed_too_large'
    | 'outside_scope'
    | 'document_limit'
    | 'byte_budget_exceeded'
    | 'deadline_exceeded'
    | 'cancelled';
}

export interface SitemapDuplicateEntry {
  normalizedUrl: string;
  occurrenceCount: number;
  sourceSitemaps: string[];
}

export interface SitemapDuplicateDocument {
  normalizedUrl: string;
  occurrenceCount: number;
  sourceSitemaps: string[];
}

export type SitemapReferenceSource = 'default' | 'configured' | 'robots_txt' | 'sitemap_index';

export interface SitemapReference {
  url: string;
  normalizedUrl: string;
  source: SitemapReferenceSource;
  sourceSitemap: string | null;
  finalUrl: string | null;
}

export interface SitemapDuplicateReference {
  normalizedUrl: string;
  occurrenceCount: number;
  sources: SitemapReferenceSource[];
  sourceSitemaps: string[];
}

export interface SitemapDocumentAlias {
  normalizedFinalUrl: string;
  requestedUrls: string[];
}

export interface SitemapFetchWarning {
  url: string;
  sourceSitemap?: string;
  reason: string;
  code: 'invalid_lastmod';
}

export interface SitemapTreeResult {
  /** Timestamp when sitemap discovery and parsing completed. */
  fetchedAt?: string;
  documents: SitemapDocumentResult[];
  failures: SitemapFetchFailure[];
  warnings: SitemapFetchWarning[];
  entries: Array<{
    loc: string;
    lastmod?: string;
    alternates?: Array<{ lang: string; href: string }>;
    sourceSitemap: string;
  }>;
  duplicateEntries: SitemapDuplicateEntry[];
  duplicateSitemaps: SitemapDuplicateDocument[];
  references: SitemapReference[];
  duplicateReferences: SitemapDuplicateReference[];
  duplicateDocumentAliases: SitemapDocumentAlias[];
  truncated: boolean;
}

const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);

function boundedInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(Math.floor(value), max));
}

function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  abortError: () => Error,
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function decodeSitemapUtf8(body: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    throw Object.assign(new Error('Sitemap content is not valid UTF-8'), { code: 'invalid_xml' });
  }
}

function decodeSitemapBody(result: HttpFetchResult, maxDecompressedBytes: number): string {
  const contentEncodings = (result.headers['content-encoding'] ?? '')
    .split(',')
    .map((value) => value.trim().toLowerCase())
    .filter((value) => value && value !== 'identity');

  // Multiple content codings are applied as a stack and must be decoded in
  // reverse order. Until stacked encodings are supported, reject them explicitly
  // rather than parsing still-compressed bytes as XML.
  if (contentEncodings.length > 1 || contentEncodings.some((encoding) => encoding !== 'gzip')) {
    throw Object.assign(new Error('Unsupported sitemap content encoding'), {
      code: 'unsupported_content',
    });
  }

  // The payload signature is authoritative for file-level gzip. A server may
  // mislabel plain XML as application/gzip; do not reject valid XML on MIME alone.
  // Content-Encoding is different: it describes HTTP transport encoding and must
  // be honored even when the body is malformed.
  const hasGzipSignature = result.body.subarray(0, 2).equals(GZIP_MAGIC);
  const isGzip = hasGzipSignature || contentEncodings.includes('gzip');

  if (!isGzip) return decodeSitemapUtf8(result.body);

  let decompressed: Buffer;
  try {
    decompressed = gunzipSync(result.body, { maxOutputLength: maxDecompressedBytes });
    if (decompressed.length > maxDecompressedBytes) {
      throw new Error('Decompressed sitemap exceeds configured byte limit');
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown gzip error';
    if (/larger than|output length|buffer too large/i.test(message)) {
      throw Object.assign(new Error(message), { code: 'decompressed_too_large' });
    }
    throw Object.assign(new Error(message), { code: 'decompression_failed' });
  }

  return decodeSitemapUtf8(decompressed);
}

/**
 * Fetches and parses a sitemap tree. Network access is injected for deterministic
 * tests; the default implementation uses the SSRF-safe HTTP fetcher.
 */
export async function fetchSitemapTree(
  options: SitemapFetchOptions,
  fetchDocument: (
    url: string,
    fetchOptions: HttpFetcherOptions,
  ) => Promise<HttpFetchResult> = fetchHttpPage,
): Promise<SitemapTreeResult> {
  const start = normalizeUrl(options.startUrl);
  const defaultSitemapUrl = new URL('/sitemap.xml', start).toString();
  const maxEntries = boundedInteger(options.maxEntries, 50_000, 1, 50_000);
  const initialDeclarations = [
    {
      value: options.sitemapUrl ?? defaultSitemapUrl,
      source: options.sitemapUrl ? ('configured' as const) : ('default' as const),
    },
    ...(options.sitemapUrls ?? []).map((value) => ({ value, source: 'robots_txt' as const })),
  ];
  const maxDocuments = boundedInteger(options.maxDocuments, 12, 1, 12);
  const initialReferences: SitemapReference[] = [];
  const initialFailures: SitemapFetchFailure[] = [];
  for (const { value, source } of initialDeclarations.slice(
    0,
    Math.min(maxEntries, maxDocuments),
  )) {
    try {
      const normalizedUrl = normalizeUrl(value);
      initialReferences.push({
        url: value,
        normalizedUrl,
        source,
        sourceSitemap: null,
        finalUrl: null,
      });
    } catch (error) {
      initialFailures.push({
        url: value,
        reason:
          error instanceof Error ? `Invalid sitemap URL: ${error.message}` : 'Invalid sitemap URL',
        code: 'invalid_url',
      });
    }
  }
  const initialUrls = [...new Set(initialReferences.map((reference) => reference.normalizedUrl))];
  // Hard ceilings are intentionally conservative: caller configuration may lower
  // these limits, but cannot turn sitemap discovery into an unbounded mirror.
  const maxCompressedBytes = boundedInteger(
    options.maxCompressedBytes,
    5 * 1024 * 1024,
    1_024,
    5 * 1024 * 1024,
  );
  const maxDecompressedBytes = boundedInteger(
    options.maxDecompressedBytes,
    10 * 1024 * 1024,
    1_024,
    10 * 1024 * 1024,
  );
  const maxTotalCompressedBytes = boundedInteger(
    options.maxTotalCompressedBytes,
    20 * 1024 * 1024,
    1_024,
    20 * 1024 * 1024,
  );
  const maxTotalDecompressedBytes = boundedInteger(
    options.maxTotalDecompressedBytes,
    30 * 1024 * 1024,
    1_024,
    30 * 1024 * 1024,
  );
  const maxDurationMs = Math.max(0, Math.min(60_000, Math.floor(options.maxDurationMs ?? 30_000)));
  const localDeadlineAt = Date.now() + maxDurationMs;
  const deadlineAt = Math.min(options.deadlineAt ?? Number.POSITIVE_INFINITY, localDeadlineAt);
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) controller.abort(options.signal.reason);
  else options.signal?.addEventListener('abort', onExternalAbort, { once: true });
  const deadlineTimer = setTimeout(
    () => controller.abort(new Error('Sitemap discovery deadline exceeded')),
    Math.max(0, deadlineAt - Date.now()),
  );
  const fetchOptions: HttpFetcherOptions = {
    startUrl: start,
    includeSubdomains: options.includeSubdomains ?? false,
    timeoutMs: options.timeoutMs ?? 15_000,
    maxBytes: maxCompressedBytes,
    userAgent: options.userAgent ?? 'SEO-Site-Inspector',
    signal: controller.signal,
  };

  const result: SitemapTreeResult = {
    documents: [],
    failures: initialFailures,
    warnings: [],
    entries: [],
    duplicateEntries: [],
    duplicateSitemaps: [],
    references: initialReferences,
    duplicateReferences: [],
    duplicateDocumentAliases: [],
    truncated: initialDeclarations.length > Math.min(maxEntries, maxDocuments),
  };
  const pending: Array<{ url: string; sourceSitemap: string | null }> = initialUrls.map((url) => ({
    url,
    sourceSitemap: null,
  }));
  const pendingUrls = new Set(initialUrls);
  // Defer child documents until all already-queued sitemap declarations have
  // been inspected. Then schedule one child per parent per round so an early,
  // large index cannot consume the entire document budget.
  const childCandidates = new Map<string, string[]>();
  const childCandidateParents: string[] = [];
  const childCandidateUrls = new Set<string>();
  const queueChildCandidate = (url: string, parent: string): void => {
    if (visited.has(url) || pendingUrls.has(url) || childCandidateUrls.has(url)) return;
    let candidates = childCandidates.get(parent);
    if (!candidates) {
      candidates = [];
      childCandidates.set(parent, candidates);
      childCandidateParents.push(parent);
    }
    if (candidates.length >= maxDocuments) {
      result.truncated = true;
      return;
    }
    candidates.push(url);
    childCandidateUrls.add(url);
  };
  const visited = new Set<string>();
  const finalUrlByAlias = new Map<string, string>();
  const sitemapReferences = new Map<string, { count: number; sourceSitemaps: Set<string> }>();
  let fetchAttempts = 0;
  let totalCompressedBytes = 0;
  let totalDecompressedBytes = 0;
  let processedPageEntryCount = 0;
  let childReferenceCount = 0;
  let failureLimitReached = false;
  let documentLimitRecorded = false;
  const recordDocumentLimit = (url: string, sourceSitemap: string): void => {
    result.truncated = true;
    if (documentLimitRecorded) return;
    documentLimitRecorded = true;
    recordFailure({
      url,
      sourceSitemap,
      reason: 'Maximum sitemap document count reached; remaining child references were not queued',
      code: 'document_limit',
    });
  };
  const recordFailure = (failure: SitemapFetchFailure): void => {
    if (result.failures.length >= maxEntries) {
      result.truncated = true;
      failureLimitReached = true;
      return;
    }
    result.failures.push(failure);
  };

  while (
    pending.length > 0 ||
    childCandidateParents.some((parent) => (childCandidates.get(parent)?.length ?? 0) > 0)
  ) {
    if (pending.length === 0) {
      let remainingSlots = Math.max(0, maxDocuments - fetchAttempts);
      while (remainingSlots > 0) {
        let scheduledThisRound = false;
        for (const parent of childCandidateParents) {
          if (remainingSlots <= 0) break;
          const candidate = childCandidates.get(parent)?.shift();
          if (!candidate) continue;
          childCandidateUrls.delete(candidate);
          if (visited.has(candidate) || pendingUrls.has(candidate)) continue;
          pending.push({ url: candidate, sourceSitemap: parent });
          pendingUrls.add(candidate);
          remainingSlots -= 1;
          scheduledThisRound = true;
        }
        if (!scheduledThisRound) break;
      }
      const remainingParent = childCandidateParents.find(
        (parent) => (childCandidates.get(parent)?.length ?? 0) > 0,
      );
      if (pending.length === 0) {
        if (remainingParent) {
          recordDocumentLimit(childCandidates.get(remainingParent)?.[0] ?? start, remainingParent);
        }
        break;
      }
      if (remainingParent) {
        recordDocumentLimit(childCandidates.get(remainingParent)?.[0] ?? start, remainingParent);
      }
    }
    if (options.signal?.aborted) {
      result.truncated = true;
      recordFailure({
        url: pending[0]?.url ?? start,
        reason: 'Sitemap discovery was cancelled',
        code: 'cancelled',
      });
      break;
    }
    if (Date.now() >= deadlineAt) {
      result.truncated = true;
      recordFailure({
        url: pending[0]?.url ?? start,
        reason: 'Sitemap discovery exceeded its total time budget',
        code: 'deadline_exceeded',
      });
      break;
    }
    if (failureLimitReached || processedPageEntryCount >= maxEntries) {
      result.truncated = true;
      break;
    }
    const pendingDocument = pending.shift();
    if (pendingDocument) pendingUrls.delete(pendingDocument.url);
    const requestedUrl = pendingDocument?.url;
    const sourceSitemap = pendingDocument?.sourceSitemap ?? undefined;
    if (!requestedUrl || visited.has(requestedUrl)) continue;
    visited.add(requestedUrl);

    if (!isWithinCrawlScope(requestedUrl, start, options.includeSubdomains ?? false)) {
      recordFailure({
        url: requestedUrl,
        ...(sourceSitemap ? { sourceSitemap } : {}),
        reason: 'Sitemap URL is outside the configured crawl scope',
        code: 'outside_scope',
      });
      continue;
    }

    if (fetchAttempts >= maxDocuments) {
      result.truncated = true;
      recordFailure({
        url: requestedUrl,
        ...(sourceSitemap ? { sourceSitemap } : {}),
        reason: 'Maximum sitemap document count reached',
        code: 'document_limit',
      });
      break;
    }

    const remainingCompressedBytes = maxTotalCompressedBytes - totalCompressedBytes;
    const remainingDecompressedBytes = maxTotalDecompressedBytes - totalDecompressedBytes;
    const remainingMs = deadlineAt - Date.now();
    if (remainingCompressedBytes <= 0 || remainingDecompressedBytes <= 0) {
      result.truncated = true;
      recordFailure({
        url: requestedUrl,
        ...(sourceSitemap ? { sourceSitemap } : {}),
        reason: 'Aggregate sitemap byte budget reached',
        code: 'byte_budget_exceeded',
      });
      break;
    }
    const requestOptions: HttpFetcherOptions = {
      ...fetchOptions,
      timeoutMs: Math.max(1, Math.min(fetchOptions.timeoutMs ?? 15_000, remainingMs)),
      maxBytes: Math.min(maxCompressedBytes, remainingCompressedBytes),
    };
    fetchAttempts += 1;
    let response: HttpFetchResult;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      response = await raceWithAbort(
        fetchDocument(requestedUrl, requestOptions),
        controller.signal,
        () =>
          Object.assign(
            new Error(
              options.signal?.aborted
                ? 'Sitemap discovery was cancelled'
                : 'Sitemap discovery deadline exceeded',
            ),
            { code: options.signal?.aborted ? 'cancelled' : 'deadline_exceeded' },
          ),
      );
    } catch (error) {
      const errorCode = (error as { code?: string })?.code;
      const deadlineExceeded = errorCode === 'deadline_exceeded';
      const cancelled = errorCode === 'cancelled' || options.signal?.aborted === true;
      const compressedBudgetExceeded =
        errorCode === 'response_too_large' && remainingCompressedBytes < maxCompressedBytes;
      if (cancelled || deadlineExceeded || compressedBudgetExceeded) result.truncated = true;
      recordFailure({
        url: requestedUrl,
        ...(sourceSitemap ? { sourceSitemap } : {}),
        reason: error instanceof Error ? error.message : 'Unknown fetch error',
        code: cancelled
          ? 'cancelled'
          : deadlineExceeded
            ? 'deadline_exceeded'
            : compressedBudgetExceeded
              ? 'byte_budget_exceeded'
              : 'fetch_failed',
      });
      if (cancelled || deadlineExceeded || compressedBudgetExceeded) break;
      continue;
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
    }
    if (response.body.length > remainingCompressedBytes) {
      result.truncated = true;
      recordFailure({
        url: requestedUrl,
        ...(sourceSitemap ? { sourceSitemap } : {}),
        reason: 'Aggregate compressed sitemap byte budget exceeded',
        code: 'byte_budget_exceeded',
      });
      break;
    }
    totalCompressedBytes += response.body.length;

    let finalUrl;
    try {
      finalUrl = normalizeUrl(response.finalUrl);
    } catch {
      recordFailure({
        url: requestedUrl,
        ...(sourceSitemap ? { sourceSitemap } : {}),
        reason: 'Sitemap response has an invalid final URL',
        code: 'fetch_failed',
      });
      continue;
    }

    if (!isWithinCrawlScope(finalUrl, start, options.includeSubdomains ?? false)) {
      recordFailure({
        url: requestedUrl,
        ...(sourceSitemap ? { sourceSitemap } : {}),
        reason: 'Sitemap redirect ended outside the configured crawl scope',
        code: 'outside_scope',
      });
      continue;
    }

    // Record the redirect destination for diagnostics, but do not mark it
    // visited until a valid sitemap document has actually been parsed. A failed
    // alias must not suppress a later direct reference to the same destination.
    finalUrlByAlias.set(requestedUrl, finalUrl);
    for (const reference of result.references) {
      if (reference.normalizedUrl === requestedUrl) reference.finalUrl = finalUrl;
    }

    // A second requested URL may redirect to a document already parsed through
    // another alias. Keep its provenance, but do not parse or emit that document twice.
    if (
      finalUrl !== requestedUrl &&
      result.documents.some((document) => normalizeUrl(document.finalUrl) === finalUrl)
    ) {
      visited.add(finalUrl);
      finalUrlByAlias.set(finalUrl, finalUrl);
      continue;
    }

    if (response.status < 200 || response.status >= 300 || response.status === 206) {
      recordFailure({
        url: requestedUrl,
        ...(sourceSitemap ? { sourceSitemap } : {}),
        reason: `HTTP status ${response.status}`,
        code: 'http_error',
      });
      continue;
    }

    let xml: string;
    try {
      xml = decodeSitemapBody(response, Math.min(maxDecompressedBytes, remainingDecompressedBytes));
      const decompressedBytes = Buffer.byteLength(xml, 'utf8');
      if (decompressedBytes > remainingDecompressedBytes) {
        result.truncated = true;
        recordFailure({
          url: requestedUrl,
          ...(sourceSitemap ? { sourceSitemap } : {}),
          reason: 'Aggregate decompressed sitemap byte budget exceeded',
          code: 'byte_budget_exceeded',
        });
        break;
      }
      totalDecompressedBytes += decompressedBytes;
    } catch (error) {
      const code = (error as { code?: string }).code;
      const decompressedBudgetExceeded =
        code === 'decompressed_too_large' && remainingDecompressedBytes < maxDecompressedBytes;
      if (decompressedBudgetExceeded) result.truncated = true;
      recordFailure({
        url: requestedUrl,
        ...(sourceSitemap ? { sourceSitemap } : {}),
        reason: error instanceof Error ? error.message : 'Unable to decode sitemap',
        code:
          code === 'invalid_xml'
            ? 'invalid_xml'
            : decompressedBudgetExceeded
              ? 'byte_budget_exceeded'
              : code === 'decompressed_too_large'
                ? 'decompressed_too_large'
                : code === 'unsupported_content'
                  ? 'unsupported_content'
                  : 'decompression_failed',
      });
      if (decompressedBudgetExceeded) break;
      continue;
    }

    let parsed: ParsedSitemap;
    try {
      // Keep parsing/validating the whole bounded XML document, but retain only
      // enough entries to prove a >500-page sitemap and a small diagnostic sample.
      parsed = options.templateDeepAudit
        ? parseSitemap(xml)
        : parseSitemap(xml, { maxRetainedEntries: 501, stopAfterEntries: 501 });
    } catch (error) {
      recordFailure({
        url: requestedUrl,
        ...(sourceSitemap ? { sourceSitemap } : {}),
        reason: error instanceof SitemapParseError ? error.message : 'Invalid sitemap XML',
        code: 'invalid_xml',
      });
      continue;
    }

    if (parsed.truncated) result.truncated = true;
    const remainingEntrySlots = Math.max(
      0,
      maxEntries - (parsed.type === 'urlset' ? processedPageEntryCount : childReferenceCount),
    );
    if (parsed.invalidEntries.length + parsed.entries.length > remainingEntrySlots)
      result.truncated = true;
    const invalidEntriesToProcess = parsed.invalidEntries.slice(0, remainingEntrySlots);
    for (const invalid of invalidEntriesToProcess) {
      if (failureLimitReached) break;
      recordFailure({
        url: invalid.rawLoc ?? requestedUrl,
        sourceSitemap: requestedUrl,
        reason: `Invalid sitemap location: ${invalid.reason}`,
        code: 'invalid_entry',
      });
    }
    if (parsed.type === 'urlset') processedPageEntryCount += invalidEntriesToProcess.length;
    else childReferenceCount += invalidEntriesToProcess.length;
    const validEntriesToProcess = parsed.entries.slice(
      0,
      Math.max(
        0,
        maxEntries - (parsed.type === 'urlset' ? processedPageEntryCount : childReferenceCount),
      ),
    );
    if (validEntriesToProcess.length < parsed.entries.length) result.truncated = true;
    if ((parsed.invalidLastmod?.length ?? 0) + result.warnings.length > maxEntries)
      result.truncated = true;
    for (const invalid of (parsed.invalidLastmod ?? []).slice(
      0,
      Math.max(0, maxEntries - result.warnings.length),
    )) {
      result.warnings.push({
        url: invalid.rawLoc ?? requestedUrl,
        sourceSitemap: requestedUrl,
        reason: invalid.value
          ? `Invalid sitemap lastmod value: ${invalid.value}`
          : 'Sitemap lastmod element is present but empty',
        code: 'invalid_lastmod',
      });
    }

    // Only successfully parsed documents reserve their final URL as visited.
    visited.add(finalUrl);
    finalUrlByAlias.set(finalUrl, finalUrl);
    result.documents.push({
      url: requestedUrl,
      finalUrl: response.finalUrl,
      status: response.status,
      type: parsed.type,
      entryCount: parsed.totalEntryCount ?? parsed.entries.length,
      redirectChain: response.redirectChain,
    });

    if (parsed.type === 'urlset') {
      processedPageEntryCount += validEntriesToProcess.length;
      for (const entry of validEntriesToProcess) {
        if (failureLimitReached) break;
        if (!isWithinCrawlScope(entry.loc, start, options.includeSubdomains ?? false)) {
          recordFailure({
            url: entry.loc,
            sourceSitemap: requestedUrl,
            reason: 'Sitemap page URL is outside the configured crawl scope',
            code: 'outside_scope',
          });
          continue;
        }
        result.entries.push({
          loc: entry.loc,
          ...(entry.lastmod ? { lastmod: entry.lastmod } : {}),
          ...(entry.alternates?.length ? { alternates: entry.alternates } : {}),
          sourceSitemap: requestedUrl,
        });
      }
      continue;
    }

    childReferenceCount += validEntriesToProcess.length;
    for (const entry of validEntriesToProcess) {
      if (failureLimitReached) break;
      let childUrl: string;
      try {
        childUrl = normalizeUrl(entry.loc);
      } catch {
        recordFailure({
          url: entry.loc,
          sourceSitemap: requestedUrl,
          reason: 'Invalid sitemap URL in sitemap index',
          code: 'invalid_xml',
        });
        continue;
      }
      if (!isWithinCrawlScope(childUrl, start, options.includeSubdomains ?? false)) {
        recordFailure({
          url: childUrl,
          sourceSitemap: requestedUrl,
          reason: 'Nested sitemap is outside the configured crawl scope',
          code: 'outside_scope',
        });
        continue;
      }
      const reference = sitemapReferences.get(childUrl) ?? {
        count: 0,
        sourceSitemaps: new Set<string>(),
      };
      reference.count += 1;
      reference.sourceSitemaps.add(requestedUrl);
      sitemapReferences.set(childUrl, reference);
      result.references.push({
        url: entry.loc,
        normalizedUrl: childUrl,
        source: 'sitemap_index',
        sourceSitemap: requestedUrl,
        finalUrl: finalUrlByAlias.get(childUrl) ?? null,
      });
      if (!visited.has(childUrl) && !pendingUrls.has(childUrl)) {
        // Keep the in-memory work queue bounded by the remaining document budget.
        // A large sitemap index may contain tens of thousands of references; retaining
        // them all provides no value because the hard request cap is at most 12 docs.
        queueChildCandidate(childUrl, requestedUrl);
      }
    }
  }

  // A missing conventional /sitemap.xml is not an error when robots.txt
  // points to an alternative sitemap that was successfully parsed. Keep the
  // fallback failure when every declared sitemap is unavailable so a genuinely
  // broken sitemap setup remains visible.
  const successfulRobotsSitemaps = new Set(
    result.documents
      .filter((document) =>
        result.references.some(
          (reference) =>
            reference.source === 'robots_txt' &&
            reference.normalizedUrl === normalizeUrl(document.url),
        ),
      )
      .map((document) => normalizeUrl(document.url)),
  );
  if (successfulRobotsSitemaps.size > 0) {
    const defaultSitemap = normalizeUrl(defaultSitemapUrl);
    result.failures = result.failures.filter((failure) => {
      if (failure.code !== 'http_error' || failure.reason !== 'HTTP status 404') return true;
      try {
        return normalizeUrl(failure.url) !== defaultSitemap;
      } catch {
        return true;
      }
    });
  }

  const occurrences = new Map<string, { count: number; sourceSitemaps: Set<string> }>();
  for (const entry of result.entries) {
    const normalizedUrl = normalizeUrl(entry.loc);
    const current = occurrences.get(normalizedUrl) ?? {
      count: 0,
      sourceSitemaps: new Set<string>(),
    };
    current.count += 1;
    current.sourceSitemaps.add(entry.sourceSitemap);
    occurrences.set(normalizedUrl, current);
  }
  result.duplicateEntries = [...occurrences.entries()]
    .filter(([, value]) => value.count > 1)
    .map(([normalizedUrl, value]) => ({
      normalizedUrl,
      occurrenceCount: value.count,
      sourceSitemaps: [...value.sourceSitemaps].sort(),
    }));

  result.duplicateSitemaps = [...sitemapReferences.entries()]
    .filter(([, value]) => value.count > 1)
    .map(([normalizedUrl, value]) => ({
      normalizedUrl,
      occurrenceCount: value.count,
      sourceSitemaps: [...value.sourceSitemaps].sort(),
    }));

  for (const reference of result.references) {
    reference.finalUrl ??= finalUrlByAlias.get(reference.normalizedUrl) ?? null;
  }

  const referenceGroups = new Map<string, SitemapReference[]>();
  for (const reference of result.references) {
    const group = referenceGroups.get(reference.normalizedUrl) ?? [];
    group.push(reference);
    referenceGroups.set(reference.normalizedUrl, group);
  }
  result.duplicateReferences = [...referenceGroups.entries()]
    .map(([normalizedUrl, references]) => ({
      normalizedUrl,
      // The conventional /sitemap.xml probe is a fallback, not an explicit
      // declaration. Do not report it as a duplicate when robots.txt or a
      // configured sitemap independently declares the same address.
      explicitReferences: references.filter(
        (reference) => reference.source !== 'default' && reference.source !== 'sitemap_index',
      ),
    }))
    .filter((group) => group.explicitReferences.length > 1)
    .map(({ normalizedUrl, explicitReferences }) => ({
      normalizedUrl,
      occurrenceCount: explicitReferences.length,
      sources: [...new Set(explicitReferences.map((reference) => reference.source))].sort(),
      sourceSitemaps: [
        ...new Set(
          explicitReferences.flatMap((reference) =>
            reference.sourceSitemap ? [reference.sourceSitemap] : [],
          ),
        ),
      ].sort(),
    }));

  const aliasesByFinalUrl = new Map<string, Set<string>>();
  for (const reference of result.references) {
    const finalUrl = reference.finalUrl;
    if (!finalUrl) continue;
    const aliases = aliasesByFinalUrl.get(finalUrl) ?? new Set<string>();
    aliases.add(reference.normalizedUrl);
    aliasesByFinalUrl.set(finalUrl, aliases);
  }
  result.duplicateDocumentAliases = [...aliasesByFinalUrl.entries()]
    .filter(([, aliases]) => aliases.size > 1)
    .map(([normalizedFinalUrl, aliases]) => ({
      normalizedFinalUrl,
      requestedUrls: [...aliases].sort(),
    }));

  result.fetchedAt = new Date().toISOString();
  clearTimeout(deadlineTimer);
  options.signal?.removeEventListener('abort', onExternalAbort);
  return result;
}
