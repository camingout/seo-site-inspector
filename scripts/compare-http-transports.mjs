#!/usr/bin/env node
/**
 * Diagnostic-only comparison of Node's built-in fetch (Undici) and cURL.
 * This experiment is not used by the crawler and never changes audit results.
 * Run with: node scripts/compare-http-transports.mjs
 */
import { spawnSync } from 'node:child_process';

const DOMAINS = ['motostar.kiev.ua', 'yellowride.com.ua', 'motoshkola.kiev.ua'];
const variants = (domain) => [
  \`http://\${domain}/\`,
  \`https://\${domain}/\`,
  \`http://www.\${domain}/\`,
  \`https://www.\${domain}/\`,
];
const marker = '/__seo_site_inspector_redirect_check__?__seo_inspector=1';
const timeoutMs = 15_000;
const maxRedirects = 6;
const maxBodyBytes = 256 * 1024;
const userAgent = 'SEO-Site-Inspector-Transport-Experiment/1.0';

function isAllowedHost(hostname, domain) {
  return hostname === domain || hostname === \`www.\${domain}\`;
}

async function probeWithFetch(startUrl, domain) {
  let current = startUrl;
  const redirects = [];
  let status = null;
  let bytesReceived = 0;

  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const response = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'user-agent': userAgent, accept: 'text/html,*/*;q=0.8' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = response.status;
      const location = response.headers.get('location');

      if ([301, 302, 303, 307, 308].includes(status) && location) {
        if (hop === maxRedirects) {
          await response.body?.cancel();
          return { client: 'fetch/undici', status, finalUrl: current, redirects, bytesReceived, error: 'too_many_redirects' };
        }
        const next = new URL(location, current);
        if (!['http:', 'https:'].includes(next.protocol) || !isAllowedHost(next.hostname, domain)) {
          await response.body?.cancel();
          return { client: 'fetch/undici', status, finalUrl: current, redirects, bytesReceived, error: 'redirect_outside_test_allowlist' };
        }
        redirects.push({ from: current, to: next.toString(), status });
        await response.body?.cancel();
        current = next.toString();
        continue;
      }

      if (!response.body) return { client: 'fetch/undici', status, finalUrl: current, redirects, bytesReceived, complete: true };
      const reader = response.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bytesReceived += value.byteLength;
          if (bytesReceived > maxBodyBytes) {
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
      client: 'fetch/undici',
      status,
      finalUrl: current,
      redirects,
      bytesReceived,
      complete: false,
      error: error instanceof Error ? \`\${error.name}: \${error.message}\` : String(error),
    };
  }
  return { client: 'fetch/undici', status, finalUrl: current, redirects, bytesReceived, error: 'unexpected_exit' };
}

function probeWithCurl(startUrl) {
  const args = [
    '--silent', '--show-error', '--location', '--max-redirs', String(maxRedirects),
    '--max-time', String(timeoutMs / 1000), '--connect-timeout', '8',
    '--proto', '=http,https', '--proto-redir', '=http,https',
    '--user-agent', userAgent, '--dump-header', '-', '--output', '/dev/null',
    '--write-out', '\\n__CURL_META__%{http_code}|%{url_effective}|%{num_redirects}|%{size_download}',
    startUrl,
  ];
  const result = spawnSync('curl', args, { encoding: 'utf8', timeout: timeoutMs + 2_000, maxBuffer: 1024 * 1024 });
  const output = (result.stdout ?? '') + (result.stderr ? \`\\nSTDERR: \${result.stderr}\` : '');
  const responseBlocks = [];
  let block = null;
  for (const line of (result.stdout ?? '').split(/\\r?\\n/)) {
    if (/^HTTP\\/\\d(?:\\.\\d)?\\s+\\d+/.test(line)) {
      if (block) responseBlocks.push(block);
      block = { statusLine: line, location: null };
    } else if (block && /^location:/i.test(line)) {
      block.location = line.slice(line.indexOf(':') + 1).trim();
    }
  }
  if (block) responseBlocks.push(block);
  const meta = /__CURL_META__(\\d+)\\|([^|]*)\\|(\\d+)\\|(\\d+)/.exec(result.stdout ?? '');
  return {
    client: 'curl',
    status: meta ? Number(meta[1]) : (responseBlocks.length ? Number(/\\s(\\d{3})/.exec(responseBlocks.at(-1).statusLine)?.[1]) || null : null),
    finalUrl: meta?.[2] || null,
    redirectCount: meta ? Number(meta[3]) : Math.max(0, responseBlocks.length - 1),
    bytesReceived: meta ? Number(meta[4]) : null,
    responseBlocks,
    exitCode: result.status,
    error: result.error?.message ?? (result.status !== 0 ? output.slice(-500) : null),
  };
}

async function main() {
  const summary = {};
  for (const domain of DOMAINS) {
    summary[domain] = { fetchSuccess: 0, curlSuccess: 0, fetchErrors: 0, curlErrors: 0, comparisons: 0 };
    const urls = [...variants(domain), ...variants(domain).map((base) => new URL(marker, base).toString())];
    for (const requestedUrl of urls) {
      const fetchResult = await probeWithFetch(requestedUrl, domain);
      const curlResult = probeWithCurl(requestedUrl);
      console.log(JSON.stringify({ domain, requestedUrl, fetch: fetchResult, curl: curlResult }));
      if (fetchResult.status !== null && fetchResult.complete !== false) summary[domain].fetchSuccess += 1;
      if (curlResult.status !== null && curlResult.exitCode === 0) summary[domain].curlSuccess += 1;
      if (fetchResult.error) summary[domain].fetchErrors += 1;
      if (curlResult.error) summary[domain].curlErrors += 1;
      summary[domain].comparisons += 1;
    }
  }
  console.log('SUMMARY ' + JSON.stringify(summary, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
