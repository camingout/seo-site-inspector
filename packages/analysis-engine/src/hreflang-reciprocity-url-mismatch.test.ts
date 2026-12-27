import { describe, expect, it } from 'vitest';
import type { CrawledPageResult } from '@seo-inspector/crawler';
import { analyzeSeoRelationshipDependencies } from './relationship-analyzer.js';

function crawledPage(overrides: Partial<CrawledPageResult> = {}): CrawledPageResult {
  return {
    requestedUrl: 'https://example.com/page/',
    finalUrl: 'https://example.com/page',
    depth: 0,
    status: 200,
    contentType: 'text/html',
    redirectChain: [
      { from: 'https://example.com/page/', to: 'https://example.com/page', status: 308 },
    ],
    parsed: {
      sourceUrl: 'https://example.com/page',
      canonical: null,
      hreflang: [],
      semanticStructure: { metadataTraversalTruncated: false },
    } as unknown as CrawledPageResult['parsed'],
    error: null,
    skipReason: null,
    ...overrides,
  } as CrawledPageResult;
}

describe('hreflang reciprocal URL mismatch', () => {
  it(
    'explains when the reciprocal hreflang declares the source language with a different URL',
    () => {
      const sourceUrl = 'https://example.com/uk/page';
      const targetUrl = 'https://example.com/ru/page';
      const incorrectUrl = 'https://example.com/ua/page';
      const source = crawledPage({
        requestedUrl: sourceUrl,
        finalUrl: sourceUrl,
        redirectChain: [],
        parsed: {
          sourceUrl,
          canonical: null,
          htmlLang: 'uk',
          hreflang: [{ lang: 'ru-ua', href: targetUrl, resolvedUrl: targetUrl }],
          semanticStructure: { metadataTraversalTruncated: false },
        } as unknown as CrawledPageResult['parsed'],
      });
      const target = crawledPage({
        requestedUrl: targetUrl,
        finalUrl: targetUrl,
        redirectChain: [],
        parsed: {
          sourceUrl: targetUrl,
          canonical: null,
          htmlLang: 'ru',
          hreflang: [
            { lang: 'ru-ua', href: targetUrl, resolvedUrl: targetUrl },
            { lang: 'uk-ua', href: incorrectUrl, resolvedUrl: incorrectUrl },
          ],
          semanticStructure: { metadataTraversalTruncated: false },
        } as unknown as CrawledPageResult['parsed'],
      });

      const result = analyzeSeoRelationshipDependencies({
        startUrl: 'https://example.com/',
        pages: [source, target],
        sitemapEntries: [],
      });
      const finding = result.find(
        (item) => item.check === 'seo_relationship_hreflang_reciprocity',
      );

      expect(finding).toMatchObject({
        message: expect.stringContaining(incorrectUrl),
        recommendation: expect.stringContaining(sourceUrl),
        evidence: {
          issueType: 'hreflang_reciprocity_url_mismatch',
          sourceUrl,
          targetUrl,
          expectedSourceUrl: sourceUrl,
          expectedSourceLanguage: 'uk',
          actualReverseDeclarations: [
            expect.objectContaining({
              lang: 'uk-ua',
              href: incorrectUrl,
              resolvedUrl: incorrectUrl,
            }),
          ],
        },
      });
    },
  );
});
