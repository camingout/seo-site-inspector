import { describe, expect, it } from 'vitest';
import { isSameOriginRequest, parseCreateAuditRequest } from './audit-request.js';

describe('create audit request validation', () => {
  it('accepts a valid URL and applies safe defaults', () => {
    expect(parseCreateAuditRequest({ siteUrl: 'https://example.com' })).toEqual({
      ok: true,
      value: { siteUrl: 'https://example.com', mode: 'combined', auditType: 'full', includeSubdomains: false },
    });
  });

  it('preserves the requested crawl mode for template deep audits while the crawler still seeds sitemap URLs', () => {
    expect(parseCreateAuditRequest({
      siteUrl: 'https://example.com',
      mode: 'crawl',
      auditType: 'template_deep',
    })).toMatchObject({
      ok: true,
      value: { auditType: 'template_deep', mode: 'crawl' },
    });
  });

  it('accepts an explicitly selected primary HTTPS URL', () => {
    expect(parseCreateAuditRequest({
      siteUrl: 'https://example.com',
      primaryUrl: 'https://www.example.com/',
    })).toMatchObject({
      ok: true,
      value: { primaryUrl: 'https://www.example.com/' },
    });
  });

  it('rejects a non-string primary URL', () => {
    expect(parseCreateAuditRequest({ siteUrl: 'https://example.com', primaryUrl: 42 })).toMatchObject({
      ok: false,
      error: 'primaryUrl must be a URL no longer than 2048 characters',
    });
  });

  it('accepts bounded crawl settings', () => {
    expect(parseCreateAuditRequest({
      siteUrl: 'https://example.com',
      mode: 'sitemap',
      includeSubdomains: true,
      maxPages: 500,
      concurrency: 5,
      timeoutMs: 20_000,
      maxHtmlBytes: 2_000_000,
      maxDepth: 20,
      maxRedirects: 3,
    })).toMatchObject({
      ok: true,
      value: { mode: 'sitemap', includeSubdomains: true, maxPages: 500, concurrency: 5 },
    });
  });

  it.each([
    [{ siteUrl: 'javascript:alert(1)' }, 'HTTP or HTTPS'],
    [{ siteUrl: 'https://user:pass@example.com' }, 'credentials'],
    [{ siteUrl: 'https://example.com', mode: 'unknown' }, 'mode'],
    [{ siteUrl: 'https://example.com', auditType: 'sample' }, 'auditType'],
    [{ siteUrl: 'https://example.com', maxPages: 0 }, 'maxPages'],
    [{ siteUrl: 'https://example.com', maxPages: 501 }, 'maxPages'],
    [{ siteUrl: 'https://example.com', concurrency: 11 }, 'concurrency'],
    [{ siteUrl: 'https://example.com', includeSubdomains: 'yes' }, 'includeSubdomains'],
    [null, 'JSON object'],
  ])('rejects invalid input %#', (input, message) => {
    const result = parseCreateAuditRequest(input);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain(message);
  });
});

describe('same-origin request guard', () => {
  it('accepts matching origins', () => {
    expect(isSameOriginRequest(new Request('https://app.example.com/api/audits', {
      headers: { origin: 'https://app.example.com' },
    }))).toBe(true);
  });

  it('rejects missing and foreign origins', () => {
    expect(isSameOriginRequest(new Request('https://app.example.com/api/audits'))).toBe(false);
    expect(isSameOriginRequest(new Request('https://app.example.com/api/audits', {
      headers: { origin: 'https://attacker.example' },
    }))).toBe(false);
  });
});
