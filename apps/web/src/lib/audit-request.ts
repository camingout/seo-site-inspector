// prettier-ignore
export type RequestedAuditMode = 'combined' | 'sitemap' | 'crawl';
// prettier-ignore
export type RequestedAuditType = 'full' | 'template_deep';

// prettier-ignore
export interface CreateAuditRequest {
  siteUrl: string;
  primaryUrl?: string;
  mode: RequestedAuditMode;
  auditType: RequestedAuditType;
  includeSubdomains: boolean;
  maxPages?: number;
  concurrency?: number;
  timeoutMs?: number;
  maxHtmlBytes?: number;
  maxDepth?: number;
  maxRedirects?: number;
}

// prettier-ignore
type ParseResult =
  | { ok: true; value: CreateAuditRequest }
  | { ok: false; error: string };

// prettier-ignore
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// prettier-ignore
function boundedInteger(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number,
): string | null {
  if (value === undefined) return null;
  if (!Number.isSafeInteger(value) || Number(value) < minimum || Number(value) > maximum) {
    return field + ' must be an integer between ' + minimum + ' and ' + maximum;
  }
  return null;
}

/** Validates the small, public contract accepted by POST /api/audits. */
// prettier-ignore
export function parseCreateAuditRequest(value: unknown): ParseResult {
  if (!isRecord(value)) return { ok: false, error: 'Request body must be a JSON object' };

  if (
    typeof value.siteUrl !== 'string' ||
    value.siteUrl.trim().length === 0 ||
    value.siteUrl.length > 2_048
  ) {
    return { ok: false, error: 'siteUrl must be a non-empty URL no longer than 2048 characters' };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(value.siteUrl);
  } catch {
    return { ok: false, error: 'siteUrl must be a valid absolute URL' };
  }
  if (
    !['http:', 'https:'].includes(parsedUrl.protocol) ||
    parsedUrl.username ||
    parsedUrl.password
  ) {
    return { ok: false, error: 'siteUrl must use HTTP or HTTPS and must not contain credentials' };
  }

  if (
    value.primaryUrl !== undefined &&
    (typeof value.primaryUrl !== 'string' || value.primaryUrl.length > 2_048)
  ) {
    return { ok: false, error: 'primaryUrl must be a URL no longer than 2048 characters' };
  }

  const auditType = value.auditType ?? 'full';
  if (auditType !== 'full' && auditType !== 'template_deep') {
    return { ok: false, error: 'auditType must be full or template_deep' };
  }

  const mode = value.mode ?? 'combined';
  if (mode !== 'combined' && mode !== 'sitemap' && mode !== 'crawl') {
    return { ok: false, error: 'mode must be combined, sitemap, or crawl' };
  }
  if (value.includeSubdomains !== undefined && typeof value.includeSubdomains !== 'boolean') {
    return { ok: false, error: 'includeSubdomains must be a boolean' };
  }

  const limits: Array<[string, unknown, number, number]> = [
    ['maxPages', value.maxPages, 1, 500],
    ['concurrency', value.concurrency, 1, 10],
    ['timeoutMs', value.timeoutMs, 1_000, 60_000],
    ['maxHtmlBytes', value.maxHtmlBytes, 1_024, 20 * 1024 * 1024],
    ['maxDepth', value.maxDepth, 0, 100],
    ['maxRedirects', value.maxRedirects, 0, 10],
  ];
  for (const [field, candidate, minimum, maximum] of limits) {
    const error = boundedInteger(candidate, field, minimum, maximum);
    if (error) return { ok: false, error };
  }

  return {
    ok: true,
    value: {
      siteUrl: value.siteUrl.trim(),
      ...(typeof value.primaryUrl === 'string' ? { primaryUrl: value.primaryUrl.trim() } : {}),
      mode,
      auditType,
      includeSubdomains: value.includeSubdomains ?? false,
      ...(value.maxPages !== undefined ? { maxPages: value.maxPages as number } : {}),
      ...(value.concurrency !== undefined ? { concurrency: value.concurrency as number } : {}),
      ...(value.timeoutMs !== undefined ? { timeoutMs: value.timeoutMs as number } : {}),
      ...(value.maxHtmlBytes !== undefined ? { maxHtmlBytes: value.maxHtmlBytes as number } : {}),
      ...(value.maxDepth !== undefined ? { maxDepth: value.maxDepth as number } : {}),
      ...(value.maxRedirects !== undefined ? { maxRedirects: value.maxRedirects as number } : {}),
    },
  };
}

/**
 * Rejects cross-origin browser submissions as a CSRF guard. Audit and Pro
 * reports remain public; this check is not an authentication or privacy gate.
 * Public enqueue endpoints need separate abuse and rate-limit controls.
 */
// prettier-ignore
export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}
