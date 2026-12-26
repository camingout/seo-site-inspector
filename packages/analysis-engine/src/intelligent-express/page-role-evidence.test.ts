import { describe, expect, it } from 'vitest';
import type { ParsedPage } from '@seo-inspector/crawler';
import { extractIeaPageSnapshot } from './snapshot-extractor.js';
import type { IeaExtractedFact } from './fact-extractor.js';
import type { IeaExtractedPageSnapshot } from './snapshot-extractor.js';
import { assessIeaPageRoleEvidence } from './page-role-evidence.js';

function fact(overrides: Partial<IeaExtractedFact> = {}): IeaExtractedFact {
  return {
    factKey: 'page:schema_type:product',
    contradictionKey: null,
    family: 'structured_semantic_data',
    signalId: 'explicit_primary_entity_type',
    polarity: 'supports',
    sourceObservationId: 'obs-1',
    sourceUrl: 'https://example.com/item',
    explanation: 'The primary structured entity is Product.',
    value: 'Product',
    subject: 'https://example.com/item',
    predicate: 'schema_type',
    scope: 'page',
    provenance: ['json_ld'],
    ...overrides,
  };
}

function snapshot(options: {
  facts?: IeaExtractedFact[];
  spans?: NonNullable<IeaExtractedPageSnapshot['mainContentSpans']>;
  completeness?: 'complete' | 'partial' | 'unknown';
} = {}): IeaExtractedPageSnapshot {
  return {
    pageUrl: 'https://example.com/item',
    facts: options.facts ?? [],
    mainContentText: options.spans?.map((span) => span.text).join(' ') ?? null,
    mainContentTextTruncated: options.completeness === 'partial',
    mainContentSpans: options.spans ?? [],
    completeness: {
      document: 'complete',
      structuredData: 'complete',
      mainContent: options.completeness ?? 'complete',
    },
  };
}


function parsedProductPage(): ParsedPage {
  return {
    sourceUrl: 'https://example.com/products/item',
    baseUrl: 'https://example.com/products/item',
    title: 'Touring helmet',
    metaDescription: null,
    canonical: null,
    metaRobots: null,
    htmlLang: 'en',
    headings: [],
    links: [],
    hreflang: [],
    jsonLd: [{
      raw: '',
      valid: true,
      error: null,
      parsed: { '@type': 'Product', name: 'Touring helmet' },
    }],
    structuredData: {
      types: ['Product'],
      primaryTypes: ['Product'],
      jsonLdTypes: ['Product'],
      microdataTypes: ['Product'],
      rdfaTypes: [],
      jsonLdTypeCount: 1,
      microdataTypeCount: 1,
      rdfaTypeCount: 0,
      invalidJsonLdCount: 0,
      itemScopeCount: 1,
      productEntityCount: 1,
      vocabularies: ['https://schema.org'],
    },
    pageTemplateSignal: {
      type: 'product',
      confidence: 0.8,
      evidence: ['Schema.org Product'],
      schemaTypes: ['product'],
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
  };
}

describe('assessIeaPageRoleEvidence', () => {
  it('combines structural and contextual evidence without assigning scores or a final role', () => {
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-1',
      htmlLang: 'en',
      snapshot: snapshot({
        facts: [fact({ sourceObservations: [
          { observationId: 'obs-1', sourceUrl: 'https://example.com/item' },
          { observationId: 'obs-2', sourceUrl: 'https://www.example.com/item' },
        ] })],
        spans: [
          { id: 'h1', kind: 'h1', text: 'Touring helmet' },
          { id: 'p1', kind: 'paragraph', text: 'This helmet has a reinforced shell and an adjustable visor.' },
          { id: 'p2', kind: 'paragraph', text: 'Material: composite fibre. Weight: 1.4 kg.' },
        ],
      }),
    });

    const product = result.candidates.find((candidate) => candidate.role === 'product_detail');
    expect(product).toBeDefined();
    expect(product?.structuralHint).toBe(true);
    expect(product?.evidenceFamilies).toEqual(['role_specific_content_facts', 'structured_semantic_data']);
    expect(product?.evidence.map((item) => item.family)).toContain('structured_semantic_data');
    const structured = product?.evidence.find((item) => item.family === 'structured_semantic_data');
    expect(structured?.sourceObservations).toHaveLength(2);
    expect(product?.evidence.map((item) => item.family)).toContain('role_specific_content_facts');
    expect(product?.evidence.some((item) => item.sourceSpanIds?.includes('h1'))).toBe(true);
    expect(JSON.stringify(result)).not.toContain('contribution');
    expect('selectedRole' in result).toBe(false);
    expect(result.requiresCalibratedSharedAssessment).toBe(true);
  });

  it('counts JSON-LD and Microdata declarations as one structured fact while retaining both sources', () => {
    const snapshot = extractIeaPageSnapshot({
      observationId: 'obs-dual-markup',
      page: parsedProductPage(),
    });
    const schemaTypeFacts = snapshot.facts.filter((item) =>
      item.predicate === 'schema_type' && item.value === 'product',
    );

    expect(schemaTypeFacts).toHaveLength(1);
    expect(schemaTypeFacts[0]?.signalId).toBe('explicit_primary_entity_type');
    expect(schemaTypeFacts[0]?.provenance).toEqual(['json_ld', 'microdata']);

    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-dual-markup',
      htmlLang: 'en',
      snapshot,
    });
    const product = result.candidates.find((candidate) => candidate.role === 'product_detail');
    const schemaEvidence = product?.evidence.filter((item) =>
      item.factKey === schemaTypeFacts[0]?.factKey,
    );

    expect(schemaEvidence).toHaveLength(1);
    expect(schemaEvidence?.[0]?.provenance).toEqual(['json_ld', 'microdata']);
    expect(product?.evidence.filter((item) => item.family === 'structured_semantic_data')).toHaveLength(1);
  });

  it('preserves contradictory role-specific facts as negative candidate evidence', () => {
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-negative-role-fact',
      htmlLang: 'en',
      snapshot: snapshot({
        facts: [
          fact({ value: 'Product' }),
          fact({
            factKey: 'page:offer_price:129.90',
            family: 'role_specific_content_facts',
            signalId: 'jsonld_offer_price_conflict',
            predicate: 'offer_price',
            polarity: 'contradicts',
            value: '129.90',
          }),
        ],
      }),
    });
    const product = result.candidates.find((candidate) => candidate.role === 'product_detail');
    expect(product?.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({
        signalId: 'jsonld_offer_price_conflict',
        polarity: 'contradicts',
        family: 'role_specific_content_facts',
      }),
    ]));
  });

  it('does not attach role-specific facts observed on a different page', () => {
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-page-scope',
      htmlLang: 'en',
      snapshot: snapshot({
        facts: [
          fact({ value: 'Product' }),
          fact({
            factKey: 'page:product_name:Other item',
            subject: 'https://example.com/other-item',
            sourceUrl: 'https://example.com/other-item',
            family: 'role_specific_content_facts',
            signalId: 'jsonld_product_name',
            predicate: 'product_name',
            value: 'Other item',
          }),
        ],
      }),
    });
    const product = result.candidates.find((candidate) => candidate.role === 'product_detail');
    expect(product?.evidence.some((item) => item.signalId === 'jsonld_product_name')).toBe(false);
  });

  it('attaches article-specific facts only to the article candidate', () => {
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-article-facts',
      htmlLang: 'en',
      snapshot: snapshot({
        facts: [
          fact({ value: 'Article', factKey: 'page:schema_type:article' }),
          fact({
            factKey: 'page:article_author:Jane Doe',
            family: 'role_specific_content_facts',
            signalId: 'jsonld_article_author',
            predicate: 'article_author',
            value: 'Jane Doe',
          }),
        ],
      }),
    });
    const article = result.candidates.find((candidate) => candidate.role === 'article');
    expect(article?.evidence.some((item) => item.signalId === 'jsonld_article_author')).toBe(true);
    expect(result.candidates.find((candidate) => candidate.role === 'product_detail')).toBeUndefined();
  });

  it('attaches service-specific facts only to the service candidate', () => {
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-service-facts',
      htmlLang: 'en',
      snapshot: snapshot({
        facts: [
          fact({ value: 'Service', factKey: 'page:schema_type:service' }),
          fact({
            factKey: 'page:service_proposition:Home cleaning',
            family: 'role_specific_content_facts',
            signalId: 'jsonld_service_proposition',
            predicate: 'service_proposition',
            value: 'Home cleaning',
          }),
        ],
      }),
    });
    const service = result.candidates.find((candidate) => candidate.role === 'service_detail');
    expect(service?.evidence.some((item) => item.signalId === 'jsonld_service_proposition')).toBe(true);
    expect(result.candidates.find((candidate) => candidate.role === 'product_detail')).toBeUndefined();
  });

  it('keeps isolated CTAs as context and does not create a role candidate', () => {
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-cta',
      htmlLang: 'en',
      snapshot: snapshot({
        spans: [{ id: 'p1', kind: 'paragraph', text: 'Request a visit and choose a convenient appointment.' }],
      }),
    });
    expect(result.candidates).toEqual([]);
    expect(result.contextualSignals).toHaveLength(1);
    expect(result.contextualSignals[0]?.status).toBe('context_only');
  });

  it('does not promote incomplete text to candidate evidence', () => {
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-partial',
      htmlLang: 'en',
      snapshot: snapshot({
        completeness: 'partial',
        spans: [
          { id: 'h1', kind: 'h1', text: 'Residential carpet cleaning' },
          { id: 'p1', kind: 'paragraph', text: 'We deep-clean fitted carpets and rugs to remove dirt and stains.' },
          { id: 'p2', kind: 'paragraph', text: 'A technician inspects the fibres and selects a suitable treatment.' },
        ],
      }),
    });
    expect(result.candidates).toEqual([]);
    expect(result.textDisposition).toBe('abstain');
    expect(result.contextualSignals.length).toBeGreaterThan(0);
    expect(result.contextualSignals.every((signal) => signal.status === 'context_only')).toBe(true);
  });

  it('preserves unresolved structural conflicts separately from positive candidates', () => {
    const conflict = fact({
      factKey: 'page:primary_entity_type_conflict:1',
      signalId: 'primary_entity_type_conflict',
      predicate: 'primary_entity_type_conflict',
      polarity: 'contradicts',
      explanation: 'Conflicting primary entity types were observed.',
    });
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-conflict',
      htmlLang: null,
      snapshot: snapshot({ facts: [conflict] }),
    });
    expect(result.structuralStatus).toBe('conflicting_structural_hints');
    expect(result.unresolvedStructuralConflicts).toEqual([
      expect.objectContaining({ factKey: conflict.factKey, signalId: conflict.signalId }),
    ]);
  });

  it('carries conflicting primary schema observations into the combined bundle without selecting a role', () => {
    const parsed = parsedProductPage();
    parsed.structuredData.types = ['Product', 'Article'];
    parsed.structuredData.primaryTypes = ['Product', 'Article'];
    parsed.structuredData.jsonLdTypes = ['Product', 'Article'];

    const extracted = extractIeaPageSnapshot({ observationId: 'obs-primary-conflict', page: parsed });
    const conflictFacts = extracted.facts.filter((item) =>
      item.predicate === 'primary_entity_type_conflict' && item.polarity === 'contradicts',
    );
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-primary-conflict',
      htmlLang: 'en',
      snapshot: extracted,
    });

    expect(conflictFacts).toHaveLength(1);
    expect(extracted.facts.some((item) => item.signalId === 'explicit_primary_entity_type')).toBe(false);
    expect(result.structuralStatus).toBe('conflicting_structural_hints');
    expect(result.unresolvedStructuralConflicts).toHaveLength(1);
    expect(result.candidates).toHaveLength(0);
  });

  it('does not turn absent structured data into negative evidence in the combined bundle', () => {
    const parsed = parsedProductPage();
    parsed.structuredData.types = [];
    parsed.structuredData.primaryTypes = [];
    parsed.structuredData.jsonLdTypes = [];
    parsed.structuredData.microdataTypes = [];
    parsed.structuredData.jsonLdTypeCount = 0;
    parsed.structuredData.microdataTypeCount = 0;
    parsed.structuredData.productEntityCount = 0;
    parsed.jsonLd = [];

    const extracted = extractIeaPageSnapshot({ observationId: 'obs-no-structured-data', page: parsed });
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-no-structured-data',
      htmlLang: 'en',
      snapshot: extracted,
    });

    expect(extracted.facts.some((item) => item.polarity === 'contradicts')).toBe(false);
    expect(result.structuralStatus).toBe('no_structural_hint');
    expect(result.unresolvedStructuralConflicts).toHaveLength(0);
    expect(result.candidates).toHaveLength(0);
  });

  it('retains observed product facts but does not infer missing properties from partial structured extraction', () => {
    const parsed = parsedProductPage();
    parsed.jsonLd = [{
      raw: '',
      valid: true,
      error: null,
      parsed: { '@type': 'Product', name: 'Touring helmet' },
    }];
    parsed.semanticStructure.metadataTraversalTruncated = true;

    const extracted = extractIeaPageSnapshot({ observationId: 'obs-partial-product', page: parsed });
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-partial-product',
      htmlLang: 'en',
      snapshot: extracted,
    });
    const product = result.candidates.find((candidate) => candidate.role === 'product_detail');

    expect(extracted.completeness.structuredData).toBe('partial');
    expect(extracted.facts.some((item) => item.predicate === 'product_name'
      && item.value === 'Touring helmet' && item.polarity === 'supports')).toBe(true);
    expect(extracted.facts.some((item) => item.predicate === 'offer_price')).toBe(false);
    expect(extracted.facts.some((item) => item.polarity === 'contradicts')).toBe(false);
    expect(product?.evidence.some((item) => item.signalId === 'jsonld_product_name')).toBe(true);
  });


  it('retains distinct conflicting values for one role-specific predicate and their source observations', () => {
    const pageUrl = 'https://example.com/item';
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-current',
      htmlLang: 'en',
      snapshot: snapshot({
        facts: [
          fact({ value: 'Product' }),
          fact({
            factKey: 'page:offer_price:100',
            contradictionKey: 'page:offer_price',
            family: 'role_specific_content_facts',
            signalId: 'jsonld_offer_price',
            predicate: 'offer_price',
            polarity: 'supports',
            value: '100',
            sourceObservations: [
              { observationId: 'obs-home', sourceUrl: pageUrl },
              { observationId: 'obs-product', sourceUrl: pageUrl },
            ],
            provenance: ['json_ld', 'microdata'],
          }),
          fact({
            factKey: 'page:offer_price:120',
            contradictionKey: 'page:offer_price',
            family: 'role_specific_content_facts',
            signalId: 'jsonld_offer_price_conflict',
            predicate: 'offer_price',
            polarity: 'contradicts',
            value: '120',
            sourceObservationId: 'obs-conflict',
            sourceUrl: pageUrl,
            sourceObservations: [
              { observationId: 'obs-conflict', sourceUrl: pageUrl },
            ],
          }),
        ],
      }),
    });
    const product = result.candidates.find((candidate) => candidate.role === 'product_detail');
    const prices = product?.evidence.filter((item) => item.family === 'role_specific_content_facts');

    expect(prices).toHaveLength(2);
    expect(prices?.map((item) => item.polarity).sort()).toEqual(['contradicts', 'supports']);
    expect(prices?.map((item) => item.contradictionKey)).toEqual(['page:offer_price', 'page:offer_price']);
    expect(prices?.find((item) => item.factKey === 'page:offer_price:100')).toMatchObject({
      contradictionKey: 'page:offer_price',
      provenance: ['json_ld', 'microdata'],
      sourceObservations: [
        { observationId: 'obs-home', sourceUrl: pageUrl },
        { observationId: 'obs-product', sourceUrl: pageUrl },
      ],
    });
    expect(new Set(prices?.map((item) => item.deduplicationKey)).size).toBe(2);
  });


  it.each([
    ['product_detail', 'product_name', 'Touring helmet'],
    ['article', 'article_author', 'Jane Doe'],
    ['service_detail', 'service_proposition', 'Residential carpet cleaning'],
  ] as const)(
    'does not create a %s candidate from an isolated role-specific fact',
    (_role, predicate, value) => {
      const result = assessIeaPageRoleEvidence({
        observationId: `obs-isolated-${predicate}`,
        htmlLang: 'en',
        snapshot: snapshot({
          facts: [
            fact({
              factKey: `page:${predicate}:${value}`,
              family: 'role_specific_content_facts',
              signalId: `isolated_${predicate}`,
              predicate,
              value,
              provenance: ['json_ld'],
            }),
          ],
          spans: [],
        }),
      });

      expect(result.candidates).toEqual([]);
      expect(result.contextualSignals).toEqual([]);
      expect(result.requiresCalibratedSharedAssessment).toBe(true);
    },
  );

  it('preserves disagreement between a structural product hint and service-focused main content', () => {
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-cross-layer-disagreement',
      htmlLang: 'en',
      snapshot: snapshot({
        facts: [fact({ value: 'Product' })],
        spans: [
          { id: 'h1', kind: 'h1', text: 'Carpet cleaning service' },
          { id: 'p1', kind: 'paragraph', text: 'Our carpet cleaning removes dirt and stains.' },
          { id: 'p2', kind: 'paragraph', text: 'A technician inspects the fibres and prepares the cleaning process.' },
          { id: 'p3', kind: 'paragraph', text: 'The technician selects a suitable treatment for the carpet.' },
        ],
      }),
    });

    expect(result.candidates.map((candidate) => candidate.role)).toContain('product_detail');
    expect(result.candidates.map((candidate) => candidate.role)).toContain('service_detail');
    expect(result.crossLayerDisagreements).toEqual([
      expect.objectContaining({
        structuralRole: 'product_detail',
        textRole: 'service_detail',
        structuralSignalIds: ['explicit_primary_entity_type'],
        textSignalIds: expect.arrayContaining(['service.specific_proposition', 'service.process_or_outcome']),
      }),
    ]);
    expect(result.requiresCalibratedSharedAssessment).toBe(true);
  });

  it('attributes text classifier evidence to visible main content', () => {
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-visible-provenance',
      htmlLang: 'en',
      snapshot: snapshot({
        spans: [
          { id: 'h1', kind: 'h1', text: 'Carpet cleaning service' },
          { id: 'p1', kind: 'paragraph', text: 'Our carpet cleaning removes dirt and stains.' },
          { id: 'p2', kind: 'paragraph', text: 'A technician inspects the fibres and prepares the cleaning process.' },
          { id: 'p3', kind: 'paragraph', text: 'The technician selects a suitable treatment for the carpet.' },
        ],
      }),
    });
    const service = result.candidates.find((candidate) => candidate.role === 'service_detail');
    expect(service?.evidence.length).toBeGreaterThan(0);
    expect(service?.evidence.every((item) => item.provenance?.includes('main_content'))).toBe(true);
  });

  it('keeps structural hints when the text language pack is unavailable', () => {
    const extracted = extractIeaPageSnapshot({
      observationId: 'obs-unsupported-text-language',
      page: parsedProductPage(),
    });
    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-unsupported-text-language',
      htmlLang: 'de',
      snapshot: extracted,
    });

    expect(result.structuralStatus).toBe('hints_available');
    expect(result.textDisposition).toBe('lexical_unavailable');
    expect(result.candidates).toEqual([
      expect.objectContaining({
        role: 'product_detail',
        structuralHint: true,
      }),
    ]);
  });
});
