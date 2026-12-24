import { describe, expect, it } from 'vitest';
import type { CrawledPageResult } from '@seo-inspector/crawler';
import { analyzeUrlRelationships } from './relationship-analyzer.js';

function crawledPage(overrides: Partial<CrawledPageResult> = {}): CrawledPageResult {
  return {
    requestedUrl: 'https://example.com/page/',
    finalUrl: 'https://example.com/page',
    depth: 0,
    status: 200,
    contentType: 'text/html',
    redirectChain: [{ from: 'https://example.com/page/', to: 'https://example.com/page', status: 308 }],
    parsed: {
      sourceUrl: 'https://example.com/page',
      canonical: null,
      hreflang: [],
    } as unknown as CrawledPageResult['parsed'],
    error: null,
    skipReason: null,
    ...overrides,
  } as CrawledPageResult;
}

describe('analyzeUrlRelationships', () => {
  it('groups canonical, hreflang and sitemap references to the same observed redirect', () => {
    const result = analyzeUrlRelationships({
      startUrl: 'https://example.com/',
      pages: [
        crawledPage({
          requestedUrl: 'https://example.com/page/',
          finalUrl: 'https://example.com/page',
          parsed: {
            sourceUrl: 'https://example.com/page',
            canonical: 'https://example.com/page/',
            hreflang: [
              { lang: 'uk', href: 'https://example.com/page/', resolvedUrl: 'https://example.com/page/' },
            ],
          } as unknown as CrawledPageResult['parsed'],
        }),
      ],
      sitemapEntries: [{ loc: 'https://example.com/page/', sourceSitemap: 'https://example.com/sitemap.xml' }],
    });

    expect(result).toHaveLength(1);
    expect(result[0]?.check).toBe('seo_relationship_redirected_url');
    expect(result[0]?.evidence).toMatchObject({
      redirectedUrl: 'https://example.com/page/',
      finalUrl: 'https://example.com/page',
      signalTypes: ['canonical', 'hreflang', 'sitemap'],
      referenceCount: 3,
      confidence: 'confirmed',
    });
  });

  it('does not infer trailing-slash equivalence without an observed redirect', () => {
    const result = analyzeUrlRelationships({
      startUrl: 'https://example.com/',
      pages: [
        crawledPage({
          redirectChain: [],
          requestedUrl: 'https://example.com/page',
          finalUrl: 'https://example.com/page',
          parsed: {
            sourceUrl: 'https://example.com/page',
            canonical: 'https://example.com/page/',
            hreflang: [],
          } as unknown as CrawledPageResult['parsed'],
        }),
      ],
      sitemapEntries: [{ loc: 'https://example.com/page/', sourceSitemap: 'https://example.com/sitemap.xml' }],
    });

    expect(result).toEqual([]);
  });

  it('preserves query strings when matching redirect aliases', () => {
    const result = analyzeUrlRelationships({
      startUrl: 'https://example.com/',
      pages: [
        crawledPage({
          requestedUrl: 'https://example.com/page/?id=1',
          finalUrl: 'https://example.com/page?id=1',
          redirectChain: [{
            from: 'https://example.com/page/?id=1',
            to: 'https://example.com/page?id=1',
            status: 308,
          }],
          parsed: {
            sourceUrl: 'https://example.com/page?id=1',
            canonical: 'https://example.com/page/?id=1',
            hreflang: [],
          } as unknown as CrawledPageResult['parsed'],
        }),
      ],
      sitemapEntries: [],
    });

    expect(result).toHaveLength(1);
  });


  it('shows the exact intermediate alias referenced in a multi-hop redirect chain', () => {
    const result = analyzeUrlRelationships({
      startUrl: 'https://example.com/',
      pages: [
        crawledPage({
          requestedUrl: 'https://example.com/start/',
          finalUrl: 'https://example.com/final',
          redirectChain: [
            { from: 'https://example.com/start/', to: 'https://example.com/middle', status: 301 },
            { from: 'https://example.com/middle', to: 'https://example.com/final', status: 308 },
          ],
          parsed: {
            sourceUrl: 'https://example.com/final',
            canonical: 'https://example.com/middle',
            hreflang: [],
          } as unknown as CrawledPageResult['parsed'],
        }),
      ],
      sitemapEntries: [],
    });

    expect(result).toHaveLength(1);
    expect(result[0]?.evidence).toMatchObject({
      redirectedUrl: 'https://example.com/middle',
      requestedUrl: 'https://example.com/start/',
      finalUrl: 'https://example.com/final',
    });
  });

  it('ignores malformed declarations and does not emit duplicate references', () => {
    const result = analyzeUrlRelationships({
      startUrl: 'https://example.com/',
      pages: [
        crawledPage({
          parsed: {
            sourceUrl: 'https://example.com/page',
            canonical: 'https://example.com/page/',
            hreflang: [
              { lang: 'uk', href: 'https://example.com/page/', resolvedUrl: 'https://example.com/page/' },
              { lang: 'uk', href: 'https://example.com/page/', resolvedUrl: 'https://example.com/page/' },
            ],
          } as unknown as CrawledPageResult['parsed'],
        }),
      ],
      sitemapEntries: [],
    });

    expect(result).toHaveLength(1);
    expect(result[0]?.evidence.referenceCount).toBe(2);
  });
});
