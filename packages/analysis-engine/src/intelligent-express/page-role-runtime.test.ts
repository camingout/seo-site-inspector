import { describe, expect, it } from 'vitest';
import type { IeaExtractedFact } from './fact-extractor.js';
import { extractIeaFacts } from './fact-extractor.js';
import type { ParsedPage } from '@seo-inspector/crawler';
import type { IeaExtractedPageSnapshot } from './snapshot-extractor.js';
import { assessIeaPageRoleSnapshot } from './page-role-runtime.js';
import { IEA_PAGE_ROLE_SCORING_POLICY_VERSION } from './page-role-scoring-policy.js';
import { parseHtmlPage } from '@seo-inspector/crawler';
import { extractIeaPageSnapshot } from './snapshot-extractor.js';
import { uberemServicePageSource } from './real-page-replay-fixtures.js';
import { uberemArtMallParsedPage, uberemHomepageParsedPage, shchilnoProductParsedPage } from './real-parsed-page-snapshots.js';
import {
  poplavaCategoryCapturedParsedPage,
  shchilnoProductCapturedParsedPage,
  uberemBlogArticleCapturedParsedPage,
} from './captured-real-page-snapshots.js';
import { sapfiraCategoryCapturedParsedPage } from './sapfira-category-captured-snapshot.js';

const pageUrl = 'https://example.test/how-to-choose-a-helmet';

function makeFact(input: {
  factKey: string;
  family: IeaExtractedFact['family'];
  signalId: string;
  predicate: string;
  value: string;
  provenance: IeaExtractedFact['provenance'];
  pageUrl?: string;
}): IeaExtractedFact {
  const { pageUrl: sourceUrlOverride, ...factInput } = input;
  const sourceUrl = sourceUrlOverride ?? pageUrl;
  return {
    ...factInput,
    contradictionKey: null,
    polarity: 'supports',
    sourceObservationId: 'snapshot-article-1',
    sourceUrl,
    explanation: input.signalId,
    subject: sourceUrl,
    scope: 'page',
  };
}

function articleSnapshot(): IeaExtractedPageSnapshot {
  return {
    pageUrl,
    facts: [
      makeFact({
        factKey: 'page:schema_type:article',
        family: 'structured_semantic_data',
        signalId: 'explicit_primary_entity_type',
        predicate: 'schema_type',
        value: 'article',
        provenance: ['json_ld'],
      }),
      makeFact({
        factKey: 'page:article_author:Jane Doe',
        family: 'role_specific_content_facts',
        signalId: 'jsonld_article_author',
        predicate: 'article_author',
        value: 'Jane Doe',
        provenance: ['json_ld'],
      }),
      makeFact({
        factKey: 'page:main_heading_h1:How to choose a helmet',
        family: 'main_content_semantics',
        signalId: 'main_heading_h1',
        predicate: 'main_heading_h1',
        value: 'How to choose a helmet',
        provenance: ['main_content'],
      }),
    ],
    mainContentText: 'How to choose a helmet. This guide explains how to compare helmet fit and safety features before choosing. Consider the shell material, fit, and ventilation when comparing different helmets.',
    mainContentTextTruncated: false,
    mainContentSpans: [
      { id: 'h1', kind: 'h1', text: 'How to choose a helmet' },
      { id: 'p1', kind: 'paragraph', text: 'This guide explains how to compare helmet fit and safety features before choosing.' },
      { id: 'p2', kind: 'paragraph', text: 'Consider the shell material, fit, and ventilation when comparing different helmets.' },
    ],
    completeness: {
      document: 'complete',
      structuredData: 'complete',
      mainContent: 'complete',
    },
  };
}

function serviceSnapshot(): IeaExtractedPageSnapshot {
  return {
    pageUrl: 'https://example.test/carpet-cleaning',
    facts: [
      makeFact({
        factKey: 'page:schema_type:service',
        family: 'structured_semantic_data',
        signalId: 'explicit_primary_entity_type',
        predicate: 'schema_type',
        value: 'service',
        provenance: ['json_ld'],
        pageUrl: 'https://example.test/carpet-cleaning',
      }),
      makeFact({
        factKey: 'page:service_proposition:Residential carpet cleaning',
        family: 'role_specific_content_facts',
        signalId: 'jsonld_service_proposition',
        predicate: 'service_proposition',
        value: 'Residential carpet cleaning',
        provenance: ['json_ld'],
        pageUrl: 'https://example.test/carpet-cleaning',
      }),
    ],
    mainContentText: 'Carpet cleaning service. Our carpet cleaning removes dirt and stains. A technician inspects the fibres and prepares the cleaning process. The technician selects a suitable treatment for the carpet.',
    mainContentTextTruncated: false,
    mainContentSpans: [
      { id: 'h1', kind: 'h1', text: 'Carpet cleaning service' },
      { id: 'p1', kind: 'paragraph', text: 'Our carpet cleaning removes dirt and stains.' },
      { id: 'p2', kind: 'paragraph', text: 'A technician inspects the fibres and prepares the cleaning process.' },
      { id: 'p3', kind: 'paragraph', text: 'The technician selects a suitable treatment for the carpet.' },
    ],
    completeness: {
      document: 'complete',
      structuredData: 'complete',
      mainContent: 'complete',
    },
  };
}

describe('IEA shadow page-role runtime', () => {
  it('runs evidence assembly, scoring policy, and shared assessment in one deterministic path', () => {
    const snapshot = articleSnapshot();
    const result = assessIeaPageRoleSnapshot({
      observationId: 'snapshot-article-1',
      htmlLang: 'en',
      snapshot,
    });

    expect(result.mode).toBe('shadow');
    expect(result.policyVersion).toBe(IEA_PAGE_ROLE_SCORING_POLICY_VERSION);
    expect(result.evidenceBundle.pageUrl).toBe(pageUrl);
    expect(result.scoredCandidates.map((candidate) => candidate.role))
      .toEqual(result.evidenceBundle.candidates.map((candidate) => candidate.role));
    expect(result.assessment.pageUrl).toBe(pageUrl);
    expect(result.assessment.scoringPolicyVersion).toBe(IEA_PAGE_ROLE_SCORING_POLICY_VERSION);
    expect(result.assessment.selectedRole).toBe('article');
    expect(result.assessment.hardGatesPassed).toBe(true);
    expect(result.assessment.normalizedScore).toBeGreaterThanOrEqual(65);
  });

  it('classifies the source-backed Uberem service-page replay through the real HTML parser and extractor', () => {
    const parsed = parseHtmlPage(uberemServicePageSource.html, uberemServicePageSource.url);
    const snapshot = extractIeaPageSnapshot({
      observationId: `uberem-service-${uberemServicePageSource.observedAt}`,
      page: parsed,
    });
    const result = assessIeaPageRoleSnapshot({
      observationId: `uberem-service-${uberemServicePageSource.observedAt}`,
      htmlLang: parsed.htmlLang,
      snapshot,
    });

    expect(parsed.structuredData.primaryTypes).toContain('service');
    expect(snapshot.facts.some((fact) =>
      fact.family === 'structured_semantic_data' && fact.value === 'service',
    )).toBe(true);
    expect(snapshot.facts.some((fact) =>
      fact.family === 'main_content_semantics' && fact.predicate === 'main_heading_h1',
    )).toBe(true);
    expect(result.assessment.selectedRole).toBe('service_detail');
    expect(result.assessment.hardGatesPassed).toBe(true);
    expect(result.assessment.normalizedScore).toBeGreaterThanOrEqual(65);
    expect(result.assessment.candidates[0]?.independentEvidenceGroups).toEqual([
      'structured_markup',
      'visible_main_content',
    ]);
  });

  it('classifies a stored real Uberem ArtMall ParsedPage as service_detail', () => {
    const snapshot = extractIeaPageSnapshot({
      observationId: 'stored-uberem-artmall-2026-12-25',
      page: uberemArtMallParsedPage,
    });
    const result = assessIeaPageRoleSnapshot({
      observationId: 'stored-uberem-artmall-2026-12-25',
      htmlLang: uberemArtMallParsedPage.htmlLang,
      snapshot,
    });

    expect(snapshot.completeness).toEqual({
      document: 'complete',
      structuredData: 'complete',
      mainContent: 'complete',
    });
    expect(snapshot.facts.some((fact) =>
      fact.family === 'structured_semantic_data' && fact.value === 'service',
    )).toBe(true);
    expect(snapshot.facts.some((fact) =>
      fact.family === 'main_content_semantics' && fact.predicate === 'main_heading_h1',
    )).toBe(true);
    expect(result.assessment.selectedRole).toBe('service_detail');
    expect(result.assessment.hardGatesPassed).toBe(true);
    expect(result.assessment.normalizedScore).toBeGreaterThanOrEqual(65);
  });


  it('classifies a visible product-card category without Schema.org ItemList', () => {
    const card = (slug: string, name: string, price: string) =>
      '<div><a href="/' + slug + '">' + name + '</a><p>Visible product description for ' + name + '</p>' +
      '<span>' + price + ' грн</span><a href="/' + slug + '">' + name + '</a></div>';
    const parsed = parseHtmlPage(
      '<html lang="uk"><body><main><h1>Сумки-чохли</h1><select><option>За замовчуванням</option></select>' +
      '<div>' + card('case-one', 'Сумка чохол 130 см', '4500.00') +
      card('case-two', 'Сумка чохол 90 см', '4500.00') +
      card('case-three', 'Сумка-чохол піксель', '4500.00') +
      '</div><p>Показано з 1 по 3 із 3 (1 сторінок)</p></main></body></html>',
      'https://example.com/gun-cases/',
    );
    const snapshot = extractIeaPageSnapshot({ observationId: 'visible-dom-category', page: parsed });
    const result = assessIeaPageRoleSnapshot({ observationId: 'visible-dom-category', htmlLang: parsed.htmlLang, snapshot });

    expect(parsed.structuredData.primaryTypes).toEqual([]);
    expect(snapshot.listingEvidenceCompleteness).toBe('complete');
    expect(snapshot.facts.filter((fact) => fact.predicate === 'listing_item_url')).toHaveLength(3);
    expect(result.evidenceBundle.candidates.map((candidate) => candidate.role)).toContain('category_listing');
    expect(result.assessment.selectedRole).toBe('category_listing');
    expect(result.assessment.hardGatesPassed).toBe(true);
    expect(result.assessment.normalizedScore).toBeGreaterThanOrEqual(65);
    expect(result.assessment.candidates[0]?.independentEvidenceGroups).toEqual([
      'visible_dom_structure',
      'visible_main_content',
    ]);
  });


  it('abstains on the stored real Uberem homepage because main-content extraction is truncated', () => {
    const snapshot = extractIeaPageSnapshot({
      observationId: 'stored-uberem-home-2026-12-25',
      page: uberemHomepageParsedPage,
    });
    const result = assessIeaPageRoleSnapshot({
      observationId: 'stored-uberem-home-2026-12-25',
      htmlLang: uberemHomepageParsedPage.htmlLang,
      snapshot,
    });

    expect(snapshot.completeness.mainContent).toBe('partial');
    expect(snapshot.mainContentTextTruncated).toBe(true);
    expect(result.assessment.selectedRole).toBe('unknown');
    expect(result.assessment.hardGatesPassed).toBe(false);
  });

  it('abstains on a stored real Shchilno product ParsedPage with no main-content snapshot', () => {
    const snapshot = extractIeaPageSnapshot({
      observationId: 'stored-shchilno-product-2026-12-24',
      page: shchilnoProductParsedPage,
    });
    const result = assessIeaPageRoleSnapshot({
      observationId: 'stored-shchilno-product-2026-12-24',
      htmlLang: shchilnoProductParsedPage.htmlLang,
      snapshot,
    });

    expect(snapshot.completeness.mainContent).toBe('unknown');
    expect(snapshot.facts.some((fact) =>
      fact.family === 'structured_semantic_data' && fact.value === 'product',
    )).toBe(true);
    expect(result.assessment.selectedRole).toBe('unknown');
    expect(result.assessment.hardGatesPassed).toBe(false);
  });


  it('classifies the locally captured real Shchilno product ParsedPage', () => {
    const observationId = 'captured-shchilno-product-2026-12-26';
    const snapshot = extractIeaPageSnapshot({
      observationId,
      page: shchilnoProductCapturedParsedPage,
    });
    const result = assessIeaPageRoleSnapshot({
      observationId,
      htmlLang: shchilnoProductCapturedParsedPage.htmlLang,
      snapshot,
    });

    expect(snapshot.completeness).toEqual({
      document: 'complete',
      structuredData: 'complete',
      mainContent: 'complete',
    });
    expect(result.assessment.selectedRole).toBe('product_detail');
    expect(result.assessment.hardGatesPassed).toBe(true);
    expect(result.assessment.normalizedScore).toBeGreaterThanOrEqual(65);
  });

  it('classifies the locally captured real Uberem explanatory article without Article schema', () => {
    const observationId = 'captured-uberem-blog-article-2026-12-26';
    const snapshot = extractIeaPageSnapshot({
      observationId,
      page: uberemBlogArticleCapturedParsedPage,
    });
    const result = assessIeaPageRoleSnapshot({
      observationId,
      htmlLang: uberemBlogArticleCapturedParsedPage.htmlLang,
      snapshot,
    });

    expect(snapshot.completeness).toEqual({
      document: 'complete',
      structuredData: 'complete',
      mainContent: 'complete',
    });
    expect(snapshot.facts.some((fact) =>
      fact.predicate === 'primary_entity_type_conflict' && fact.polarity === 'contradicts',
    )).toBe(false);
    expect(result.evidenceBundle.unresolvedStructuralConflicts).toEqual([]);
    expect(result.assessment.selectedRole).toBe('article');
    expect(result.assessment.hardGatesPassed).toBe(true);
    expect(result.assessment.normalizedScore).toBeGreaterThanOrEqual(65);
  });

  it('abstains on the locally captured P-LAVA category page when main-content extraction is empty', () => {
    const observationId = 'captured-poplava-category-2026-12-26';
    const snapshot = extractIeaPageSnapshot({
      observationId,
      page: poplavaCategoryCapturedParsedPage,
    });
    const result = assessIeaPageRoleSnapshot({
      observationId,
      htmlLang: poplavaCategoryCapturedParsedPage.htmlLang,
      snapshot,
    });

    expect(snapshot.completeness.mainContent).toBe('complete');
    expect(snapshot.listingEvidenceCompleteness).toBe('unknown');
    expect(snapshot.mainContentSpans).toEqual([]);
    expect(result.assessment.selectedRole).toBe('unknown');
    expect(result.assessment.abstentionReason).toBe('no_supported_candidate');
    expect(result.assessment.hardGatesPassed).toBe(false);
  });

  it('classifies the real Sapfira mixed-composition category listing despite truncated category prose', () => {
    const observationId = 'captured-sapfira-category-2026-12-26';
    const snapshot = extractIeaPageSnapshot({
      observationId,
      page: sapfiraCategoryCapturedParsedPage,
    });
    const result = assessIeaPageRoleSnapshot({
      observationId,
      htmlLang: sapfiraCategoryCapturedParsedPage.htmlLang,
      snapshot,
    });

    expect(snapshot.completeness.mainContent).toBe('partial');
    expect(snapshot.listingEvidenceCompleteness).toBe('complete');
    expect(snapshot.facts.filter((fact) => fact.predicate === 'listing_item_url')).toHaveLength(13);
    expect(snapshot.facts.find((fact) => fact.predicate === 'listing_item_url')?.provenance)
      .toEqual(['json_ld', 'main_content']);
    expect(result.evidenceBundle.candidates.map((candidate) => candidate.role)).toContain('category_listing');
    expect(result.assessment.selectedRole).toBe('category_listing');
    expect(result.assessment.hardGatesPassed).toBe(true);
    expect(result.assessment.normalizedScore).toBeGreaterThanOrEqual(65);
    expect(result.assessment.candidates[0]?.independentEvidenceGroups).toEqual([
      'structured_markup',
      'visible_main_content',
    ]);
  });

  it('keeps a category listing unclassified when its ItemList inventory is internally incomplete', () => {
    const page = structuredClone(sapfiraCategoryCapturedParsedPage);
    const graph = page.jsonLd.find((block) =>
      block.valid && block.parsed !== null && typeof block.parsed === 'object'
      && '@graph' in block.parsed,
    )?.parsed as {
      '@graph'?: Array<{ mainEntity?: { numberOfItems?: number } }>;
    };
    const collection = graph['@graph']?.find((entity) => entity.mainEntity);
    if (!collection?.mainEntity) throw new Error('Sapfira CollectionPage ItemList fixture is missing.');
    collection.mainEntity.numberOfItems = 14;

    const observationId = 'captured-sapfira-category-incomplete-list';
    const snapshot = extractIeaPageSnapshot({ observationId, page });
    const result = assessIeaPageRoleSnapshot({ observationId, htmlLang: page.htmlLang, snapshot });

    expect(snapshot.listingEvidenceCompleteness).toBe('partial');
    expect(result.assessment.selectedRole).toBe('unknown');
    expect(result.assessment.abstentionReason).toBe('incomplete_evidence');
    expect(result.assessment.hardGatesPassed).toBe(false);
  });

  it('classifies service content without Service schema when generic WebPage markup is present', () => {
    const html = uberemServicePageSource.html.replace(
      /<script type="application\/ld\+json">[\s\S]*?<\/script>/,
      `<script type="application/ld+json">
        {"@context":"https://schema.org","@type":"WebPage","@id":"${uberemServicePageSource.url}#webpage"}
      </script>`,
    );
    const parsed = parseHtmlPage(html, uberemServicePageSource.url);
    const snapshot = extractIeaPageSnapshot({
      observationId: 'uberem-service-webpage-only',
      page: parsed,
    });
    const result = assessIeaPageRoleSnapshot({
      observationId: 'uberem-service-webpage-only',
      htmlLang: parsed.htmlLang,
      snapshot,
    });

    expect(parsed.structuredData.primaryTypes).toContain('webpage');
    expect(snapshot.facts.some((fact) =>
      fact.family === 'structured_semantic_data' && fact.value === 'webpage',
    )).toBe(true);
    expect(snapshot.facts.some((fact) =>
      fact.family === 'main_content_semantics' && fact.predicate === 'main_heading_h1',
    )).toBe(true);
    expect(result.evidenceBundle.candidates.map((candidate) => candidate.role)).toContain('service_detail');
    expect(result.assessment.selectedRole).toBe('service_detail');
    expect(result.assessment.hardGatesPassed).toBe(true);
    expect(result.assessment.normalizedScore).toBeGreaterThanOrEqual(65);
    expect(result.assessment.candidates[0]?.independentEvidenceGroups).toEqual([
      'structured_markup',
      'visible_main_content',
    ]);
  });

  it('abstains on a service snapshot when the current extractor supplies only two qualifying families', () => {
    const result = assessIeaPageRoleSnapshot({
      observationId: 'snapshot-service-1',
      htmlLang: 'en',
      snapshot: serviceSnapshot(),
    });

    expect(result.evidenceBundle.candidates.map((candidate) => candidate.role)).toContain('service_detail');
    expect(result.assessment.selectedRole).toBe('unknown');
    expect(result.assessment.abstentionReason).toBe('below_selection_threshold');
    expect(result.assessment.hardGatesPassed).toBe(false);
  });

  it('abstains when the snapshot has no eligible role evidence', () => {
    const snapshot = articleSnapshot();
    snapshot.facts = [];
    snapshot.mainContentText = null;
    snapshot.mainContentSpans = [];

    const result = assessIeaPageRoleSnapshot({
      observationId: 'snapshot-empty-1',
      htmlLang: null,
      snapshot,
    });

    expect(result.mode).toBe('shadow');
    expect(result.scoredCandidates).toEqual([]);
    expect(result.assessment.selectedRole).toBe('unknown');
    expect(result.assessment.abstentionReason).toBe('no_supported_candidate');
    expect(result.assessment.hardGatesPassed).toBe(false);
  });

  it('does not select a role when extraction completeness is partial', () => {
    const snapshot = articleSnapshot();
    snapshot.completeness.mainContent = 'partial';

    const result = assessIeaPageRoleSnapshot({
      observationId: 'snapshot-partial-1',
      htmlLang: 'en',
      snapshot,
    });

    expect(result.assessment.selectedRole).toBe('unknown');
    expect(result.assessment.abstentionReason).toBe('incomplete_evidence');
    expect(result.assessment.hardGatesPassed).toBe(false);
  });
  it('classifies a Ukrainian explanatory article with generic WebPage markup and no Article schema', () => {
    const articleUrl = 'https://www.uberem.com.ua/blog/yak-pozbutysya-plisnyavy/';
    const heading = 'Пліснява на стінах і у ванній: як позбутися і чому вона повертається';
    const snapshot: IeaExtractedPageSnapshot = {
      pageUrl: articleUrl,
      facts: [
        makeFact({
          factKey: 'page:schema_type:webpage',
          family: 'structured_semantic_data',
          signalId: 'schema_type:webpage',
          predicate: 'schema_type',
          value: 'webpage',
          provenance: ['json_ld'],
          pageUrl: articleUrl,
        }),
        makeFact({
          factKey: 'page:main_heading_h1:article',
          family: 'main_content_semantics',
          signalId: 'main_heading_h1',
          predicate: 'main_heading_h1',
          value: heading,
          provenance: ['main_content'],
          pageUrl: articleUrl,
        }),
        makeFact({
          factKey: 'page:main_heading_h2:article',
          family: 'main_content_semantics',
          signalId: 'main_heading_h2',
          predicate: 'main_heading_h2',
          value: 'Звідки береться пліснява',
          provenance: ['main_content'],
          pageUrl: articleUrl,
        }),
      ],
      mainContentText: 'Пліснява на стінах і у ванній: як позбутися і чому вона повертається. Це важливо: спершу знайдіть причину вологи, а потім оберіть безпечний спосіб очищення. Перевірте вентиляцію, усуньте протікання та ретельно висушіть поверхню.',
      mainContentTextTruncated: false,
      mainContentSpans: [
        { id: 'h1', kind: 'h1', text: heading },
        { id: 'h2', kind: 'heading', text: 'Звідки береться пліснява' },
        { id: 'p1', kind: 'paragraph', text: 'Це важливо: спершу знайдіть причину вологи, а потім оберіть безпечний спосіб очищення. Перевірте вентиляцію, усуньте протікання та ретельно висушіть поверхню.' },
      ],
      completeness: { document: 'complete', structuredData: 'complete', mainContent: 'complete' },
    };
    const result = assessIeaPageRoleSnapshot({
      observationId: 'uberem-blog-article-captured-2026-12-26',
      htmlLang: 'uk-UA',
      snapshot,
    });

    expect(result.evidenceBundle.unresolvedStructuralConflicts).toEqual([]);
    expect(result.evidenceBundle.candidates.map((candidate) => candidate.role)).toContain('article');
    expect(result.evidenceBundle.candidates.find((candidate) => candidate.role === 'article')?.evidenceFamilies)
      .toEqual(['main_content_semantics', 'role_specific_content_facts', 'structured_semantic_data']);
    expect(result.assessment.selectedRole).toBe('article');
    expect(result.assessment.hardGatesPassed).toBe(true);
    expect(result.assessment.normalizedScore).toBeGreaterThanOrEqual(65);
  });

  it('does not treat supporting JSON-LD graph nodes as mutually exclusive page roles', () => {
    const sourceUrl = 'https://www.uberem.com.ua/blog/yak-pozbutysya-plisnyavy/';
    const page = {
      sourceUrl,
      jsonLd: [{
        valid: true,
        error: null,
        parsed: {
          '@context': 'https://schema.org',
          '@graph': [
            { '@type': 'WebPage', '@id': sourceUrl },
            { '@type': 'ImageObject', '@id': sourceUrl + '#image' },
            { '@type': 'BreadcrumbList', '@id': sourceUrl + '#breadcrumb' },
            { '@type': 'WebSite', '@id': 'https://www.uberem.com.ua/#website', url: 'https://www.uberem.com.ua/', name: 'Клінінгова компанія' },
            { '@type': 'Person', '@id': 'https://www.uberem.com.ua/#author', name: 'apipublisher' },
          ],
        },
      }],
      structuredData: {
        types: ['breadcrumblist', 'imageobject', 'person', 'webpage', 'website'],
        primaryTypes: ['breadcrumblist', 'imageobject', 'person', 'webpage', 'website'],
        jsonLdTypes: ['breadcrumblist', 'imageobject', 'person', 'webpage', 'website'],
        microdataTypes: [],
        rdfaTypes: [],
      },
      structuredDataRelationships: [],
      mainContent: null,
      semanticStructure: { traversalTruncated: false, metadataTraversalTruncated: false },
      diagnostics: { textExtractionTruncated: false },
    } as unknown as ParsedPage;
    const facts = extractIeaFacts({ observationId: 'uberem-blog-graph', page });

    expect(facts.some((fact) => fact.predicate === 'primary_entity_type_conflict')).toBe(false);
    expect(facts.some((fact) => fact.signalId === 'explicit_primary_entity_type')).toBe(false);
  });

  it('still records a conflict when multiple incompatible page-role types are primary', () => {
    const sourceUrl = 'https://example.test/mixed';
    const page = {
      sourceUrl,
      jsonLd: [{
        valid: true,
        error: null,
        parsed: {
          '@context': 'https://schema.org',
          '@graph': [
            { '@type': 'Product', name: 'Helmet' },
            { '@type': 'Article', headline: 'Helmet guide' },
          ],
        },
      }],
      structuredData: {
        types: ['product', 'article'],
        primaryTypes: ['product', 'article'],
        jsonLdTypes: ['product', 'article'],
        microdataTypes: [],
        rdfaTypes: [],
      },
      structuredDataRelationships: [],
      mainContent: null,
      semanticStructure: { traversalTruncated: false, metadataTraversalTruncated: false },
      diagnostics: { textExtractionTruncated: false },
    } as unknown as ParsedPage;
    const facts = extractIeaFacts({ observationId: 'mixed-primary-roles', page });

    expect(facts.filter((fact) => fact.predicate === 'primary_entity_type_conflict')).toHaveLength(1);
    expect(facts.some((fact) => fact.signalId === 'explicit_primary_entity_type')).toBe(false);
  });

});
