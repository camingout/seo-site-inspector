import { describe, expect, it } from 'vitest';
import { parseHtmlPage } from '@seo-inspector/crawler';
import { toCheckContext } from './crawler-adapter.js';

describe('toCheckContext', () => {
  it('maps parsed HTML facts into the page-check contract', () => {
    const parsed = parseHtmlPage(
      '<html lang="uk"><head><title>Example title</title><meta name="description" content="Description"><link rel="canonical" href="https://example.com/page/"></head><body><h1>Main heading</h1><img src="/image.png" alt="Photo"></body></html>',
      'https://example.com/page/',
    );

    expect(toCheckContext(parsed)).toEqual({
      url: 'https://example.com/page/',
      page: {
        title: 'Example title',
        metaDescription: 'Description',
        canonical: 'https://example.com/page/',
        metaRobots: null,
        htmlLang: 'uk',
        headings: [{ level: 1, text: 'Main heading' }],
        hreflang: [],
        images: [{ alt: 'Photo', hasAlt: true }],
        semanticStructure: {
          elementCounts: parsed.semanticStructure.elementCounts,
          landmarkCounts: parsed.semanticStructure.landmarkCounts,
          nestingIssues: parsed.semanticStructure.nestingIssues,
          sectionsWithoutHeading: parsed.semanticStructure.sectionsWithoutHeading,
          articlesWithoutHeading: parsed.semanticStructure.articlesWithoutHeading,
        },
        diagnostics: {
          duplicateTitleElements: 0,
          duplicateMetaDescriptions: 0,
          duplicateCanonicals: 0,
          duplicateH1: 0,
          duplicateIds: 0,
          duplicateIdSamples: [],
          htmlParseErrorCount: parsed.semanticStructure.parseErrorCount,
          traversalTruncated: false,
          metadataTraversalTruncated: false,
          textExtractionTruncated: false,
        },
      },
    });
  });

  it('passes parser truncation and malformed HTML diagnostics into page checks', () => {
    const html = '<body>' + '<h2>Sibling</h2>'.repeat(1_500) + '</body>';
    const parsed = parseHtmlPage(html, 'https://example.com/large/', { maxNodes: 1_000 });
    const context = toCheckContext(parsed);

    expect(context.page.diagnostics.traversalTruncated).toBe(true);
    expect(context.page.diagnostics.metadataTraversalTruncated).toBe(false);
    expect(context.page.diagnostics.htmlParseErrorCount).toBe(parsed.semanticStructure.parseErrorCount);
    expect(context.page.diagnostics.textExtractionTruncated).toBe(false);
  });

  it('preserves missing metadata and image alt state', () => {
    const parsed = parseHtmlPage(
      '<html><head></head><body><img src="/image.png"></body></html>',
      'https://example.com/missing/',
    );
    const context = toCheckContext(parsed);

    expect(context.page.title).toBeNull();
    expect(context.page.metaDescription).toBeNull();
    expect(context.page.canonical).toBeNull();
    expect(context.page.images).toEqual([{ alt: null, hasAlt: false }]);
  });
});
