import { describe, expect, it } from 'vitest';
import { isWithinCrawlScope } from './url-scope.js';

describe('isWithinCrawlScope', () => {
  it('allows the same host and port', () => {
    expect(isWithinCrawlScope('https://example.com/page', 'https://example.com/')).toBe(true);
    expect(isWithinCrawlScope('https://example.com:8443/page', 'https://example.com:8443/')).toBe(true);
  });

  it('rejects other hosts and suffix lookalikes', () => {
    expect(isWithinCrawlScope('https://other.example.com/', 'https://example.com/')).toBe(false);
    expect(isWithinCrawlScope('https://example.com.attacker.test/', 'https://example.com/')).toBe(false);
  });

  it('allows subdomains only when explicitly enabled', () => {
    expect(isWithinCrawlScope('https://shop.example.com/', 'https://example.com/')).toBe(false);
    expect(isWithinCrawlScope('https://shop.example.com/', 'https://example.com/', true)).toBe(true);
  });

  it('does not treat DNS names ending in an IP address as subdomains of that IP', () => {
    expect(isWithinCrawlScope('https://attacker.8.8.8/', 'https://8.8.8.8/', true)).toBe(false);
    expect(isWithinCrawlScope('https://8.8.8.8/page', 'https://8.8.8.8/', true)).toBe(true);
  });

  it('keeps IPv6 literal scope exact even when subdomains are enabled', () => {
    expect(isWithinCrawlScope('https://[2606:4700:4700::1111]/page', 'https://[2606:4700:4700::1111]/', true)).toBe(true);
  });

  it('treats implicit HTTP and HTTPS ports as different ports', () => {
    expect(isWithinCrawlScope('http://example.com/', 'https://example.com/')).toBe(false);
    expect(isWithinCrawlScope('https://example.com/', 'http://example.com/')).toBe(false);
    expect(isWithinCrawlScope('https://example.com:443/', 'https://example.com/')).toBe(true);
    expect(isWithinCrawlScope('http://example.com:80/', 'http://example.com/')).toBe(true);
  });

  it('rejects different ports and non-http protocols', () => {
    expect(isWithinCrawlScope('https://example.com:8443/', 'https://example.com/')).toBe(false);
    expect(isWithinCrawlScope('file:///etc/passwd', 'https://example.com/')).toBe(false);
  });
});
