#!/usr/bin/env node
/**
 * Diagnostic-only comparison of Node fetch (Undici) and cURL.
 * cURL redirects are handled manually: every hop is scope-checked, DNS-checked,
 * and pinned to a validated address before cURL is allowed to connect.
 * This script is not used by the production crawler.
 *
 * Run: node --experimental-strip-types scripts/compare-http-transports.mjs
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import {
  validateCrawlTargetUrl,
  validateResolvedAddresses,
} from '../packages/crawler/src/target-validation.ts';

const DOMAINS = ['motostar.kiev.ua', 'yellowride.com.ua', 'motoshkola.kiev.ua'];
const MARKER = '/__seo_site_inspector_redirect_check__?__seo_inspector=1';
const TIMEOUT_MS = 15_000;
const CONNECT_TIMEOUT_SECONDS = 8;
const MAX_REDIRECTS = 6;
const MAX_BODY_BYTES = 256 * 1024;
const USER_AGENT = 'SEO-Site-Inspector-Transport-Experiment/1.0';
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export function getCurlOutputTarget(platform = process.platform) {
  return platform === 'win32' ? 'NUL' : '/dev/null';
}

const CURL_OUTPUT_TARGET = getCurlOutputTarget();

export function isAllowedHost(hostname, domain) {
  const normalized = hostname.toLowerCase().replace(/\.$/, '');
  return normalized === domain || normalized === `www.${domain}`;
}

export function validateExperimentUrl(input, domain) {
  const validation = validateCrawlTargetUrl(input);
  if (!validation.ok) return { ok: false, reason: validation.reason };
  const url = new URL(validation.url);
  if (!isAllowedHost(url.hostname, domain)) {
    return { ok: false, reason: 'redirect_outside_test_allowlist' };
  }
  return { ok: true, url, hostname: validation.hostname };
}

export function getRedirectTarget(location, currentUrl, domain) {
  let next;
  try {
    next = new URL(location, currentUrl);
  } catch {
    return { ok: false, reason: 'invalid_redirect_location' };
  }
  const validation = validateExperimentUrl(next.toString(), domain);
  if (!validation.ok) return validation;
  if (new URL(currentUrl).protocol === 'https:' && validation.url.protocol !== 'https:') {
    return { ok: false, reason: 'https_downgrade_blocked' };
  }
  return { ok: true, url: validation.url };
}

export function buildCurlResolveEntry(hostname, port, address) {
  const pinnedAddress = isIP(address) === 6 ? `[${address}]` : address;
  return `${hostname}:${port}:${pinnedAddress}`;
}

export async function resolveValidatedAddress(hostname, lookupFn = lookup) {
  const family = isIP(hostname);
  if (family) return { address: hostname, family };

  const records = await lookupFn(hostname, { all: true, verbatim: true });
  const validation = validateResolvedAddresses(records.map((record) => record.address));
  if (!validation.ok) throw new Error(validation.reason);
  const selected = records[0];
  if (!selected || (selected.family !== 4 && selected.family !== 6)) {
    throw new Error('dns_returned_invalid_address');
  }
  return { address: selected.address, family: selected.family };
}

function parseCurlHeaders(output) {
  const blocks = [];
  let current = null;
  for (const line of output.split(/\r?\n/)) {
    if (/^HTTP\/\d(?:\.\d)?\s+\d+/i.test(line)) {
      if (current) blocks.push(current);
      current = { statusLine: line, location: null };
    } else if (current && /^location:/i.test(line)) {
      current.location = line.slice(line.indexOf(':') + 1).trim();
    }
  }
  if (current) blocks.push(current);
  return blocks.at(-1) ?? null;
}

function curlOnce(url, pinnedAddress) {
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const args = [
    '--disable', '--silent', '--show-error', '--noproxy', '*',
    '--max-redirs', '0', '--max-time', String(TIMEOUT_MS / 1000),
    '--connect-timeout', String(CONNECT_TIMEOUT_SECONDS),
    '--max-filesize', String(MAX_BODY_BYTES),
    '--proto', '=http,https',
    '--user-agent', USER_AGENT,
    '--header', 'Accept: text/html,*/*;q=0.8',
    '--dump-header', '-', '--output', CURL_OUTPUT_TARGET,
    '--write-out', '\\n__CURL_META__%{http_code}|%{size_download}',
  ];
  const hostname = url.hostname.replace(/^\\[|\\]$/g, '');
  if (!isIP(hostname)) {
    args.push('--resolve', buildCurlResolveEntry(hostname, port, pinnedAddress.address));
  }
  args.push(url.toString());

  const result = spawnSync('curl', args, {
    encoding: 'utf8',
    timeout: TIMEOUT_MS + 2_000,
    maxBuffer: 256 * 1024,
  });
  const stdout = result.stdout ?? '';
  const block = parseCurlHeaders(stdout);
  const meta = /__CURL_META__(\d+)\|(\d+)/.exec(stdout);
  const status = meta ? Number(meta[1]) : Number(/\s(\d{3})/.exec(block?.statusLine ?? '')?.[1]) || null;
  return {
    status,
    location: block?.location ?? null,
    bytesReceived: meta ? Number(meta[2]) : null,
    exitCode: result.status,
    error: result.error?.message ?? (result.status !== 0 ? (result.stderr ?? stdout).slice(-500) : null),
  };
}

export async function probeWithCurl(startUrl, domain, dependencies = {}) {
  const lookupFn = dependencies.lookup ?? lookup;
  let current = startUrl;
  const redirects = [];
  const visited = new Set([current]);
  let bytesReceived = 0;

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const validated = validateExperimentUrl(current, domain);
      if (!validated.ok) {
        return { client: 'curl', status: null, finalUrl: current, redirects, bytesReceived, error: validated.reason };
      }
      const pinned = await resolveValidatedAddress(validated.hostname, lookupFn);
      const response = curlOnce(validated.url, pinned);
      bytesReceived += response.bytesReceived ?? 0;

      if (response.error) {
        return { client: 'curl', status: response.status, finalUrl: current, redirects, bytesReceived, complete: false, error: response.error };
      }
      if (!REDIRECT_STATUSES.has(response.status) || !response.location) {
        return { client: 'curl', status: response.status, finalUrl: current, redirects, bytesReceived, complete: true };
      }
      if (hop === MAX_REDIRECTS) {
        return { client: 'curl', status: response.status, finalUrl: current, redirects, bytesReceived, complete: false, error: 'too_many_redirects' };
      }

      const next = getRedirectTarget(response.location, current, domain);
      if (!next.ok) {
        return { client: 'curl', status: response.status, finalUrl: current, redirects, bytesReceived, complete: false, error: next.reason };
      }
      const nextUrl = next.url.toString();
      if (visited.has(nextUrl)) {
        return { client: 'curl', status: response.status, finalUrl: current, redirects, bytesReceived, complete: false, error: 'redirect_loop' };
      }
      redirects.push({ from: current, to: nextUrl, status: response.status });
      visited.add(nextUrl);
      current = nextUrl;
    }
  } catch (error) {
    return {
      client: 'curl',
      status: null,
      finalUrl: current,
      redirects,
      bytesReceived,
      complete: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  return { client: 'curl', status: null, finalUrl: current, redirects, bytesReceived, complete: false, error: 'unexpected_exit' };
}

async function probeWithFetch(startUrl, domain) {
  let current = startUrl;
  const redirects = [];
  const visited = new Set([current]);
  let status = null;
  let bytesReceived = 0;

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const validated = validateExperimentUrl(current, domain);
      if (!validated.ok) {
        return { client: 'fetch/undici', status, finalUrl: current, redirects, bytesReceived, error: validated.reason };
      }
      // Resolve and validate DNS before fetch as a guard against private/mixed answers.
      // Undici itself cannot pin this resolution; this side of the experiment remains
      // diagnostic only and is not used as a production transport.
      await resolveValidatedAddress(validated.hostname);
      const response = await fetch(validated.url, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': USER_AGENT, accept: 'text/html,*/*;q=0.8' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = response.status;
      const location = response.headers.get('location');

      if (REDIRECT_STATUSES.has(status) && location) {
        if (hop === MAX_REDIRECTS) {
          await response.body?.cancel();
          return { client: 'fetch/undici', status, finalUrl: current, redirects, bytesReceived, error: 'too_many_redirects' };
        }
        const next = getRedirectTarget(location, current, domain);
        await response.body?.cancel();
        if (!next.ok) {
          return { client: 'fetch/undici', status, finalUrl: current, redirects, bytesReceived, error: next.reason };
        }
        const nextUrl = next.url.toString();
        if (visited.has(nextUrl)) {
          return { client: 'fetch/undici', status, finalUrl: current, redirects, bytesReceived, error: 'redirect_loop' };
        }
        redirects.push({ from: current, to: nextUrl, status });
        visited.add(nextUrl);
        current = nextUrl;
        continue;
      }

      if (!response.body) return { client: 'fetch/undici', status, finalUrl: current, redirects, bytesReceived, complete: true };
      const reader = response.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bytesReceived += value.byteLength;
          if (bytesReceived > MAX_BODY_BYTES) {
            await reader.cancel();
            return { client: 'fetch/undici', status, finalUrl: current, redirects, bytesReceived, complete: false, error: 'body_limit_exceeded' };
          }
        }
      } finally {
        reader.releaseLock();
      }
      return { client: 'fetch/undici', status, finalUrl: current, redirects, bytesReceived, complete: true };
    }
  } catch (error) {
    return {
      client: 'fetch/undici', status, finalUrl: current, redirects, bytesReceived, complete: false,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    };
  }
  return { client: 'fetch/undici', status, finalUrl: current, redirects, bytesReceived, error: 'unexpected_exit' };
}


export function classifyProbeResult(result) {
  if (result.complete === true && !result.error) return 'completed';
  const error = String(result.error ?? '');
  if (result.error === 'body_limit_exceeded' || /curl:\s*\(63\)|maximum allowed file size/i.test(error)) {
    return 'body_limit_exceeded';
  }
  if (/redirect_loop|too_many_redirects|redirect_outside_test_allowlist|https_downgrade_blocked|invalid_redirect_location/.test(error)) {
    return 'redirect_error';
  }
  return 'transport_error';
}

export function createClientSummary() {
  return {
    requests: 0,
    responsesReceived: 0,
    completedResponses: 0,
    bodyLimitExceeded: 0,
    redirectErrors: 0,
    transportErrors: 0,
    httpStatusCounts: {},
  };
}

export function recordProbeResult(summary, result) {
  summary.requests += 1;
  if (result.status !== null && result.status !== undefined) {
    summary.responsesReceived += 1;
    const key = String(result.status);
    summary.httpStatusCounts[key] = (summary.httpStatusCounts[key] ?? 0) + 1;
  }
  const outcome = classifyProbeResult(result);
  if (outcome === 'completed') summary.completedResponses += 1;
  else if (outcome === 'body_limit_exceeded') summary.bodyLimitExceeded += 1;
  else if (outcome === 'redirect_error') summary.redirectErrors += 1;
  else summary.transportErrors += 1;
}

export function compareProbeResults(fetchResult, curlResult) {
  const fetchOutcome = classifyProbeResult(fetchResult);
  const curlOutcome = classifyProbeResult(curlResult);
  const sameStatus = fetchResult.status === curlResult.status;
  const sameFinalUrl = fetchResult.finalUrl === curlResult.finalUrl;
  const sameRedirectChain = JSON.stringify(fetchResult.redirects) === JSON.stringify(curlResult.redirects);
  const sameOutcome = fetchOutcome === curlOutcome;
  return {
    sameStatus,
    sameFinalUrl,
    sameRedirectChain,
    sameOutcome,
    exactMatch: sameStatus && sameFinalUrl && sameRedirectChain && sameOutcome,
  };
}

async function main() {
  const summary = {};
  for (const domain of DOMAINS) {
    summary[domain] = {
      fetch: createClientSummary(),
      curl: createClientSummary(),
      comparisons: {
        total: 0,
        exactMatches: 0,
        statusMismatches: 0,
        finalUrlMismatches: 0,
        redirectChainMismatches: 0,
        outcomeMismatches: 0,
      },
    };
    const bases = [
      `http://${domain}/`, `https://${domain}/`,
      `http://www.${domain}/`, `https://www.${domain}/`,
    ];
    const urls = [...bases, ...bases.map((base) => new URL(MARKER, base).toString())];
    for (const requestedUrl of urls) {
      const fetchResult = await probeWithFetch(requestedUrl, domain);
      const curlResult = await probeWithCurl(requestedUrl, domain);
      const comparison = compareProbeResults(fetchResult, curlResult);
      console.log(JSON.stringify({ domain, requestedUrl, fetch: fetchResult, curl: curlResult, comparison }));
      recordProbeResult(summary[domain].fetch, fetchResult);
      recordProbeResult(summary[domain].curl, curlResult);
      summary[domain].comparisons.total += 1;
      if (comparison.exactMatch) summary[domain].comparisons.exactMatches += 1;
      if (!comparison.sameStatus) summary[domain].comparisons.statusMismatches += 1;
      if (!comparison.sameFinalUrl) summary[domain].comparisons.finalUrlMismatches += 1;
      if (!comparison.sameRedirectChain) summary[domain].comparisons.redirectChainMismatches += 1;
      if (!comparison.sameOutcome) summary[domain].comparisons.outcomeMismatches += 1;
    }
  }
  console.log('SUMMARY ' + JSON.stringify(summary, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
