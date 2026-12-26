import test from 'node:test';
import assert from 'node:assert/strict';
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
