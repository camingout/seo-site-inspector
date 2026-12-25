import { describe, expect, it } from 'vitest';
import { assessIeaStructuralPage } from './structural-classifier.js';
import type { IeaExtractedFact } from './fact-extractor.js';
import type { IeaExtractedPageSnapshot } from './snapshot-extractor.js';

function fact(overrides: Partial<IeaExtractedFact> = {}): IeaExtractedFact {
  return {
    factKey: 'fact-1',
    contradictionKey: null,
    family: 'structured_semantic_data',
    signalId: 'explicit_primary_entity_type',
    polarity: 'supports',
    sourceObservationId: 'obs-1',
    sourceUrl: 'https://example.com/service',
    explanation: 'fixture',
    value: 'service',
    subject: 'https://example.com/service',
    predicate: 'schema_type',
    scope: 'page',
    provenance: ['json_ld'],
    ...overrides,
  };
}

function snapshot(pageUrl: string, facts: IeaExtractedFact[]): Pick<IeaExtractedPageSnapshot, 'pageUrl' | 'facts'> {
  return { pageUrl, facts };
}

describe('assessIeaStructuralPage', () => {
  it('emits a service hint when an explicit primary Service type exists', () => {
    const result = assessIeaStructuralPage(snapshot('https://example.com/service', [fact()]));
    expect(result.status).toBe('hints_available');
    expect(result.candidates.map((candidate) => candidate.role)).toEqual(['service_detail']);
    expect(result.requiresFurtherClassification).toBe(true);
  });

  it('does not require Service markup and does not infer service from generic contact facts', () => {
    const result = assessIeaStructuralPage(snapshot('https://example.com/cleaning', [
      fact({
        family: 'role_specific_content_facts',
        signalId: 'jsonld_contact_method',
        predicate: 'contact_method',
        value: 'telephone',
      }),
    ]));
    expect(result.status).toBe('no_structural_hint');
    expect(result.candidates).toEqual([]);
  });

  it('maps product, editorial, collection, contact and about primary semantic types', () => {
    const values = [
      ['Product', 'product_detail'],
      ['NewsArticle', 'article'],
      ['CollectionPage', 'category_listing'],
      ['ContactPage', 'contact'],
      ['AboutPage', 'about_organization'],
    ] as const;

    for (const [value, role] of values) {
      const result = assessIeaStructuralPage(snapshot('https://example.com/page', [
        fact({ value: value.toLowerCase(), signalId: 'explicit_primary_entity_type' }),
      ]));
      expect(result.candidates.map((candidate) => candidate.role)).toContain(role);
    }
  });

  it('does not treat a root URL alone as a homepage', () => {
    const result = assessIeaStructuralPage(snapshot('https://example.com/', []));
    expect(result.candidates).toEqual([]);
  });

  it('uses site identity facts to hint a homepage at the root URL', () => {
    const result = assessIeaStructuralPage(snapshot('https://example.com/', [
      fact({
        family: 'structured_semantic_data',
        signalId: 'jsonld_website_name',
        predicate: 'website_name',
        subject: 'https://example.com/#website',
        scope: 'site_entity',
        value: 'Example',
      }),
    ]));
    expect(result.candidates.map((candidate) => candidate.role)).toEqual(['home']);
  });

  it('preserves hints but marks conflicting primary entity evidence', () => {
    const result = assessIeaStructuralPage(snapshot('https://example.com/page', [
      fact(),
      fact({
        factKey: 'conflict',
        signalId: 'conflicting_primary_entity_types',
        predicate: 'primary_entity_type_conflict',
        polarity: 'contradicts',
        value: 'service|product',
      }),
    ]));
    expect(result.status).toBe('conflicting_structural_hints');
    expect(result.candidates.map((candidate) => candidate.role)).toEqual(['service_detail']);
  });

  it('deduplicates and sorts evidence references deterministically', () => {
    const result = assessIeaStructuralPage(snapshot('https://example.com/page', [
      fact(),
      fact({ factKey: 'fact-2', sourceObservationId: 'obs-2', sourceUrl: 'https://example.com/page' }),
    ]));
    expect(result.candidates[0]?.factKeys).toEqual(['fact-1', 'fact-2']);
    expect(result.candidates[0]?.sourceObservationIds).toEqual(['obs-1', 'obs-2']);
  });
});
