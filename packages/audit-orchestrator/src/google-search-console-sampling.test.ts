import { describe, expect, it } from 'vitest';
import { GOOGLE_INSPECTION_MAX_URLS_PER_AUDIT, isUrlWithinGoogleSearchConsoleProperty, isValidGoogleSearchConsoleProperty, selectGoogleInspectionSample } from './google-search-console-sampling.js';

describe('selectGoogleInspectionSample', () => {
  it('puts homepage and explicitly prioritized URLs first, then alternates sitemap and crawl discoveries', () => {
    const sample = selectGoogleInspectionSample({
      siteUrl: 'https://example.com/',
      homepageUrl: 'https://example.com/',
      priorityUrls: ['https://example.com/contact'],
      sitemapUrls: ['https://example.com/sitemap-a', 'https://example.com/sitemap-b'],
      crawledUrls: ['https://example.com/about', 'https://example.com/services'],
    });
    expect(sample.urls).toEqual([
      'https://example.com/',
      'https://example.com/contact',
      'https://example.com/sitemap-a',
      'https://example.com/about',
      'https://example.com/sitemap-b',
      'https://example.com/services',
    ]);
    expect(sample.selectionStrategy).toBe('homepage_then_priority_then_round_robin_sitemap_and_crawled');
  });

  it('normalizes fragments and removes duplicates without collapsing distinct paths or query strings', () => {
    const sample = selectGoogleInspectionSample({
      siteUrl: 'https://example.com/',
      homepageUrl: 'https://example.com/#top',
      priorityUrls: ['https://example.com/?ref=nav', 'https://example.com/'],
      sitemapUrls: ['https://example.com/page#section', 'https://example.com/page', 'https://example.com/page?lang=uk'],
      crawledUrls: [],
    });
    expect(sample.urls).toEqual([
      'https://example.com/',
      'https://example.com/?ref=nav',
      'https://example.com/page',
      'https://example.com/page?lang=uk',
    ]);
    expect(sample.skipped.duplicate).toBe(2);
  });

  it('excludes URLs outside the selected URL-prefix or domain property', () => {
    const prefix = selectGoogleInspectionSample({
      siteUrl: 'https://example.com/blog/',
      homepageUrl: 'https://example.com/blog/',
      sitemapUrls: ['https://example.com/blog/post', 'https://example.com/other', 'https://evil-example.com/blog/'],
      crawledUrls: [],
    });
    expect(prefix.urls).toEqual(['https://example.com/blog/', 'https://example.com/blog/post']);
    expect(prefix.skipped.outside_property).toBe(2);

    const domain = selectGoogleInspectionSample({
      siteUrl: 'sc-domain:example.com',
      homepageUrl: 'https://example.com/',
      sitemapUrls: ['https://shop.example.com/product', 'https://example.org/'],
      crawledUrls: [],
    });
    expect(domain.urls).toEqual(['https://example.com/', 'https://shop.example.com/product']);
    expect(domain.skipped.outside_property).toBe(1);
  });

  it('rejects malformed candidates and enforces the 50 URL per-audit ceiling', () => {
    const sitemapUrls = Array.from({ length: 55 }, (_, index) => 'https://example.com/page-' + index);
    const sample = selectGoogleInspectionSample({
      siteUrl: 'https://example.com/',
      homepageUrl: 'not-a-url',
      sitemapUrls,
      crawledUrls: [],
    });
    expect(sample.urls).toHaveLength(GOOGLE_INSPECTION_MAX_URLS_PER_AUDIT);
    expect(sample.skipped.invalid_url).toBe(1);
    expect(sample.skipped.limit_reached).toBe(5);
    expect(() => selectGoogleInspectionSample({
      siteUrl: 'https://example.com/', homepageUrl: 'https://example.com/', sitemapUrls: [], crawledUrls: [], maxUrls: 51,
    })).toThrow(RangeError);
  });

  it('validates URL-prefix and domain properties before any inspection work', () => {
    expect(isValidGoogleSearchConsoleProperty('https://example.com/')).toBe(true);
    expect(isValidGoogleSearchConsoleProperty('sc-domain:example.com')).toBe(true);
    for (const value of ['', 'https://example.com', 'https://user:pass@example.com/', 'https://example.com/?q=1', 'sc-domain:example..com', 'ftp://example.com/']) {
      expect(isValidGoogleSearchConsoleProperty(value)).toBe(false);
    }
  });

  it('normalizes a fully qualified sc-domain property without confusing dots for escapes', () => {
    expect(isUrlWithinGoogleSearchConsoleProperty('https://shop.example.com/path', 'sc-domain:.example.com.')).toBe(true);
    expect(isUrlWithinGoogleSearchConsoleProperty('https://example.org/path', 'sc-domain:.example.com.')).toBe(false);
  });

  it('does not admit credentials or non-HTTP URLs', () => {
    expect(isUrlWithinGoogleSearchConsoleProperty('https://user:pass@example.com/path', 'https://example.com/')).toBe(false);
    expect(isUrlWithinGoogleSearchConsoleProperty('javascript:alert(1)', 'sc-domain:example.com')).toBe(false);
  });

  it('rejects malformed Search Console domain properties', () => {
    for (const siteUrl of ['sc-domain:example..com', 'sc-domain:-example.com', 'sc-domain:example-.com', 'sc-domain:example.com/path']) {
      expect(() => selectGoogleInspectionSample({
        siteUrl,
        homepageUrl: 'https://example.com/',
        sitemapUrls: [],
        crawledUrls: [],
      })).toThrow(TypeError);
      expect(isUrlWithinGoogleSearchConsoleProperty('https://example.com/', siteUrl)).toBe(false);
    }
  });
});
