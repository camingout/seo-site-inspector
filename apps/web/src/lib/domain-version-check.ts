import { isIP } from 'node:net';
import {
  fetchHttpPage,
  HttpFetcherError,
  type HttpFetchResult,
  type HttpRedirectHop,
  type HttpFetcherErrorCode,
  type HttpFetcherDiagnostics,
} from '@seo-inspector/crawler';

export type DomainProbeStage =
  'dns' | 'connection' | 'tls' | 'http' | 'redirect' | 'validation' | 'unknown';

export interface DomainProbe {
  url: string;
  stage: DomainProbeStage | null;
  status: number | null;
  finalUrl: string | null;
  redirectChain: HttpRedirectHop[];
  error: string | null;
  errorCode: HttpFetcherErrorCode | null;
  diagnostics: HttpFetcherDiagnostics | null;
  pathPreserved: boolean | null;
  pathProbeStatus: number | null;
  pathProbeFinalUrl: string | null;
  pathProbeError: string | null;
  pathProbeErrorCode: HttpFetcherErrorCode | null;
  pathProbeDiagnostics: HttpFetcherDiagnostics | null;
}

export interface DomainVersionCheck {
  domain: string;
  primaryUrl: string | null;
  suggestedPrimaryUrl: string | null;
  ready: boolean;
  duplicateHosts: boolean;
  requiresPrimaryChoice: boolean;
  probes: DomainProbe[];
  warnings: string[];
  issues: string[];
}

type ProbeFetcher = (
  url: string,
  startUrl: string,
  signal?: AbortSignal,
) => Promise<HttpFetchResult>;

function diagnoseStage(error: unknown): DomainProbeStage {
  if (!(error instanceof HttpFetcherError)) return 'unknown';
  if (error.code.startsWith('dns_')) return 'dns';
  if (
    error.code === 'invalid_target' ||
    error.code === 'dns_resolved_non_public_ip' ||
    error.code === 'dns_returned_invalid_address'
  )
    return 'validation';
  if (
    error.code === 'redirect_rejected' ||
    error.code === 'too_many_redirects' ||
    error.code === 'redirect_loop'
  )
    return 'redirect';
  if (error.code === 'request_timeout' || error.code === 'request_failed') {
    return /\b(SSL|TLS|CERT|CERTIFICATE|HANDSHAKE|ERR_TLS)\b/i.test(error.message)
      ? 'tls'
      : 'connection';
  }
  return 'unknown';
}

function normalizeDomainInput(input: string): { domain: string } {
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error('Вкажи повну адресу сайту, наприклад https://example.com.');
  }
  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.port
  ) {
    throw new Error('Підтримуються лише публічні HTTP/HTTPS адреси без логіна та пароля.');
  }
  const domain = parsed.hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  if (!domain || isIP(domain) !== 0 || domain.includes(':')) {
    throw new Error('Перевірка версій домену підтримує доменні імена, а не IP-адреси.');
  }
  return { domain };
}

function normalizePrimary(input: string | undefined, domain: string): string | null {
  if (!input) return null;
  if (input.length > 2_048) throw new Error('Основна адреса не може перевищувати 2048 символів.');
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error('Основна адреса має бути повною HTTPS-адресою.');
  }
  const hostname = parsed.hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  if (
    parsed.protocol !== 'https:' ||
    hostname !== domain ||
    parsed.port ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(
      'Основною можна вибрати лише https://' + domain + '/ або https://www.' + domain + '/.',
    );
  }
  return 'https://' + parsed.hostname.toLowerCase() + '/';
}

function originUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin + '/';
  } catch {
    return null;
  }
}

export function buildAllowedRedirectOrigins(hostname: string): string[] {
  const domain = hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  return ['http://' + domain, 'https://' + domain, 'http://www.' + domain, 'https://www.' + domain];
}

async function defaultProbe(
  url: string,
  startUrl: string,
  signal?: AbortSignal,
): Promise<HttpFetchResult> {
  const parsed = new URL(url);
  const allowedRedirectOrigins = buildAllowedRedirectOrigins(parsed.hostname);
  return fetchHttpPage(url, {
    startUrl,
    maxRedirects: 5,
    timeoutMs: 12_000,
    maxBytes: 256 * 1_024,
    readBody: false,
    userAgent: 'SEO-Site-Inspector/1.0 (+domain-version-check)',
    allowedRedirectOrigins,
    ...(signal ? { signal } : {}),
  });
}

/**
 * Checks only apex/www homepage variants through the crawler's SSRF-safe HTTP
 * client, including DNS validation, IP pinning and redirect validation.
 */
export async function checkDomainVersions(
  input: string,
  primaryInput?: string,
  probe: ProbeFetcher = defaultProbe,
  signal?: AbortSignal,
): Promise<DomainVersionCheck> {
  signal?.throwIfAborted();
  const { domain } = normalizeDomainInput(input);
  const primaryUrl = normalizePrimary(primaryInput, domain);
  const urls = [
    'http://' + domain + '/',
    'https://' + domain + '/',
    'http://www.' + domain + '/',
    'https://www.' + domain + '/',
  ];

  const probes = await Promise.all(
    urls.map(async (url): Promise<DomainProbe> => {
      try {
        // Each protocol/host variant is its own narrowly scoped probe. This lets HTTP
        // variants be checked without weakening the crawler's global origin/port policy.
        const result = await probe(url, url, signal);
        return {
          url,
          stage: 'http',
          status: result.status,
          finalUrl: result.finalUrl,
          redirectChain: result.redirectChain,
          error: null,
          errorCode: null,
          diagnostics: null,
          pathPreserved: null,
          pathProbeStatus: null,
          pathProbeFinalUrl: null,
          pathProbeError: null,
          pathProbeErrorCode: null,
          pathProbeDiagnostics: null,
        };
      } catch (error) {
        if (signal?.aborted) throw signal.reason ?? error;
        return {
          url,
          stage: diagnoseStage(error),
          status: null,
          finalUrl: null,
          redirectChain: [],
          error:
            error instanceof Error
              ? error.message.slice(0, 300)
              : 'Не вдалося підключитися до адреси.',
          errorCode: error instanceof HttpFetcherError ? error.code : null,
          diagnostics: error instanceof HttpFetcherError ? (error.diagnostics ?? null) : null,
          pathPreserved: null,
          pathProbeStatus: null,
          pathProbeFinalUrl: null,
          pathProbeError: null,
          pathProbeErrorCode: null,
          pathProbeDiagnostics: null,
        };
      }
    }),
  );

  const pathProbePath = '/__seo_site_inspector_redirect_check__';
  const pathProbeQuery = '?__seo_inspector=1';
  await Promise.all(
    probes.map(async (item) => {
      try {
        const pathUrl = new URL(item.url);
        pathUrl.pathname = pathProbePath;
        pathUrl.search = pathProbeQuery;
        const pathProbeUrl = pathUrl.toString();
        const result = await probe(pathProbeUrl, pathProbeUrl, signal);
        const final = new URL(result.finalUrl);
        item.pathProbeStatus = result.status;
        item.pathProbeFinalUrl = result.finalUrl;
        item.pathPreserved = final.pathname === pathProbePath && final.search === pathProbeQuery;
        item.pathProbeError = null;
        item.pathProbeErrorCode = null;
        item.pathProbeDiagnostics = null;
      } catch (error) {
        if (signal?.aborted) throw signal.reason ?? error;
        item.pathPreserved = null;
        item.pathProbeStatus = null;
        item.pathProbeFinalUrl = null;
        item.pathProbeError =
          error instanceof Error
            ? error.message.slice(0, 300)
            : 'Не вдалося перевірити шлях і параметри.';
        item.pathProbeErrorCode = error instanceof HttpFetcherError ? error.code : null;
        item.pathProbeDiagnostics =
          error instanceof HttpFetcherError ? (error.diagnostics ?? null) : null;
        if (
          error instanceof HttpFetcherError &&
          (error.code === 'too_many_redirects' ||
            error.code === 'redirect_rejected' ||
            error.code === 'redirect_loop')
        )
          item.pathPreserved = false;
      }
    }),
  );

  const independentHosts = new Set(
    probes
      .filter((item) => item.status === 200 && item.finalUrl)
      .map((item) => new URL(item.finalUrl!).hostname.toLowerCase()),
  );
  const duplicateHosts = independentHosts.has(domain) && independentHosts.has('www.' + domain);

  const httpsResults = probes.filter((item) => item.url.startsWith('https://'));
  const converged = httpsResults.find(
    (item) =>
      item.status === 200 &&
      item.finalUrl &&
      httpsResults.every(
        (other) => other.status === 200 && originUrl(other.finalUrl) === originUrl(item.finalUrl),
      ),
  );
  const suggestedPrimaryUrl = converged?.finalUrl ? originUrl(converged.finalUrl) : null;

  const selectedPrimary = primaryUrl ?? suggestedPrimaryUrl;
  const issues: string[] = [];
  const warnings: string[] = [];
  const selectedProbe = selectedPrimary
    ? probes.find((item) => item.url === selectedPrimary)
    : undefined;

  if (duplicateHosts) {
    warnings.push(
      'Обидва хости — ' +
        domain +
        ' та www.' +
        domain +
        ' — незалежно повертають 200 OK. ' +
        'Аудит продовжиться за обраною адресою, але для усунення дублів ' +
        'налаштуй постійне перенаправлення альтернативного хоста.',
    );
  }
  if (!selectedPrimary) {
    issues.push(
      'Не вдалося автоматично визначити єдину HTTPS-адресу сайту. Вибери основну адресу.',
    );
  } else if (
    !selectedProbe ||
    selectedProbe.status !== 200 ||
    originUrl(selectedProbe.finalUrl) !== selectedPrimary
  ) {
    issues.push(
      'Обрана основна адреса не повертає 200 OK без переходу на інший хост. Перевір доступність сайту або вибери іншу адресу.',
    );
  }

  if (selectedPrimary) {
    for (const item of probes) {
      if (item.error) {
        if (item.errorCode === 'too_many_redirects' || item.errorCode === 'redirect_rejected') {
          issues.push(
            item.url + ': виявлено цикл або некоректне перенаправлення (' + item.error + ').',
          );
        } else {
          warnings.push(
            item.url +
              ': адресу не вдалося перевірити (' +
              item.error +
              '). Це окрема проблема доступності, а не доказ дублювання хостів.',
          );
        }
        continue;
      }
      if (item.pathPreserved === false) {
        issues.push(item.url + ': перенаправлення змінює шлях або query-параметри URL.');
      } else if (item.pathProbeError) {
        issues.push(
          item.url +
            ': не вдалося підтвердити збереження шляху й query-параметрів (' +
            item.pathProbeError +
            '). Повтори перевірку після усунення проблеми.',
        );
      }
      if (
        item.url !== selectedPrimary &&
        item.finalUrl &&
        originUrl(item.finalUrl) !== selectedPrimary &&
        !duplicateHosts
      ) {
        issues.push(
          item.url +
            ' завершується на ' +
            originUrl(item.finalUrl) +
            ', а не на обраній основній адресі.',
        );
      }
      if (
        item.url !== selectedPrimary &&
        originUrl(item.finalUrl) === selectedPrimary &&
        item.status !== 200
      ) {
        issues.push(
          item.url +
            ' перенаправляється на основну адресу, але та повертає HTTP ' +
            item.status +
            ' замість 200 OK.',
        );
      }
      if (
        item.url !== selectedPrimary &&
        item.finalUrl &&
        originUrl(item.finalUrl) === selectedPrimary
      ) {
        if (item.redirectChain.some((hop) => hop.status !== 301 && hop.status !== 308)) {
          warnings.push(
            item.url +
              ': використовується тимчасове перенаправлення. У SEO-конфігурації зазвичай краще використовувати постійний 301 або 308, якщо це підтримує платформа.',
          );
        }
        if (item.redirectChain.length > 1) {
          warnings.push(
            item.url +
              ': ланцюжок містить ' +
              item.redirectChain.length +
              ' перенаправлення. Це не блокує аудит і не знижує оцінку: усі переходи ведуть на обрану основну адресу. За можливості ланцюжок можна скоротити, але це залежить від можливостей хостингу та платформи.',
          );
        }
      }
      if (item.status !== null && item.status >= 400) {
        warnings.push(item.url + ' повертає HTTP ' + item.status + '.');
      }
    }
  }

  const ready = Boolean(
    selectedPrimary &&
    selectedProbe?.status === 200 &&
    originUrl(selectedProbe.finalUrl) === selectedPrimary &&
    issues.length === 0,
  );

  return {
    domain,
    primaryUrl,
    suggestedPrimaryUrl,
    ready,
    duplicateHosts,
    requiresPrimaryChoice: duplicateHosts && !primaryUrl,
    probes,
    warnings: [...new Set(warnings)],
    issues: [...new Set(issues)],
  };
}
