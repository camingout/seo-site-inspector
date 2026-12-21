export interface GoogleUrlInspectionInput { inspectionUrl: string; siteUrl: string; accessToken: string; languageCode?: string }
export interface GoogleUrlInspectionResult { inspectionUrl: string; siteUrl: string; verdict: string | null; coverageState: string | null; lastCrawlTime: string | null; googleCanonical: string | null; userCanonical: string | null; referringSitemaps: string[] }
export type GoogleSearchConsoleErrorCode = 'invalid_input' | 'outside_property' | 'unauthorized' | 'forbidden' | 'quota_exceeded' | 'http_error' | 'invalid_response';
export class GoogleSearchConsoleError extends Error {
  constructor(readonly code: GoogleSearchConsoleErrorCode, message: string, readonly httpStatus: number | null = null) { super(message); this.name = 'GoogleSearchConsoleError'; }
}
const ENDPOINT = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect';
function required(value: string, field: string): string { if (typeof value !== 'string' || !value.trim()) throw new GoogleSearchConsoleError('invalid_input', field + ' is required.'); return value.trim(); }
function withinProperty(urlValue: string, propertyValue: string): boolean {
  let url: URL; try { url = new URL(urlValue); } catch { return false; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) return false;
  if (propertyValue.startsWith('sc-domain:')) {
    const domain = propertyValue.slice(10).toLowerCase().replace(/^\.+|\.+$/g, '');
    const host = url.hostname.toLowerCase();
    return Boolean(domain) && (host === domain || host.endsWith('.' + domain));
  }
  let property: URL; try { property = new URL(propertyValue); } catch { return false; }
  if (!['http:', 'https:'].includes(property.protocol) || property.username || property.password || property.search || property.hash || !propertyValue.endsWith('/')) return false;
  return url.origin === property.origin && url.pathname.startsWith(property.pathname);
}
function nullable(value: unknown): string | null { return typeof value === 'string' && value.length ? value : null; }
function isQuotaReason(value: unknown): boolean { return typeof value === 'string' && /quota|rate.?limit|resource[_ ]exhausted/i.test(value); }
/** Read only structured provider error fields; never return or log the provider's message/body. */
async function isForbiddenQuotaError(response: Response): Promise<boolean> {
  try {
    const payload: unknown = await response.clone().json();
    if (typeof payload !== 'object' || payload === null) return false;
    const error = (payload as Record<string, unknown>).error;
    if (typeof error !== 'object' || error === null) return false;
    const details = error as Record<string, unknown>;
    if (isQuotaReason(details.status) || isQuotaReason(details.message)) return true;
    const legacyReasons = Array.isArray(details.errors)
      ? details.errors.some((entry) => typeof entry === 'object' && entry !== null && isQuotaReason((entry as Record<string, unknown>).reason))
      : false;
    const structuredReasons = Array.isArray(details.details)
      ? details.details.some((entry) => typeof entry === 'object' && entry !== null && isQuotaReason((entry as Record<string, unknown>).reason))
      : false;
    return legacyReasons || structuredReasons;
  } catch { return false; }
}
/** Calls the read-only URL Inspection endpoint; token acquisition remains outside this module. */
export async function inspectGoogleIndexedUrl(input: GoogleUrlInspectionInput, fetcher: typeof fetch = fetch): Promise<GoogleUrlInspectionResult> {
  const inspectionUrl = required(input.inspectionUrl, 'inspectionUrl');
  const siteUrl = required(input.siteUrl, 'siteUrl');
  const accessToken = required(input.accessToken, 'accessToken');
  if (!withinProperty(inspectionUrl, siteUrl)) throw new GoogleSearchConsoleError('outside_property', 'The inspected URL is not within the selected Search Console property.');
  let response: Response;
  try {
    response = await fetcher(ENDPOINT, { method: 'POST', headers: { authorization: 'Bearer ' + accessToken, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ inspectionUrl, siteUrl, languageCode: input.languageCode?.trim() || 'uk-UA' }), signal: AbortSignal.timeout(10_000), redirect: 'error' });
  } catch { throw new GoogleSearchConsoleError('http_error', 'Google URL Inspection request failed before a response was received.'); }
  if (response.status === 401) throw new GoogleSearchConsoleError('unauthorized', 'Google rejected the supplied authorization.', 401);
  if (response.status === 403) {
    if (await isForbiddenQuotaError(response)) throw new GoogleSearchConsoleError('quota_exceeded', 'Google URL Inspection quota or rate limit was reached.', 403);
    throw new GoogleSearchConsoleError('forbidden', 'The Google account cannot inspect URLs for this property.', 403);
  }
  if (response.status === 429) throw new GoogleSearchConsoleError('quota_exceeded', 'Google URL Inspection quota or rate limit was reached.', 429);
  if (!response.ok) throw new GoogleSearchConsoleError('http_error', 'Google URL Inspection returned HTTP ' + response.status + '.', response.status);
  let payload: unknown; try { payload = await response.json(); } catch { throw new GoogleSearchConsoleError('invalid_response', 'Google URL Inspection returned invalid JSON.', response.status); }
  if (typeof payload !== 'object' || payload === null || typeof (payload as Record<string, unknown>).inspectionResult !== 'object' || (payload as Record<string, unknown>).inspectionResult === null) throw new GoogleSearchConsoleError('invalid_response', 'Google URL Inspection response did not contain inspectionResult.', response.status);
  const result = (payload as { inspectionResult: Record<string, unknown> }).inspectionResult;
  const index = typeof result.indexStatusResult === 'object' && result.indexStatusResult !== null ? result.indexStatusResult as Record<string, unknown> : {};
  const sitemaps = Array.isArray(index.sitemap) ? index.sitemap.filter((v): v is string => typeof v === 'string') : [];
  return { inspectionUrl, siteUrl, verdict: nullable(index.verdict), coverageState: nullable(index.coverageState), lastCrawlTime: nullable(index.lastCrawlTime), googleCanonical: nullable(index.googleCanonical), userCanonical: nullable(index.userCanonical), referringSitemaps: sitemaps };
}
