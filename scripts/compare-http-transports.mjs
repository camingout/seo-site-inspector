#!/usr/bin/env node
/**
 * Diagnostic-only comparison of Node's built-in fetch (Undici) and cURL.
 *
 * This script is deliberately NOT used by the crawler. It probes only the
 * fixed public domains below, follows redirects manually in fetch, and never
 * changes audit results. Run with: node scripts/compare-http-transports.mjs
 */
import { spawnSync } from 'node:child_process';

const DOMAINS = ['motostar.kiev.ua', 'yellowride.com.ua', 'motoshkola.kiev.ua'];
const VARIANTS = (domain) => [
  `http://${domain}/`,
  `https://${domain}/`,
  `http://www.${domain}/`,
  `https://www.${domain}/`,
];
const PATH = '/__seo_site_inspector_redirect_check__?__seo_inspector=1';
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 6;
const MAX_BODY_BYTES = 256 * 1024;
const USER_AGENT = 'SEO-Site-Inspector-Transport-Experiment/1.0';

function allowedHost(hostname, domain) {
  return hostname === domain || hostname === `www.${domain}`;
}

async function probeWithFetch(startUrl, domain) {
  let current = startUrl;
  const redirectChain = [];
  let responseStatus = null;
  let bytesReceived = 0;

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': USER_AGENT, accept: 'text/html,*/*;q=0.8' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      responseStatus = response.status;
      const location = response.headers.get('location');

      if ([301, 302, 303, 307, 308].includes(response.status) && location) {
        if (hop === MAX_REDIRECTS) {
          await response.body?.cancel();
          return { client: 'fetch/undici', status: responseStatus, finalUrl: current, redirects: redirectChain, error: 'too_many_redirects', bytesReceived };
        }
        const next = new URL(location, current);
        if (!['http:', 'https:'].includes(next.protocol) || !allowedHost(next.hostname, domain)) {
          await response.body?.cancel();
          return { client: 'fetch/undici', status: responseStatus, finalUrl: current, redirects: redirectChain, error: 'redirect_outside_test_allowlist', bytesReceived };
        }
        redirectChain.push({ from: current, to: next.toString(), status: response.status });
        await response.body?.cancel();
        current = next.toString();
        continue;
      }

      if (!response.body) return { client: 'fetch/undici', status: responseStatus, finalUrl: current, redirects: redirectChain, bytesReceived, complete: true };
      const reader = response.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bytesReceived += value.byteLength;
          if (bytesReceived > MAX_BODY_BYTES) {
            await reader.cancel();
            return { client: 'fetch/undici', status: responseStatus, finalUrl: current, redirects: redirectChain, bytesReceived, complete: false, error: 'body_limit_exceeded' };
          }
        }
      } finally {
        reader.releaseLock();
      }
      return { client: 'fetch/undici', status: responseStatus, finalUrl: current, redirects: redirectChain, bytesReceived, complete: true };
    }
  } catch (error) {
    return {
      client: 'fetch/undici',
      status: responseStatus,
      finalUrl: current,
      redirects: redirectChain,
      bytesReceived,
      complete: false,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    };
  }
  return { client: 'fetch/undici', status: responseStatus, finalUrl: current, redirects: redirectChain, bytesReceived, error: 'unexpected_exit' };
}

function probeWithCurl(startUrl) {
  const args = [
    '--silent', '--show-error', '--location', '--max-redirs', String(MAX_REDIRECTS),
    '--max-time', String(TIMEOUT_MS / 1000), '--connect-timeout', '8',
    '--proto', '=http,https', '--proto-redir', '=http,https',
    '--user-agent', USER_AGENT, '--dump-header', '-', '--output', '/dev/null',
    '--write-out', '\\n__CURL_META__%{http_code}|%{url_effective}|%{num_redirects}|%{size_download}',
    startUrl,
  ];
  const result = spawnSync('curl', args, { encoding: 'utf8', timeout: TIMEOUT_MS + 2_000, maxBuffer: 1024 * 1024 });
  const output = (result.stdout ?? '') + (result.stderr ? `\\nSTDERR: ${result.stderr}` : '');
  const blocks = [];
  let block = null;
  for (const line of (result.stdout ?? '').split(/\\r?\\n/)) {
    if (/^HTTP\\/\\d(?:\\.\\d)?\\s+\\d+/.test(line)) {
      if (block) blocks.push(block);
      block = { statusLine: line, location: null };
    } else if (block && /^location:/i.test(line)) {
      block.location = line.slice(line.indexOf(':') + 1).trim();
    }
  }
  if (block) blocks.push(block);
  const meta = /__CURL_META__(\\d+)\\|([^|]*)\\|(\\d+)\\|(\\d+)/.exec(result.stdout ?? '');
  return {
    client: 'curl',
    status: meta ? Number(meta[1]) : (blocks.length ? Number(/\\s(\\d{3})/.exec(blocks.at(-1).statusLine)?.[1]) || null : null),
    finalUrl: meta?.[2] || null,
    redirectCount: meta ? Number(meta[3]) : Math.max(0, blocks.length - 1),
    bytesReceived: meta ? Number(meta[4]) : null,
    responseBlocks: blocks,
    exitCode: result.status,
    error: result.error?.message ?? (result.status !== 0 ? output.slice(-500) : null),
  };
}

async function main() {
  const rows = [];
  for (const domain of DOMAINS) {
    for (const url of [...VARIANTS(domain), ...VARIANTS(domain).map((base) => new URL(PATH, base).toString())]) {
      const fetchResult = await probeWithFetch(url, domain);
      const curlResult = probeWithCurl(url);
      rows.push({ domain, requestedUrl: url, fetch: fetchResult, curl: curlResult });
      console.log(JSON.stringify(rows.at(-1)));
    }
  }
  const summary = rows.reduce((acc, row) => {
    const key = row.domain;
    acc[key] ??= { fetchSuccess: 0, curlSuccess: 0, fetchErrors: 0, curlErrors: 0, comparisons: 0 };
    if (row.fetch.status !== null && row.fetch.complete !== false) acc[key].fetchSuccess += 1;
    if (row.curl.status !== null && row.curl.exitCode === 0) acc[key].curlSuccess += 1;
    if (row.fetch.error) acc[key].fetchErrors += 1;
    if (row.curl.error) acc[key].curlErrors += 1;
    acc[key].comparisons += 1;
    return acc;
  }, {});
  console.log('SUMMARY ' + JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
