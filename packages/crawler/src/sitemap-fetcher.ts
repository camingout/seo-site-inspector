import { gunzipSync } from 'node:zlib';
import { fetchHttpPage, type HttpFetchResult, type HttpFetcherOptions } from './http-fetcher.js';
import { isWithinCrawlScope } from './url-scope.js';
import { parseSitemap, SitemapParseError, type ParsedSitemap } from './sitemap-parser.js';
import { normalizeUrl } from './url-normalizer.js';

export interface SitemapFetchOptions {
  startUrl: string;
  sitemapUrl?: string;
  sitemapUrls?: string[];
  includeSubdomains?: boolean;
  maxDocuments?: number;
  /** Maximum page URLs and child sitemap references retained per tree, with separate caps. */
  maxEntries?: number;
  timeoutMs?: number;
  maxCompressedBytes?: number;
  maxDecompressedBytes?: number;
  userAgent?: string;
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
  code: 'invalid_url' | 'fetch_failed' | 'http_error' | 'unsupported_content' | 'invalid_xml' | 'invalid_entry' | 'decompression_failed' | 'decompressed_too_large' | 'outside_scope' | 'document_limit';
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
  documents: SitemapDocumentResult[];
  failures: SitemapFetchFailure[];
  warnings: SitemapFetchWarning[];
  entries: Array<{ loc: string; lastmod?: string; sourceSitemap: string }>;
  duplicateEntries: SitemapDuplicateEntry[];
  duplicateSitemaps: SitemapDuplicateDocument[];
  references: SitemapReference[];
  duplicateReferences: SitemapDuplicateReference[];
  duplicateDocumentAliases: SitemapDocumentAlias[];
  truncated: boolean;
}

const GZIP_MAGIC = Buffer.from([0x1f, 0x8b]);

function boundedInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(Math.floor(value), max));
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
    throw Object.assign(new Error('Unsupported sitemap content encoding'), { code: 'unsupported_content' });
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
  fetchDocument: (url: string, fetchOptions: HttpFetcherOptions) => Promise<HttpFetchResult> = fetchHttpPage,
): Promise<SitemapTreeResult> {
  const start = normalizeUrl(options.startUrl);
  const defaultSitemapUrl = new URL('/sitemap.xml', start).toString();
  const maxEntries = boundedInteger(options.maxEntries, 50_000, 1, 100_000);
  const initialDeclarations = [
    { value: options.sitemapUrl ?? defaultSitemapUrl, source: options.sitemapUrl ? 'configured' as const : 'default' as const },
    ...(options.sitemapUrls ?? []).map((value) => ({ value, source: 'robots_txt' as const })),
  ];
  const initialReferences: SitemapReference[] = [];
  const initialFailures: SitemapFetchFailure[] = [];
  for (const { value, source } of initialDeclarations.slice(0, maxEntries)) {
    try {
      const normalizedUrl = normalizeUrl(value);
      initialReferences.push({ url: value, normalizedUrl, source, sourceSitemap: null, finalUrl: null });
    } catch (error) {
      initialFailures.push({
        url: value,
        reason: error instanceof Error ? `Invalid sitemap URL: ${error.message}` : 'Invalid sitemap URL',
        code: 'invalid_url',
      });
    }
  }
  const initialUrls = [...new Set(initialReferences.map((reference) => reference.normalizedUrl))];
  const maxDocuments = boundedInteger(options.maxDocuments, 100, 1, 501);
  const maxCompressedBytes = boundedInteger(options.maxCompressedBytes, 5 * 1024 * 1024, 1_024, 20 * 1024 * 1024);
  const maxDecompressedBytes = boundedInteger(options.maxDecompressedBytes, 10 * 1024 * 1024, 1_024, 30 * 1024 * 1024);
  const fetchOptions: HttpFetcherOptions = {
    startUrl: start,
    includeSubdomains: options.includeSubdomains ?? false,
    timeoutMs: options.timeoutMs ?? 15_000,
    maxBytes: maxCompressedBytes,
    userAgent: options.userAgent ?? 'SEO-Site-Inspector',
  };

  const result: SitemapTreeResult = {
    documents: [], failures: initialFailures, warnings: [], entries: [], duplicateEntries: [], duplicateSitemaps: [],
    references: initialReferences, duplicateReferences: [], duplicateDocumentAliases: [], truncated: initialDeclarations.length > maxEntries,
  };
  const pending: Array<{ url: string; sourceSitemap: string | null }> = initialUrls.map((url) => ({ url, sourceSitemap: null }));
  const visited = new Set<string>();
  const finalUrlByAlias = new Map<string, string>();
  const sitemapReferences = new Map<string, { count: number; sourceSitemaps: Set<string> }>();
  let fetchAttempts = 0;
  let processedPageEntryCount = 0;
  let childReferenceCount = 0;
  let failureLimitReached = false;
  const recordFailure = (failure: SitemapFetchFailure): void => {
    if (result.failures.length >= maxEntries) {
      result.truncated = true;
      failureLimitReached = true;
      return;
    }
    result.failures.push(failure);
  };

  while (pending.length > 0) {
    if (failureLimitReached || processedPageEntryCount >= maxEntries) {
      result.truncated = true;
      break;
    }
    const pendingDocument = pending.shift();
    const requestedUrl = pendingDocument?.url;
    const sourceSitemap = pendingDocument?.sourceSitemap ?? undefined;
    if (!requestedUrl || visited.has(requestedUrl)) continue;
    visited.add(requestedUrl);

    if (!isWithinCrawlScope(requestedUrl, start, options.includeSubdomains ?? false)) {
      recordFailure({ url: requestedUrl, ...(sourceSitemap ? { sourceSitemap } : {}), reason: 'Sitemap URL is outside the configured crawl scope', code: 'outside_scope' });
      continue;
    }

    if (fetchAttempts >= maxDocuments) {
      result.truncated = true;
      recordFailure({ url: requestedUrl, ...(sourceSitemap ? { sourceSitemap } : {}), reason: 'Maximum sitemap document count reached', code: 'document_limit' });
      break;
    }

    let response: HttpFetchResult;
    fetchAttempts += 1;
    try {
      response = await fetchDocument(requestedUrl, fetchOptions);
    } catch (error) {
      recordFailure({
        url: requestedUrl,
        ...(sourceSitemap ? { sourceSitemap } : {}),
        reason: error instanceof Error ? error.message : 'Unknown fetch error',
        code: 'fetch_failed',
      });
      continue;
    }

    let finalUrl: string;
    try {
      finalUrl = normalizeUrl(response.finalUrl);
    } catch {
      recordFailure({ url: requestedUrl, ...(sourceSitemap ? { sourceSitemap } : {}), reason: 'Sitemap response has an invalid final URL', code: 'fetch_failed' });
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
    if (finalUrl !== requestedUrl && result.documents.some((document) => normalizeUrl(document.finalUrl) === finalUrl)) {
      visited.add(finalUrl);
      finalUrlByAlias.set(finalUrl, finalUrl);
      continue;
    }

    if (response.status < 200 || response.status >= 300 || response.status === 206) {
      recordFailure({ url: requestedUrl, ...(sourceSitemap ? { sourceSitemap } : {}), reason: `HTTP status ${response.status}`, code: 'http_error' });
      continue;
    }

    let xml: string;
    try {
      xml = decodeSitemapBody(response, maxDecompressedBytes);
    } catch (error) {
      const code = (error as { code?: string }).code;
      recordFailure({
        url: requestedUrl,
        ...(sourceSitemap ? { sourceSitemap } : {}),
        reason: error instanceof Error ? error.message : 'Unable to decode sitemap',
        code: code === 'invalid_xml' ? 'invalid_xml' : code === 'decompressed_too_large' ? 'decompressed_too_large' : code === 'unsupported_content' ? 'unsupported_content' : 'decompression_failed',
      });
      continue;
    }

    let parsed: ParsedSitemap;
    try {
      parsed = parseSitemap(xml);
    } catch (error) {
      recordFailure({
        url: requestedUrl,
        ...(sourceSitemap ? { sourceSitemap } : {}),
        reason: error instanceof SitemapParseError ? error.message : 'Invalid sitemap XML',
        code: 'invalid_xml',
      });
      continue;
    }

    const remainingEntrySlots = Math.max(0, maxEntries - (parsed.type === 'urlset' ? processedPageEntryCount : childReferenceCount));
    if (parsed.invalidEntries.length + parsed.entries.length > remainingEntrySlots) result.truncated = true;
    const invalidEntriesToProcess = parsed.invalidEntries.slice(0, remainingEntrySlots);
    for (const invalid of invalidEntriesToProcess) {
      if (failureLimitReached) break;
      recordFailure({ url: invalid.rawLoc ?? requestedUrl, sourceSitemap: requestedUrl, reason: `Invalid sitemap location: ${invalid.reason}`, code: 'invalid_entry' });
    }
    if (parsed.type === 'urlset') processedPageEntryCount += invalidEntriesToProcess.length;
    else childReferenceCount += invalidEntriesToProcess.length;
    const validEntriesToProcess = parsed.entries.slice(0, Math.max(0, maxEntries - (parsed.type === 'urlset' ? processedPageEntryCount : childReferenceCount)));
    if (validEntriesToProcess.length < parsed.entries.length) result.truncated = true;
    if ((parsed.invalidLastmod?.length ?? 0) + result.warnings.length > maxEntries) result.truncated = true;
    for (const invalid of (parsed.invalidLastmod ?? []).slice(0, Math.max(0, maxEntries - result.warnings.length))) {
      result.warnings.push({
        url: invalid.rawLoc ?? requestedUrl,
        sourceSitemap: requestedUrl,
        reason: invalid.value ? `Invalid sitemap lastmod value: ${invalid.value}` : 'Sitemap lastmod element is present but empty',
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
      entryCount: parsed.entries.length,
      redirectChain: response.redirectChain,
    });

    if (parsed.type === 'urlset') {
      processedPageEntryCount += validEntriesToProcess.length;
      for (const entry of validEntriesToProcess) {
        if (failureLimitReached) break;
        if (!isWithinCrawlScope(entry.loc, start, options.includeSubdomains ?? false)) {
          recordFailure({ url: entry.loc, sourceSitemap: requestedUrl, reason: 'Sitemap page URL is outside the configured crawl scope', code: 'outside_scope' });
          continue;
        }
        result.entries.push({ loc: entry.loc, ...(entry.lastmod ? { lastmod: entry.lastmod } : {}), sourceSitemap: requestedUrl });
      }
      continue;
    }

    childReferenceCount += validEntriesToProcess.length;
    for (const entry of validEntriesToProcess) {
      if (failureLimitReached) break;
      let childUrl: string;
      try { childUrl = normalizeUrl(entry.loc); }
      catch { recordFailure({ url: entry.loc, sourceSitemap: requestedUrl, reason: 'Invalid sitemap URL in sitemap index', code: 'invalid_xml' }); continue; }
      if (!isWithinCrawlScope(childUrl, start, options.includeSubdomains ?? false)) {
        recordFailure({ url: childUrl, sourceSitemap: requestedUrl, reason: 'Nested sitemap is outside the configured crawl scope', code: 'outside_scope' });
        continue;
      }
      const reference = sitemapReferences.get(childUrl) ?? { count: 0, sourceSitemaps: new Set<string>() };
      reference.count += 1;
      reference.sourceSitemaps.add(requestedUrl);
      sitemapReferences.set(childUrl, reference);
      result.references.push({ url: entry.loc, normalizedUrl: childUrl, source: 'sitemap_index', sourceSitemap: requestedUrl, finalUrl: finalUrlByAlias.get(childUrl) ?? null });
      if (!visited.has(childUrl) && !pending.some((item) => item.url === childUrl)) pending.push({ url: childUrl, sourceSitemap: requestedUrl });
    }
  }

  const occurrences = new Map<string, { count: number; sourceSitemaps: Set<string> }>();
  for (const entry of result.entries) {
    const normalizedUrl = normalizeUrl(entry.loc);
    const current = occurrences.get(normalizedUrl) ?? { count: 0, sourceSitemaps: new Set<string>() };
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
      explicitReferences: references.filter((reference) =>
        reference.source !== 'default' && reference.source !== 'sitemap_index'),
    }))
    .filter((group) => group.explicitReferences.length > 1)
    .map(({ normalizedUrl, explicitReferences }) => ({
      normalizedUrl,
      occurrenceCount: explicitReferences.length,
      sources: [...new Set(explicitReferences.map((reference) => reference.source))].sort(),
      sourceSitemaps: [...new Set(explicitReferences.flatMap((reference) =>
        reference.sourceSitemap ? [reference.sourceSitemap] : []))].sort(),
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

  return result;
}
