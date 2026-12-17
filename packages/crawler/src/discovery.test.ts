import { describe, expect, it } from 'vitest';
import { discoverUrls } from './discovery.js';

describe('discoverUrls', () => {
  it('deduplicates URLs and preserves all discovery sources', () => {
    const result = discoverUrls({
      startUrl: 'https://example.com/',
      sitemapXml: '<urlset><url><loc>https://example.com/page</loc></url></urlset>',
      internalLinks: ['https://example.com/page#top', 'https://example.com/other'],
    });

    expect(result).toEqual([
      { normalizedUrl: 'https://example.com/', sources: ['start_url'] },
      { normalizedUrl: 'https://example.com/page', sources: ['sitemap', 'internal_link'] },
      { normalizedUrl: 'https://example.com/other', sources: ['internal_link'] },
    ]);
  });

  it('does not treat sitemap index files as page URLs', () => {
    const result = discoverUrls({
      startUrl: 'https://example.com/',
      sitemapXml: '<sitemapindex><sitemap><loc>https://example.com/sitemap-pages.xml</loc></sitemap></sitemapindex>',
    });
    expect(result).toHaveLength(1);
  });

  it('ignores invalid discovered URL candidates', () => {
    expect(discoverUrls({ startUrl: 'javascript:alert(1)', internalLinks: ['mailto:test@example.com'] })).toEqual([]);
  });
});
