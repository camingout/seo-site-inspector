import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyProbeResult,
  getCurlOutputTarget,
  compareProbeResults,
  createClientSummary,
  recordProbeResult,
} from './compare-http-transports.mjs';
import {
  buildCurlResolveEntry,
  getRedirectTarget,
  isAllowedHost,
  resolveValidatedAddress,
  validateExperimentUrl,
} from './compare-http-transports.mjs';

test('allows only apex and www hosts for the test domain', () => {
  assert.equal(isAllowedHost('example.com', 'example.com'), true);
  assert.equal(isAllowedHost('www.example.com', 'example.com'), true);
  assert.equal(isAllowedHost('shop.example.com', 'example.com'), false);
  assert.equal(isAllowedHost('example.com.attacker.test', 'example.com'), false);
});

test('rejects non-http protocols, credentials, and non-public destinations', () => {
  assert.equal(validateExperimentUrl('file:///etc/passwd', 'example.com').ok, false);
  assert.equal(validateExperimentUrl('https://user:pass@example.com/', 'example.com').ok, false);
  assert.equal(validateExperimentUrl('http://127.0.0.1/', 'example.com').ok, false);
  assert.equal(validateExperimentUrl('http://example.com/', 'example.com').ok, true);
});

test('validates relative redirects and rejects out-of-scope or downgrade targets', () => {
  const relative = getRedirectTarget('/next', 'https://example.com/start', 'example.com');
  assert.equal(relative.ok, true);
  if (relative.ok) assert.equal(relative.url.toString(), 'https://example.com/next');

  assert.equal(getRedirectTarget('https://shop.example.com/', 'https://example.com/', 'example.com').ok, false);
  assert.equal(getRedirectTarget('http://www.example.com/', 'https://example.com/', 'example.com').reason, 'https_downgrade_blocked');
  assert.equal(getRedirectTarget('javascript:alert(1)', 'https://example.com/', 'example.com').ok, false);
});

test('formats IPv4 and IPv6 addresses for curl --resolve', () => {
  assert.equal(buildCurlResolveEntry('example.com', 443, '203.0.113.10'), 'example.com:443:203.0.113.10');
  assert.equal(buildCurlResolveEntry('example.com', 443, '2001:4860:4860::8888'), 'example.com:443:[2001:4860:4860::8888]');
});

test('rejects mixed public/private DNS answers instead of selecting the public one', async () => {
  await assert.rejects(
    resolveValidatedAddress('example.com', async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.7', family: 4 },
    ]),
    /dns_resolved_non_public_ip/,
  );
});

test('pins cURL to a validated DNS answer', async () => {
  const result = await resolveValidatedAddress('example.com', async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
  ]);
  assert.deepEqual(result, { address: '93.184.216.34', family: 4 });
});


test('classifies HTTP responses with incomplete bodies as body-limit failures', () => {
  assert.equal(classifyProbeResult({
    status: 200, complete: false,
    error: 'curl: (63) Exceeded the maximum allowed file size (262144) with 262144 bytes',
  }), 'body_limit_exceeded');
  assert.equal(classifyProbeResult({
    status: 200, complete: false, error: 'body_limit_exceeded',
  }), 'body_limit_exceeded');
});

test('does not count HTTP error statuses as transport failures when the body completed', () => {
  assert.equal(classifyProbeResult({ status: 404, complete: true }), 'completed');
});

test('classifies redirect loops separately from transport errors', () => {
  assert.equal(classifyProbeResult({ status: 302, complete: false, error: 'redirect_loop' }), 'redirect_error');
});

test('records response receipt separately from completed response bodies', () => {
  const summary = createClientSummary();
  recordProbeResult(summary, {
    status: 200, complete: false,
    error: 'curl: (63) Exceeded the maximum allowed file size',
  });
  recordProbeResult(summary, { status: 404, complete: true });
  recordProbeResult(summary, { status: null, complete: false, error: 'ECONNRESET' });

  assert.deepEqual(summary, {
    requests: 3,
    responsesReceived: 2,
    completedResponses: 1,
    bodyLimitExceeded: 1,
    redirectErrors: 0,
    transportErrors: 1,
    httpStatusCounts: { '200': 1, '404': 1 },
  });
});

test('compares status, final URL, redirect chain, and terminal outcome independently', () => {
  const fetchResult = {
    status: 302, finalUrl: 'https://example.com/next',
    redirects: [{ from: 'https://example.com/', to: 'https://example.com/next', status: 302 }],
    complete: false, error: 'redirect_loop',
  };
  const curlResult = { ...fetchResult, redirects: [...fetchResult.redirects] };
  assert.deepEqual(compareProbeResults(fetchResult, curlResult), {
    sameStatus: true, sameFinalUrl: true, sameRedirectChain: true,
    sameOutcome: true, exactMatch: true,
  });
});


test('selects the platform null device for cURL output', () => {
  assert.equal(getCurlOutputTarget('win32'), 'NUL');
  assert.equal(getCurlOutputTarget('linux'), '/dev/null');
  assert.equal(getCurlOutputTarget('darwin'), '/dev/null');
});
