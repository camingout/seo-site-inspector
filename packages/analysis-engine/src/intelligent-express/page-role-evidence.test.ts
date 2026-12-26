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
    subject: 'page',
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
});
