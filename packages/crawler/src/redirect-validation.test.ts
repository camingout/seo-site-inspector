import { describe, expect, it } from 'vitest';
import { validateRedirectTarget } from './redirect-validation.js';

describe('validateRedirectTarget', () => {
  const start = 'https://example.com/';

  it('resolves relative redirects inside the crawl scope', () => {
    expect(validateRedirectTarget('/next', 'https://example.com/current', start)).toMatchObject({
      ok: true,
      url: 'https://example.com/next',
    });
  });

  it('allows an HTTP to HTTPS upgrade on the default ports', () => {
    expect(validateRedirectTarget('https://example.com/secure', 'http://example.com/', 'http://example.com/')).toMatchObject({
      ok: true,
    });
  });

  it('does not allow an HTTP to HTTPS upgrade onto a different non-default port', () => {
    expect(validateRedirectTarget('https://example.com:8443/secure', 'http://example.com/', 'http://example.com/')).toMatchObject({
      ok: false,
      reason: 'redirect_outside_crawl_scope',
    });
  });

  it('rejects HTTPS to HTTP downgrade', () => {
    expect(validateRedirectTarget('http://example.com/plain', 'https://example.com/', start)).toMatchObject({
      ok: false,
      reason: 'https_downgrade',
    });
  });

  it.each([
    'https://attacker.example.org/path',
    'https://example.com.attacker.example.org/path',
    'https://example.com:8443/path',
  ])('rejects redirect outside the original crawl scope: %s', (location) => {
    expect(validateRedirectTarget(location, start, start)).toMatchObject({
      ok: false,
      reason: 'redirect_outside_crawl_scope',
    });
  });

  it('allows cross-authority redirects only when explicitly enabled', () => {
    expect(validateRedirectTarget('https://cdn.example.net/robots.txt', start, start, false, true)).toMatchObject({
      ok: true,
      url: 'https://cdn.example.net/robots.txt',
    });
    expect(validateRedirectTarget('https://cdn.example.net/robots.txt', start, start)).toMatchObject({
      ok: false,
      reason: 'redirect_outside_crawl_scope',
    });
  });

  it('still rejects private IPs when cross-authority redirects are enabled', () => {
    expect(validateRedirectTarget('http://127.0.0.1/admin', start, start, false, true)).toMatchObject({
      ok: false,
      reason: 'non_public_ip',
    });
  });

  it('rejects a redirect to a private IP even if supplied as a location', () => {
    expect(validateRedirectTarget('http://127.0.0.1/admin', start, start)).toMatchObject({
      ok: false,
      reason: 'non_public_ip',
    });
  });

  it('rejects malformed redirect locations', () => {
    expect(validateRedirectTarget('http://[invalid', start, start)).toMatchObject({
      ok: false,
      reason: 'invalid_redirect',
    });
  });

  it('allows the www variant but rejects arbitrary subdomains', () => {
    expect(validateRedirectTarget('https://www.example.com/', start, start, true)).toMatchObject({
      ok: true,
      hostname: 'www.example.com',
    });
    expect(validateRedirectTarget('https://shop.example.com/', start, start, true)).toMatchObject({
      ok: false,
      reason: 'redirect_outside_crawl_scope',
    });
  });
});
