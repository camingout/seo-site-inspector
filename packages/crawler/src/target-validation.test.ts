import { describe, expect, it } from 'vitest';
import { validateCrawlTargetUrl, validateResolvedAddresses } from './target-validation.js';

describe('validateCrawlTargetUrl', () => {
  it('allows public HTTP and HTTPS hostnames but marks them for DNS validation', () => {
    expect(validateCrawlTargetUrl('https://example.com/path')).toMatchObject({
      ok: true,
      hostname: 'example.com',
      requiresDnsResolution: true,
    });
    expect(validateCrawlTargetUrl('http://8.8.8.8/')).toMatchObject({
      ok: true,
      hostname: '8.8.8.8',
      requiresDnsResolution: false,
    });
  });

  it.each([
    'http://127.0.0.1/',
    'http://10.1.2.3/',
    'http://172.16.0.1/',
    'http://192.168.1.1/',
    'http://169.254.169.254/',
    'http://100.64.0.1/',
    'http://192.0.2.1/',
    'http://198.51.100.1/',
    'http://203.0.113.1/',
    'http://224.0.0.1/',
    'http://255.255.255.255/',
  ])('rejects non-public IPv4 target %s', (url) => {
    expect(validateCrawlTargetUrl(url)).toMatchObject({ ok: false, reason: 'non_public_ip' });
  });

  it.each([
    'http://127.1/',
    'http://2130706433/',
    'http://0177.0.0.1/',
    'http://0x7f000001/',
  ])('rejects alternate IPv4 URL notation after WHATWG URL normalization: %s', (url) => {
    expect(validateCrawlTargetUrl(url)).toMatchObject({ ok: false, reason: 'non_public_ip' });
  });

  it('applies IPv4 policy to IPv4-mapped IPv6 addresses', () => {
    expect(validateCrawlTargetUrl('https://[::ffff:8.8.8.8]/').ok).toBe(true);
    expect(validateCrawlTargetUrl('https://[::ffff:127.0.0.1]/')).toMatchObject({
      ok: false,
      reason: 'non_public_ip',
    });
  });

  it('allows a public IPv4 address', () => {
    expect(validateCrawlTargetUrl('https://1.1.1.1/').ok).toBe(true);
  });

  it.each([
    'http://[::]/',
    'http://[::1]/',
    'http://[fc00::1]/',
    'http://[fe80::1]/',
    'http://[ff02::1]/',
    'http://[2001:db8::1]/',
    'http://[2001::1]/',
    'http://[2001:0100::1]/',
    'http://[2001:01ff::1]/',
    'http://[2002::1]/',
    'http://[5f00::1]/',
    'http://[5f00:ffff::1]/',
    'http://[64:ff9b::1]/',
    'http://[64:ff9b::c0a8:0101]/',
    'http://[64:ff9b:1::1]/',
    'http://[64:ff9b:1:ffff::1]/',
    'http://[2d00::1]/',
    'http://[2dff:ffff:ffff:ffff:ffff:ffff:ffff:ffff]/',
    'http://[2e00::1]/',
    'http://[2fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff]/',
    'http://[3000::1]/',
    'http://[37ff:ffff:ffff:ffff:ffff:ffff:ffff:ffff]/',
    'http://[3800::1]/',
    'http://[3bff:ffff:ffff:ffff:ffff:ffff:ffff:ffff]/',
    'http://[3c00::1]/',
    'http://[3dff:ffff:ffff:ffff:ffff:ffff:ffff:ffff]/',
    'http://[3e00::1]/',
    'http://[3eff:ffff:ffff:ffff:ffff:ffff:ffff:ffff]/',
    'http://[3f00::1]/',
    'http://[3fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff]/',
    'http://[::ffff:127.0.0.1]/',
  ])('rejects non-public IPv6 target %s', (url) => {
    expect(validateCrawlTargetUrl(url)).toMatchObject({ ok: false, reason: 'non_public_ip' });
  });

  it('allows a public IPv6 address', () => {
    expect(validateCrawlTargetUrl('https://[2606:4700:4700::1111]/').ok).toBe(true);
  });

  it.each([
    'http://localhost/',
    'http://sub.localhost/',
    'http://printer.local/',
    'http://service.internal/',
    'http://metadata.google.internal/',
    'http://host.docker.internal/',
  ])('rejects local or infrastructure hostname %s', (url) => {
    expect(validateCrawlTargetUrl(url)).toMatchObject({ ok: false, reason: 'non_public_hostname' });
  });

  it('rejects unsupported protocols, malformed URLs, and embedded credentials', () => {
    expect(validateCrawlTargetUrl('file:///etc/passwd')).toMatchObject({ ok: false, reason: 'unsupported_protocol' });
    expect(validateCrawlTargetUrl('not a url')).toMatchObject({ ok: false, reason: 'invalid_url' });
    expect(validateCrawlTargetUrl('https://user:pass@example.com/')).toMatchObject({
      ok: false,
      reason: 'url_credentials_not_allowed',
    });
  });

  it('normalizes a trailing dot in the returned hostname', () => {
    expect(validateCrawlTargetUrl('https://example.com./')).toMatchObject({
      ok: true,
      hostname: 'example.com',
    });
  });
});

describe('validateResolvedAddresses', () => {
  it('requires at least one DNS answer', () => {
    expect(validateResolvedAddresses([])).toMatchObject({ ok: false, reason: 'dns_no_addresses' });
  });

  it('accepts only when every DNS answer is public', () => {
    expect(validateResolvedAddresses(['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946'])).toEqual({ ok: true });
    expect(validateResolvedAddresses(['93.184.216.34', '127.0.0.1'])).toMatchObject({
      ok: false,
      reason: 'dns_resolved_non_public_ip',
    });
    expect(validateResolvedAddresses(['::ffff:10.0.0.1'])).toMatchObject({
      ok: false,
      reason: 'dns_resolved_non_public_ip',
    });
  });

  it('rejects malformed DNS answers', () => {
    expect(validateResolvedAddresses(['not-an-ip'])).toMatchObject({
      ok: false,
      reason: 'dns_returned_invalid_address',
    });
  });
});
