import { describe, expect, it } from 'vitest';
import { isWithinCrawlScope } from './url-scope.js';

describe('isWithinCrawlScope', () => {
  it('allows the same host and port', () => {
    expect(isWithinCrawlScope('https://example.com/page', 'https://example.com/')).toBe(true);
    expect(isWithinCrawlScope('https://example.com:8443/page', 'https://example.com:8443/')).toBe(true);
  });

  it('treats only the www variant as the same site', () => {
    expect(isWithinCrawlScope('https://www.example.com/page', 'https://example.com/')).toBe(true);
    expect(isWithinCrawlScope('https://example.com/page', 'https://www.example.com/')).toBe(true);
    expect(isWithinCrawlScope('https://www.shop.example.com/page', 'https://example.com/')).toBe(false);
    expect(isWithinCrawlScope('https://shop.example.com/page', 'https://www.example.com/')).toBe(false);
  });

  it('rejects arbitrary subdomains and suffix lookalikes even when legacy inclusion is enabled', () => {
    expect(isWithinCrawlScope('https://shop.example.com/', 'https://example.com/')).toBe(false);
    expect(isWithinCrawlScope('https://shop.example.com/', 'https://example.com/', true)).toBe(false);
    expect(isWithinCrawlScope('https://example.com.attacker.test/', 'https://example.com/', true)).toBe(false);
  });

  it('keeps IP literal scope exact', () => {
    expect(isWithinCrawlScope('https://attacker.8.8.8/', 'https://8.8.8.8/', true)).toBe(false);
    expect(isWithinCrawlScope('https://8.8.8.8/page', 'https://8.8.8.8/', true)).toBe(true);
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
