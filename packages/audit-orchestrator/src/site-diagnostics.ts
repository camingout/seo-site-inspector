import { isIP } from 'node:net';
import {
  deriveSiteDiagnosticInsights,
  siteDiagnosticsSchema,
  type SiteDiagnostics,
} from '@seo-inspector/shared';
import type { SitemapProfile } from '@seo-inspector/report-engine';
import type { GoogleInspectionBatchResult } from './google-search-console-batch.js';
import { isUrlWithinGoogleSearchConsoleProperty } from './google-search-console-sampling.js';

interface RdapBootstrap {
  services?: Array<[string[], string[]]>;
}
interface CachedRdap {
  expiresAt: number;
  signal: SiteDiagnostics['signals'][number];
}
export interface CollectSiteDiagnosticsInput {
  siteUrl: string;
  generatedAt: string;
  sitemapProfile?: SitemapProfile;
  googleInspectionBatch?: GoogleInspectionBatchResult;
}
export type SiteDiagnosticsCollector = (input: CollectSiteDiagnosticsInput) => Promise<SiteDiagnostics>;

const BOOTSTRAP_TTL_MS = 24 * 60 * 60 * 1_000;
const RDAP_TTL_MS = 6 * 60 * 60 * 1_000;
const FAILURE_TTL_MS = 2 * 60 * 1_000;
const REQUEST_TIMEOUT_MS = 4_000;
const MAX_CACHE_ENTRIES = 256;
let bootstrapCache: { expiresAt: number; services: Array<[string[], string[]]> } | null = null;
const rdapCache = new Map<string, CachedRdap>();

function domainFromSiteUrl(siteUrl: string): string | null {
  try {
    const hostname = new URL(siteUrl).hostname.toLowerCase().replace(/^www\./, '');
    if (!hostname.includes('.') || isIP(hostname) !== 0 || hostname === 'localhost') return null;
    return hostname;
  } catch {
    return null;
  }
}
async function fetchJson(url: string, fetcher: typeof fetch): Promise<{ response: Response; body: unknown }> {
  const response = await fetcher(url, {
    headers: { accept: 'application/rdap+json, application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    redirect: 'error',
  });
  let body: unknown = null;
  try { body = await response.json(); } catch { /* Keep non-JSON provider response as unavailable. */ }
  return { response, body };
}
async function getBootstrap(fetcher: typeof fetch): Promise<Array<[string[], string[]]>> {
  if (bootstrapCache && bootstrapCache.expiresAt > Date.now()) return bootstrapCache.services;
  const { response, body } = await fetchJson('https://data.iana.org/rdap/dns.json', fetcher);
  if (!response.ok || typeof body !== 'object' || body === null ||
      !Array.isArray((body as RdapBootstrap).services)) {
    throw new Error('IANA RDAP bootstrap data is unavailable or invalid');
  }
  const services = (body as RdapBootstrap).services as Array<[string[], string[]]>;
  bootstrapCache = { services, expiresAt: Date.now() + BOOTSTRAP_TTL_MS };
  return services;
}
function rdapBaseForDomain(domain: string, services: Array<[string[], string[]]>): string | null {
  const labels = domain.split('.');
  for (let offset = 0; offset < labels.length; offset += 1) {
    const suffix = labels.slice(offset).join('.');
    const match = services.find(([tlds]) => tlds.some((tld) => tld.toLowerCase() === suffix));
    const candidate = match?.[1]?.find((value) => {
      try { return new URL(value).protocol === 'https:'; } catch { return false; }
    });
    if (candidate) return candidate.endsWith('/') ? candidate : candidate + '/';
  }
  return null;
}
function registrarName(body: Record<string, unknown>): string | null {
  const entities = Array.isArray(body.entities) ? body.entities : [];
  for (const entity of entities) {
    if (typeof entity !== 'object' || entity === null) continue;
    const item = entity as Record<string, unknown>;
    if (!Array.isArray(item.roles) || !item.roles.includes('registrar')) continue;
    const vcard = item.vcardArray;
    if (!Array.isArray(vcard) || !Array.isArray(vcard[1])) continue;
    for (const field of vcard[1]) {
      if (Array.isArray(field) && field[0] === 'fn' && typeof field[3] === 'string') return field[3];
    }
  }
  return null;
}
async function collectDomainSignal(domain: string | null, generatedAt: string, fetcher: typeof fetch): Promise<SiteDiagnostics['signals'][number]> {
  const checkedAt = generatedAt;
  if (!domain) {
    return { kind: 'domain_registration', status: 'inconclusive', checkedAt, source: 'IANA RDAP', note: 'Не вдалося визначити публічний домен для RDAP-перевірки.', registered: null, registrationAt: null, expirationAt: null, registrar: null };
  }
  const cached = rdapCache.get(domain);
  if (cached && cached.expiresAt > Date.now()) {
    // The cached RDAP facts are reusable, but checkedAt belongs to this audit.
    return { ...cached.signal, checkedAt };
  }
  let signal: SiteDiagnostics['signals'][number];
  try {
    const services = await getBootstrap(fetcher);
    const base = rdapBaseForDomain(domain, services);
    if (!base) {
      signal = { kind: 'domain_registration', status: 'inconclusive', checkedAt, source: 'IANA RDAP', note: 'Для доменної зони не знайдено RDAP-сервер у реєстрі IANA.', registered: null, registrationAt: null, expirationAt: null, registrar: null };
    } else {
      const endpoint = new URL('domain/' + encodeURIComponent(domain), base).toString();
      const { response, body } = await fetchJson(endpoint, fetcher);
      if (response.status === 404) {
        signal = { kind: 'domain_registration', status: 'inconclusive', checkedAt, source: new URL(base).host, note: 'RDAP-сервер не підтвердив запис домену; це не трактується як доказ незареєстрованості.', registered: null, registrationAt: null, expirationAt: null, registrar: null };
      } else if (!response.ok || typeof body !== 'object' || body === null) {
        signal = { kind: 'domain_registration', status: 'unavailable', checkedAt, source: new URL(base).host, note: 'RDAP-сервер не повернув придатні дані про домен.', registered: null, registrationAt: null, expirationAt: null, registrar: null };
      } else if ((body as Record<string, unknown>).objectClassName !== 'domain') {
        signal = { kind: 'domain_registration', status: 'inconclusive', checkedAt, source: new URL(base).host, note: 'RDAP-відповідь не має очікуваного типу об’єкта domain.', registered: null, registrationAt: null, expirationAt: null, registrar: null };
      } else {
        const record = body as Record<string, unknown>;
        const events = Array.isArray(record.events) ? record.events : [];
        const registration = events.find((event) => typeof event === 'object' && event !== null &&
          String((event as Record<string, unknown>).eventAction).toLowerCase() === 'registration');
        const expiration = events.find((event) => typeof event === 'object' && event !== null &&
          String((event as Record<string, unknown>).eventAction).toLowerCase() === 'expiration');
        const registrationDate = registration && typeof (registration as Record<string, unknown>).eventDate === 'string'
          ? new Date((registration as Record<string, unknown>).eventDate as string) : null;
        const expirationDate = expiration && typeof (expiration as Record<string, unknown>).eventDate === 'string'
          ? new Date((expiration as Record<string, unknown>).eventDate as string) : null;
        signal = {
          kind: 'domain_registration', status: 'available', checkedAt, source: new URL(base).host, note: null,
          registered: true,
          registrationAt: registrationDate && Number.isFinite(registrationDate.getTime()) ? registrationDate.toISOString() : null,
          expirationAt: expirationDate && Number.isFinite(expirationDate.getTime()) ? expirationDate.toISOString() : null,
          registrar: registrarName(record),
        };
      }
    }
  } catch {
    signal = { kind: 'domain_registration', status: 'unavailable', checkedAt, source: 'IANA RDAP', note: 'RDAP-перевірка не завершилася: таймаут, мережева помилка або некоректна відповідь.', registered: null, registrationAt: null, expirationAt: null, registrar: null };
  }
  if (rdapCache.size >= MAX_CACHE_ENTRIES) rdapCache.delete(rdapCache.keys().next().value as string);
  rdapCache.set(domain, { signal, expiresAt: Date.now() + (signal.status === 'available' ? RDAP_TTL_MS : FAILURE_TTL_MS) });
  return signal;
}

/**
 * Collects independent, cautious site signals. RDAP uses the IANA bootstrap
 * registry and bounded in-process TTL caching. Google Search Console is
 * explicitly inconclusive until an authorized integration is configured.
 */
export async function collectSiteDiagnostics(
  input: CollectSiteDiagnosticsInput,
  fetcher: typeof fetch = fetch,
): Promise<SiteDiagnostics> {
  const generatedAt = new Date(input.generatedAt).toISOString();
  const domainSignal = await collectDomainSignal(domainFromSiteUrl(input.siteUrl), generatedAt, fetcher);
  const batch = input.googleInspectionBatch;
  const batchMatchesAuditedSite = batch !== undefined &&
    isUrlWithinGoogleSearchConsoleProperty(input.siteUrl, batch.siteUrl) &&
    batch.results.every((result) =>
      result.siteUrl === batch.siteUrl &&
      isUrlWithinGoogleSearchConsoleProperty(result.inspectionUrl, batch.siteUrl)
    );
  const inspections = (batchMatchesAuditedSite ? batch?.results ?? [] : []).map((result) => ({
    url: result.inspectionUrl,
    verdict: result.verdict,
    coverageState: result.coverageState,
    lastCrawlTime: result.lastCrawlTime,
    googleCanonical: result.googleCanonical,
    userCanonical: result.userCanonical,
    referringSitemaps: result.referringSitemaps,
  }));
  const indexedUrlCount = inspections.filter((result) => result.verdict === 'PASS').length;
  const googleSignal: SiteDiagnostics['signals'][number] = batch && !batchMatchesAuditedSite ? {
    kind: 'google_presence',
    status: 'inconclusive',
    checkedAt: generatedAt,
    source: 'Google Search Console URL Inspection API',
    note: 'Результати URL Inspection належать іншій властивості Search Console і не можуть бути використані для цього аудиту.',
    checkedUrlCount: null,
    indexedUrlCount: null,
    evidenceUrls: [],
    inspections: [],
  } : batch && inspections.length > 0 ? {
    kind: 'google_presence',
    status: 'available',
    checkedAt: generatedAt,
    source: 'Google Search Console URL Inspection API',
    note: [
      `Успішно перевірено ${inspections.length} із ${batch.selectedUrlCount} вибраних URL.`,
      batch.failures.length ? `Помилок: ${batch.failures.length}.` : null,
      batch.stoppedReason ? `Пакет зупинено через: ${batch.stoppedReason}.` : null,
      'Висновок стосується лише успішно перевірених URL, а не всього сайту.',
    ].filter(Boolean).join(' '),
    checkedUrlCount: inspections.length,
    indexedUrlCount,
    evidenceUrls: inspections.map((result) => result.url),
    inspections,
  } : {
    kind: 'google_presence',
    status: batch ? 'unavailable' : 'inconclusive',
    checkedAt: generatedAt,
    source: 'Google Search Console URL Inspection API',
    note: batch
      ? 'Не вдалося отримати успішних результатів URL Inspection; перевірте помилки авторизації, доступу або квоти.'
      : 'Перевірку індексації буде доступно після підключення авторизованого Google Search Console. Наявність URL у sitemap не використовується як доказ індексації.',
    checkedUrlCount: null,
    indexedUrlCount: null,
    evidenceUrls: [],
    inspections: [],
  };
  const sitemapSignal: SiteDiagnostics['signals'][number] = input.sitemapProfile ? {
    kind: 'sitemap_freshness',
    status: 'available',
    checkedAt: generatedAt,
    source: 'Crawler sitemap inventory',
    note: input.sitemapProfile.inventory === 'complete'
      ? 'Використано повний інвентар sitemap, зібраний під час обходу.'
      : 'Інвентар sitemap частковий; висновки обмежені зібраною вибіркою.',
    documentCount: input.sitemapProfile.documentCount,
    inventoryStatus: input.sitemapProfile.inventory,
    fetchFailureCount: input.sitemapProfile.fetchFailureCount,
    truncated: input.sitemapProfile.truncated,
    totalUrlCount: input.sitemapProfile.sampledUrlCount,
    validLastmodCount: input.sitemapProfile.lastmod.validCount,
    newestLastmodAt: input.sitemapProfile.lastmod.newestAt ?? null,
    oldestLastmodAt: input.sitemapProfile.lastmod.oldestAt ?? null,
    fetchedAt: input.sitemapProfile.fetchedAt ?? null,
  } : {
    kind: 'sitemap_freshness',
    status: 'inconclusive',
    checkedAt: generatedAt,
    source: 'Crawler sitemap inventory',
    note: 'У результатах цього аудиту немає інвентарю sitemap для аналізу lastmod.',
    documentCount: null,
    totalUrlCount: null,
    validLastmodCount: null,
    newestLastmodAt: null,
    oldestLastmodAt: null,
    fetchedAt: null,
  };
  const signals = [googleSignal, domainSignal, sitemapSignal];
  return siteDiagnosticsSchema.parse({
    generatedAt,
    signals,
    insights: deriveSiteDiagnosticInsights(signals, generatedAt),
  });
}
