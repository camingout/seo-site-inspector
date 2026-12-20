import { describe, expect, it } from 'vitest';
import { discoverUrls, discoverUrlsWithDiagnostics } from './discovery.js';

describe('discoverUrls', () => {
  it('deduplicates URLs and preserves all discovery sources', () => {
    const result = discoverUrls({
      startUrl: 'https://example.com/',
      sitemapXml: '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
      internalLinks: ['https://example.com/page#top', 'https://example.com/other'],
    });

    expect(result).toEqual([
      { normalizedUrl: 'https://example.com/', sources: ['start_url'] },
      { normalizedUrl: 'https://example.com/page', sources: ['sitemap', 'internal_link'] },
      { normalizedUrl: 'https://example.com/other', sources: ['internal_link'] },
    ]);
  });

  it('recursively processes supplied sitemap index documents', () => {
    const result = discoverUrls({
      startUrl: 'https://example.com/',
      sitemapXml: '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/child.xml</loc></sitemap></sitemapindex>',
      sitemapDocuments: {
        'https://example.com/child.xml': '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc><lastmod>2026-12-01</lastmod></url></urlset>',
      },
    });

    expect(result).toContainEqual({
      normalizedUrl: 'https://example.com/page',
      sources: ['sitemap'],
      sitemapLastmod: '2026-12-01',
    });
  });

  it('uses the default sitemap document limit when the configured value is NaN', () => {
    const entries = Array.from({ length: 101 }, (_, index) =>
      `<sitemap><loc>https://example.com/${index}.xml</loc></sitemap>`,
    ).join('');
    const documents = Object.fromEntries(
      Array.from({ length: 101 }, (_, index) => [
        `https://example.com/${index}.xml`,
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page-${index}</loc></url></urlset>`,
      ]),
    );

    const result = discoverUrls({
      startUrl: 'https://example.com/',
      sitemapXml: `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</sitemapindex>`,
      sitemapDocuments: documents,
      maxSitemapDocuments: Number.NaN,
    });

    expect(result).toHaveLength(100);
    expect(result).toContainEqual({
      normalizedUrl: 'https://example.com/page-98',
      sources: ['sitemap'],
    });
    expect(result).not.toContainEqual({
      normalizedUrl: 'https://example.com/page-99',
      sources: ['sitemap'],
    });
  });

  it('floors fractional sitemap document limits', () => {
    const result = discoverUrls({
      startUrl: 'https://example.com/',
      sitemapXml: '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/first.xml</loc></sitemap><sitemap><loc>https://example.com/second.xml</loc></sitemap></sitemapindex>',
      sitemapDocuments: {
        'https://example.com/first.xml': '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/first-page</loc></url></urlset>',
        'https://example.com/second.xml': '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/second-page</loc></url></urlset>',
      },
      maxSitemapDocuments: 1.5,
    });

    // The root sitemap index consumes the single allowed document.
    expect(result).not.toContainEqual({
      normalizedUrl: 'https://example.com/first-page',
      sources: ['sitemap'],
    });
    expect(result).not.toContainEqual({
      normalizedUrl: 'https://example.com/second-page',
      sources: ['sitemap'],
    });
  });

  it('does not follow sitemap index entries outside the crawl scope', () => {
    const result = discoverUrls({
      startUrl: 'https://example.com/',
      sitemapXml: '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://attacker.test/child.xml</loc></sitemap></sitemapindex>',
      sitemapDocuments: {
        'https://attacker.test/child.xml': '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://attacker.test/steal</loc></url></urlset>',
      },
    });

    expect(result).toHaveLength(1);
  });

  it('does not treat unavailable sitemap index documents as page URLs', () => {
    const result = discoverUrls({
      startUrl: 'https://example.com/',
      sitemapXml: '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/sitemap-pages.xml</loc></sitemap></sitemapindex>',
    });
    expect(result).toHaveLength(1);
  });

  it('ignores invalid discovered URL candidates', () => {
    expect(discoverUrls({ startUrl: 'javascript:alert(1)', internalLinks: ['mailto:test@example.com'] })).toEqual([]);
  });

  it('reports when the unique URL limit truncates sitemap and link discovery', () => {
    const result = discoverUrlsWithDiagnostics({
      startUrl: 'https://example.com/',
      sitemapXml: '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/one</loc></url><url><loc>https://example.com/two</loc></url></urlset>',
      internalLinks: ['https://example.com/three'],
      maxUrls: 2,
    });

    expect(result.urls.map((item) => item.normalizedUrl)).toEqual([
      'https://example.com/',
      'https://example.com/one',
    ]);
    expect(result.truncated).toBe(true);
    expect(result.processedSitemapDocuments).toBe(1);
  });

  it('reports when the sitemap document limit leaves child documents unprocessed', () => {
    const result = discoverUrlsWithDiagnostics({
      startUrl: 'https://example.com/',
      sitemapXml: '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/child.xml</loc></sitemap></sitemapindex>',
      sitemapDocuments: {
        'https://example.com/child.xml': '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
      },
      maxSitemapDocuments: 1,
    });

    expect(result.truncated).toBe(true);
    expect(result.processedSitemapDocuments).toBe(1);
    expect(result.urls).toHaveLength(1);
  });

  it('bounds the copied sitemap document lookup map', () => {
    const result = discoverUrlsWithDiagnostics({
      startUrl: 'https://example.com/',
      sitemapXml: '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/first.xml</loc></sitemap><sitemap><loc>https://example.com/second.xml</loc></sitemap></sitemapindex>',
      sitemapDocuments: {
        'https://example.com/first.xml': '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/first-page</loc></url></urlset>',
        'https://example.com/second.xml': '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/second-page</loc></url></urlset>',
      },
      maxSitemapDocuments: 1,
    });

    expect(result.truncated).toBe(true);
  });

});
