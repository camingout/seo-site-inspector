import { describe, expect, it } from 'vitest';
import { runSitemapChecks, type SitemapCheckContext } from './sitemap-checks.js';

describe('runSitemapChecks URL normalization', () => {
  it('matches sitemap, crawled URL, and canonical when query parameters have different order', () => {
    const context: SitemapCheckContext = {
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [{ loc: 'https://example.com/products?b=2&a=1', sourceSitemap: 'https://example.com/sitemap.xml' }],
        duplicateEntries: [],
        duplicateSitemaps: [],
        failures: [],
      },
      pages: [{
        requestedUrl: 'https://example.com/products?a=1&b=2',
        finalUrl: 'https://example.com/products?a=1&b=2',
        status: 200,
        redirectCount: 0,
        error: null,
        canonical: 'https://example.com/products?b=2&a=1',
        metaRobots: null,
      }],
      blockedUrls: [],
    };

    const results = runSitemapChecks(context);
    expect(results.find((result) => result.check === 'sitemap_url_fetchability')).toBeUndefined();
    expect(results.find((result) => result.check === 'sitemap_url_http_status')?.status).toBe('passed');
    expect(results.find((result) => result.check === 'sitemap_url_canonical_mismatch')?.status).toBe('passed');
  });
});
