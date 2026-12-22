import { describe, expect, it } from 'vitest';
import { buildSitemapProfile } from './sitemap-profile.js';
import type { SitemapTreeResult } from '@seo-inspector/crawler';

function sitemap(overrides: Partial<SitemapTreeResult> = {}): SitemapTreeResult {
  return {
    documents: [{ url: 'https://example.com/sitemap.xml', finalUrl: 'https://example.com/sitemap.xml', status: 200, type: 'urlset', entryCount: 4, redirectChain: [] }],
    failures: [], warnings: [{ url: 'https://example.com/uk/c', sourceSitemap: 'https://example.com/sitemap.xml', reason: 'Invalid lastmod value', code: 'invalid_lastmod' }],
    entries: [
      { loc: 'https://example.com/uk/a', lastmod: '2026-12-01', sourceSitemap: 'https://example.com/sitemap.xml' },
      { loc: 'https://example.com/uk/b', sourceSitemap: 'https://example.com/sitemap.xml' },
      { loc: 'https://example.com/uk/c', sourceSitemap: 'https://example.com/sitemap.xml' },
      { loc: 'https://example.com/products/item', sourceSitemap: 'https://example.com/sitemap.xml' },
    ],
    duplicateEntries: [], duplicateSitemaps: [], references: [], duplicateReferences: [],
    duplicateDocumentAliases: [], truncated: false,
    ...overrides,
  };
}

describe('buildSitemapProfile', () => {
  it('summarizes lastmod, path depth and repeated locale-like prefixes as hints', () => {
    expect(buildSitemapProfile(sitemap())).toEqual({
      inventory: 'complete', sampledUrlCount: 4, documentCount: 1, fetchFailureCount: 0, truncated: false,
      lastmod: { validCount: 1, invalidCount: 1, missingCount: 2, validCoveragePercent: 25, oldestAt: '2026-12-01T00:00:00.000Z', newestAt: '2026-12-01T00:00:00.000Z' },
      pathDepthDistribution: [{ depth: 2, urlCount: 4 }],
      localePrefixHints: [{ prefix: 'uk', urlCount: 3 }],
    });
  });

  it('excludes parser-identified invalid page lastmod values from valid coverage and date range', () => {
    const profile = buildSitemapProfile(sitemap({
      entries: [
        { loc: 'https://example.com/uk/a', lastmod: '2026-12-01', sourceSitemap: 'https://example.com/sitemap.xml' },
        { loc: 'https://example.com/uk/b', lastmod: 'not-a-date', sourceSitemap: 'https://example.com/sitemap.xml' },
        { loc: 'https://example.com/uk/c', sourceSitemap: 'https://example.com/sitemap.xml' },
      ],
      warnings: [{
        url: 'https://example.com/uk/b',
        sourceSitemap: 'https://example.com/sitemap.xml',
        reason: 'Invalid lastmod value',
        code: 'invalid_lastmod',
      }],
    }));

    expect(profile.lastmod).toEqual({
      validCount: 1,
      invalidCount: 1,
      missingCount: 1,
      validCoveragePercent: 33.3,
      oldestAt: '2026-12-01T00:00:00.000Z',
      newestAt: '2026-12-01T00:00:00.000Z',
    });
  });

  it('does not count invalid lastmod values from sitemap indexes as page lastmod warnings', () => {
    const profile = buildSitemapProfile(sitemap({
      documents: [
        { url: 'https://example.com/sitemap-index.xml', finalUrl: 'https://example.com/sitemap-index.xml', status: 200, type: 'sitemapindex', entryCount: 2, redirectChain: [] },
        { url: 'https://example.com/pages.xml', finalUrl: 'https://example.com/pages.xml', status: 200, type: 'urlset', entryCount: 2, redirectChain: [] },
      ],
      warnings: [
        { url: 'https://example.com/pages.xml', sourceSitemap: 'https://example.com/sitemap-index.xml', reason: 'Invalid child sitemap lastmod', code: 'invalid_lastmod' },
        { url: 'https://example.com/uk/c', sourceSitemap: 'https://example.com/pages.xml', reason: 'Invalid page lastmod', code: 'invalid_lastmod' },
      ],
    }));

    expect(profile.lastmod).toEqual({
      validCount: 1,
      invalidCount: 1,
      missingCount: 2,
      validCoveragePercent: 25,
      oldestAt: '2026-12-01T00:00:00.000Z',
      newestAt: '2026-12-01T00:00:00.000Z',
    });
  });

  it('marks bounded or failed inventories partial and does not infer a locale from a singleton', () => {
    const profile = buildSitemapProfile(sitemap({
      truncated: true,
      failures: [{ url: 'https://example.com/child.xml', reason: 'HTTP status 503', code: 'http_error' }],
      entries: [{ loc: 'https://example.com/en/about', sourceSitemap: 'https://example.com/sitemap.xml' }],
      warnings: [],
    }));
    expect(profile).toMatchObject({ inventory: 'partial', sampledUrlCount: 1, fetchFailureCount: 1, truncated: true });
    expect(profile.localePrefixHints).toEqual([]);
  });

  it('handles an empty sitemap sample without dividing by zero', () => {
    const profile = buildSitemapProfile(sitemap({ entries: [], warnings: [] }));
    expect(profile.lastmod.validCoveragePercent).toBe(0);
    expect(profile.lastmod.oldestAt).toBeNull();
    expect(profile.lastmod.newestAt).toBeNull();
    expect(profile.pathDepthDistribution).toEqual([]);
    expect(profile.localePrefixHints).toEqual([]);
  });

  it('keeps the in-scope inventory complete when sitemap references are outside the crawl scope', () => {
    const profile = buildSitemapProfile(sitemap({
      failures: [{
        url: 'https://blog.example.com/out-of-scope',
        reason: 'Sitemap URL is outside the configured crawl scope',
        code: 'outside_scope',
      }],
    }));

    expect(profile.inventory).toBe('complete');
    expect(profile.fetchFailureCount).toBe(0);
    expect(profile.sampledUrlCount).toBe(4);
  });

  it('preserves when sitemap inventory fetching completed', () => {
    const profile = buildSitemapProfile(sitemap({
      fetchedAt: '2026-12-21T11:58:30.000Z',
    }));
    expect(profile.fetchedAt).toBe('2026-12-21T11:58:30.000Z');
  });

});
