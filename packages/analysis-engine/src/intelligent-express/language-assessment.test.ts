import { describe, expect, it } from 'vitest';
import type { ParsedPage } from '@seo-inspector/crawler';
import { assessIeaLanguages } from './language-assessment.js';

function page(overrides: Partial<ParsedPage> = {}): ParsedPage {
  return {
    sourceUrl: 'https://example.com/en/about',
    baseUrl: 'https://example.com/en/about',
    title: null,
    metaDescription: null,
    canonical: null,
    metaRobots: null,
    htmlLang: 'en',
    headings: [],
    links: [],
    mainContent: {
      hasMainLandmark: true,
      headings: [],
      links: [],
      extractionComplete: true,
    },
    hreflang: [],
    jsonLd: [],
    structuredData: {
      types: [],
      primaryTypes: [],
      jsonLdTypeCount: 0,
      microdataTypeCount: 0,
      rdfaTypeCount: 0,
      invalidJsonLdCount: 0,
      itemScopeCount: 0,
      productEntityCount: 0,
      vocabularies: [],
    },
    pageTemplateSignal: {
      type: 'unknown',
      confidence: 0,
      evidence: [],
      schemaTypes: [],
      platformHints: [],
      structuralFingerprint: [],
    },
    structuredDataRelationships: [],
    openGraph: {},
    twitterMetadata: {},
    images: [],
    semanticStructure: {
      elementCounts: {},
      landmarkCounts: {},
      headingCount: 0,
      imageCount: 0,
      linkCount: 0,
      parseErrorCount: 0,
      traversalTruncated: false,
      metadataTraversalTruncated: false,
      maxDomDepth: 0,
      nestingIssues: [],
      sectionsWithoutHeading: 0,
      articlesWithoutHeading: 0,
    },
    diagnostics: {
      htmlParseErrors: [],
      duplicateTitleElements: 0,
      duplicateMetaDescriptions: 0,
      duplicateCanonicals: 0,
      duplicateH1: 0,
      duplicateIds: 0,
      duplicateIdSamples: [],
      textExtractionTruncated: false,
    },
    ...overrides,
  };
}

describe('assessIeaLanguages', () => {
  it('confirms multiple observed languages from page html lang values', () => {
    const result = assessIeaLanguages([
      { observationId: 'uk', page: page({
        sourceUrl: 'https://example.com/uk/about',
        htmlLang: 'uk-UA',
      }) },
      { observationId: 'en', page: page({
        sourceUrl: 'https://example.com/en/about',
        htmlLang: 'en',
      }) },
    ], 'https://example.com/');

    expect(result.observedLanguages).toEqual(['en', 'uk-UA']);
    expect(result.multilingualEvidence).toBe('confirmed');
  });

  it('does not treat regional variants of one language as multilingual evidence', () => {
    const result = assessIeaLanguages([
      { observationId: 'en', page: page({ htmlLang: 'en' }) },
      { observationId: 'us', page: page({ sourceUrl: 'https://example.com/en-us/', htmlLang: 'en-US' }) },
    ], 'https://example.com/');

    expect(result.observedLanguages).toEqual(['en', 'en-US']);
    expect(result.multilingualEvidence).toBe('single_language_observed');
  });

  it('marks alternate declarations as declared-only when counterpart pages are not in the snapshot', () => {
    const result = assessIeaLanguages([{
      observationId: 'en',
      page: page({
        hreflang: [
          { lang: 'en', href: '/en/about', resolvedUrl: 'https://example.com/en/about' },
          { lang: 'uk', href: '/uk/about', resolvedUrl: 'https://example.com/uk/about' },
        ],
      }),
    }], 'https://example.com/');

    expect(result.multilingualEvidence).toBe('declared_only');
    expect(result.alternates.map((item) => item.status)).toEqual([
      'target_not_observed',
      'target_not_observed',
    ]);
  });

  it('checks target language and reciprocal declarations only for observed pages', () => {
    const en = page({
      sourceUrl: 'https://example.com/en/about',
      htmlLang: 'en',
      hreflang: [
        { lang: 'en', href: '/en/about', resolvedUrl: 'https://example.com/en/about' },
        { lang: 'uk', href: '/uk/about', resolvedUrl: 'https://example.com/uk/about' },
      ],
    });
    const uk = page({
      sourceUrl: 'https://example.com/uk/about',
      htmlLang: 'uk',
      hreflang: [
        { lang: 'uk', href: '/uk/about', resolvedUrl: 'https://example.com/uk/about' },
        { lang: 'en', href: '/en/about', resolvedUrl: 'https://example.com/en/about' },
      ],
    });

    const result = assessIeaLanguages([
      { observationId: 'uk', page: uk },
      { observationId: 'en', page: en },
    ], 'https://example.com/');

    expect(result.alternates.filter((item) => item.language === 'uk').every((item) => item.status === 'reciprocal')).toBe(true);
    expect(result.alternates.filter((item) => item.language === 'en').every((item) => item.status === 'reciprocal')).toBe(true);
  });

  it('does not use alternate targets outside the root and www crawl scope', () => {
    const source = page({
      hreflang: [
        { lang: 'uk', href: 'https://shop.example.com/uk/about', resolvedUrl: 'https://shop.example.com/uk/about' },
      ],
    });
    const outOfScope = page({
      sourceUrl: 'https://shop.example.com/uk/about',
      htmlLang: 'uk',
    });

    const result = assessIeaLanguages([
      { observationId: 'source', page: source },
      { observationId: 'out-of-scope', page: outOfScope },
    ], 'https://example.com/');

    expect(result.alternates[0]?.status).toBe('out_of_scope');
    expect(result.alternates[0]?.targetObserved).toBe(false);
    expect(result.observedLanguages).toEqual(['en']);
    expect(result.outOfScopePageUrls).toEqual(['https://shop.example.com/uk/about']);
    expect(result.declaredAlternateLanguages).toEqual([]);
    expect(result.multilingualEvidence).toBe('single_language_observed');
  });

  it('reports mismatched target language and non-reciprocal observed alternates', () => {
    const source = page({
      htmlLang: 'en',
      hreflang: [
        { lang: 'uk', href: '/uk/about', resolvedUrl: 'https://example.com/uk/about' },
      ],
    });
    const target = page({
      sourceUrl: 'https://example.com/uk/about',
      htmlLang: 'ru',
      hreflang: [],
    });

    const result = assessIeaLanguages([
      { observationId: 'source', page: source },
      { observationId: 'target', page: target },
    ], 'https://example.com/');

    expect(result.alternates[0]?.status).toBe('language_mismatch');
  });

  it('canonicalizes valid tags, ignores x-default as a language, and reports invalid html lang', () => {
    const result = assessIeaLanguages([{
      observationId: 'invalid',
      page: page({
        htmlLang: 'not_a_valid_tag_!',
        hreflang: [
          { lang: 'x-default', href: '/global', resolvedUrl: 'https://example.com/global' },
        ],
      }),
    }], 'https://example.com/');

    expect(result.observedLanguages).toEqual([]);
    expect(result.declaredAlternateLanguages).toEqual([]);
    expect(result.invalidHtmlLangUrls).toEqual(['https://example.com/en/about']);
    expect(result.alternates[0]?.status).toBe('x_default');
  });

  it('reports a non-reciprocal alternate when its observed target has a compatible language', () => {
    const source = page({
      htmlLang: 'en',
      hreflang: [
        { lang: 'uk', href: '/uk/about', resolvedUrl: 'https://example.com/uk/about' },
      ],
    });
    const target = page({
      sourceUrl: 'https://example.com/uk/about',
      htmlLang: 'uk',
      hreflang: [],
    });

    const result = assessIeaLanguages([
      { observationId: 'source', page: source },
      { observationId: 'target', page: target },
    ], 'https://example.com/');

    expect(result.alternates[0]?.status).toBe('non_reciprocal');
  });

  it('does not treat one observed language and no alternates as proof of multilingual support', () => {
    const result = assessIeaLanguages([{ observationId: 'en', page: page() }], 'https://example.com/');

    expect(result.multilingualEvidence).toBe('single_language_observed');
    expect(result.declaredAlternateLanguages).toEqual([]);
    expect(result.alternates).toEqual([]);
  });

  it('returns deterministic output independent of input ordering', () => {
    const pages = [
      { observationId: 'uk', page: page({ sourceUrl: 'https://example.com/uk/', htmlLang: 'uk' }) },
      { observationId: 'en', page: page({ sourceUrl: 'https://example.com/en/', htmlLang: 'en' }) },
    ];

    expect(assessIeaLanguages(pages, 'https://example.com/')).toEqual(assessIeaLanguages([...pages].reverse(), 'https://example.com/'));
  });
});
