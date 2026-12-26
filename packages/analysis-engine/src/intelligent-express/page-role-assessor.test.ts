import { describe, expect, it } from 'vitest';
import {
  ieaPageRoleAssessmentSchema,
  ieaRoleCandidateSchema,
  ieaRoleEvidenceSchema,
  type IeaEvidenceFamily,
  type IeaFactSource,
} from '@seo-inspector/shared';
import type {
  IeaPageRoleEvidenceBundle,
  IeaPageRoleEvidenceCandidate,
  IeaPageRoleEvidenceObservation,
} from './page-role-evidence.js';
import {
  assessIeaPageRoleCandidates,
  type IeaPageRoleScoringInput,
} from './page-role-assessor.js';

function observation(input: {
  id: string;
  family: IeaEvidenceFamily;
  provenance?: IeaFactSource[];
  polarity?: 'supports' | 'contradicts';
  factKey?: string;
  contradictionKey?: string;
}): IeaPageRoleEvidenceObservation {
  return {
    id: input.id,
    family: input.family,
    signalId: input.id,
    polarity: input.polarity ?? 'supports',
    sourceObservationId: 'obs-1',
    sourceUrl: 'https://example.com/page',
    explanation: `Evidence ${input.id}`,
    ...(input.factKey ? { factKey: input.factKey } : {}),
    ...(input.contradictionKey ? { contradictionKey: input.contradictionKey } : {}),
    ...(input.provenance ? { provenance: input.provenance } : {}),
    deduplicationKey: input.id,
  };
}

function candidate(
  role: IeaPageRoleEvidenceCandidate['role'],
  evidence: IeaPageRoleEvidenceObservation[],
): IeaPageRoleEvidenceCandidate {
  return {
    role,
    structuralHint: false,
    evidence,
    evidenceFamilies: [...new Set(evidence.map((item) => item.family))].sort(),
  };
}

function bundle(
  candidates: IeaPageRoleEvidenceCandidate[],
  overrides: Partial<IeaPageRoleEvidenceBundle> = {},
): IeaPageRoleEvidenceBundle {
  return {
    pageUrl: 'https://example.com/page',
    layer: 'combined_page_role_evidence_v1',
    structuralStatus: 'no_structural_hint',
    textDisposition: 'lexical_unavailable',
    candidates,
    contextualSignals: [],
    unresolvedStructuralConflicts: [],
    crossLayerDisagreements: [],
    completeness: { document: 'complete', structuredData: 'complete', mainContent: 'complete' },
    requiresCalibratedSharedAssessment: true,
    ...overrides,
  };
}

function scores(
  role: IeaPageRoleEvidenceCandidate['role'],
  evidence: Array<{ deduplicationKey: string; contribution: number; penalty?: number }>,
): IeaPageRoleScoringInput[] {
  return [{ role, evidence }];
}

function independentlySupportedProduct() {
  const evidence = [
    observation({ id: 'schema-product', family: 'structured_semantic_data', provenance: ['json_ld'] }),
    observation({ id: 'product-name', family: 'role_specific_content_facts', provenance: ['json_ld'], factKey: 'page:product_name:helmet' }),
    observation({ id: 'main-heading', family: 'main_content_semantics', provenance: ['main_content'] }),
  ];
  return { evidence, candidate: candidate('product_detail', evidence) };
}

describe('assessIeaPageRoleCandidates', () => {
  it('selects a role only when score, margin, independent groups and qualifying evidence pass', () => {
    const { evidence, candidate: product } = independentlySupportedProduct();
    const result = assessIeaPageRoleCandidates({
      bundle: bundle([product]),
      scoringPolicyVersion: 'test-policy.v1',
      scoredCandidates: scores('product_detail', [
        { deduplicationKey: 'schema-product', contribution: 20 },
        { deduplicationKey: 'product-name', contribution: 20 },
        { deduplicationKey: 'main-heading', contribution: 20 },
      ]),
    });

    expect(result.selectedRole).toBe('product_detail');
    expect(result.normalizedScore).toBe(67);
    expect(result.confidence).toBe('medium');
    expect(result.hardGatesPassed).toBe(true);
    expect(result.abstentionReason).toBeNull();
    expect(result.scoringPolicyVersion).toBe('test-policy.v1');
    expect(result.candidates[0]?.independentEvidenceGroups).toEqual(['structured_markup', 'visible_main_content']);
    expect(result.candidates[0]?.evidence).toHaveLength(evidence.length);
  });

  it('collapses structured type and role facts from the same markup into one independent group', () => {
    const evidence = [
      observation({ id: 'schema-product', family: 'structured_semantic_data', provenance: ['json_ld'] }),
      observation({ id: 'product-name', family: 'role_specific_content_facts', provenance: ['json_ld'] }),
    ];
    const result = assessIeaPageRoleCandidates({
      bundle: bundle([candidate('product_detail', evidence)]),
      scoringPolicyVersion: 'test-policy.v1',
      scoredCandidates: scores('product_detail', [
        { deduplicationKey: 'schema-product', contribution: 20 },
        { deduplicationKey: 'product-name', contribution: 20 },
      ]),
    });

    expect(result.candidates[0]?.independentEvidenceGroups).toEqual(['structured_markup']);
    expect(result.selectedRole).toBe('unknown');
    expect(result.confidence).toBe('unsupported');
    expect(result.abstentionReason).toBe('below_selection_threshold');
  });

  it('does not count multiple families from one visible source as independent', () => {
    const evidence = [
      observation({ id: 'main-heading', family: 'main_content_semantics', provenance: ['main_content'] }),
      observation({ id: 'visible-product-fact', family: 'role_specific_content_facts', provenance: ['main_content'] }),
      observation({ id: 'breadcrumb', family: 'breadcrumb_hierarchy_context', provenance: ['main_content'] }),
      observation({ id: 'in-main-link', family: 'internal_link_relationships', provenance: ['main_content'] }),
      observation({ id: 'path-context', family: 'url_path_structure', provenance: ['main_content'] }),
    ];
    const result = assessIeaPageRoleCandidates({
      bundle: bundle([candidate('product_detail', evidence)]),
      scoringPolicyVersion: 'test-policy.v1',
      scoredCandidates: scores('product_detail', [
        { deduplicationKey: 'main-heading', contribution: 25 },
        { deduplicationKey: 'visible-product-fact', contribution: 20 },
        { deduplicationKey: 'breadcrumb', contribution: 10 },
        { deduplicationKey: 'in-main-link', contribution: 10 },
        { deduplicationKey: 'path-context', contribution: 5 },
      ]),
    });

    expect(result.candidates[0]?.independentEvidenceGroups).toEqual(['visible_main_content']);
    expect(result.selectedRole).toBe('unknown');
    expect(result.abstentionReason).toBe('insufficient_independent_families');
  });

  it('abstains when the leading candidate does not have a 12-point normalized lead', () => {
    const product = independentlySupportedProduct();
    const articleEvidence = [
      observation({ id: 'article-schema', family: 'structured_semantic_data', provenance: ['json_ld'] }),
      observation({ id: 'article-fact', family: 'role_specific_content_facts', provenance: ['json_ld'] }),
      observation({ id: 'article-heading', family: 'main_content_semantics', provenance: ['main_content'] }),
    ];
    const result = assessIeaPageRoleCandidates({
      bundle: bundle([
        product.candidate,
        candidate('article', articleEvidence),
      ]),
      scoringPolicyVersion: 'test-policy.v1',
      scoredCandidates: [
        {
          role: 'product_detail',
          evidence: [
            { deduplicationKey: 'schema-product', contribution: 20 },
            { deduplicationKey: 'product-name', contribution: 20 },
            { deduplicationKey: 'main-heading', contribution: 20 },
          ],
        },
        { role: 'article', evidence: [
          { deduplicationKey: 'article-schema', contribution: 20 },
          { deduplicationKey: 'article-fact', contribution: 20 },
          { deduplicationKey: 'article-heading', contribution: 15 },
        ] },
      ],
    });

    expect(result.candidates[0]?.normalizedScore).toBe(67);
    expect(result.candidates[1]?.normalizedScore).toBe(61);
    expect(result.selectedRole).toBe('unknown');
    expect(result.abstentionReason).toBe('candidate_margin_too_small');
  });

  it('blocks selection when an unresolved structural contradiction remains', () => {
    const { candidate: product } = independentlySupportedProduct();
    const result = assessIeaPageRoleCandidates({
      bundle: bundle([product], {
        unresolvedStructuralConflicts: [{
          signalId: 'primary_entity_type_conflict',
          factKey: 'page:primary_entity_type_conflict',
          sourceObservationId: 'obs-1',
          sourceUrl: 'https://example.com/page',
          explanation: 'Conflicting primary types.',
        }],
      }),
      scoringPolicyVersion: 'test-policy.v1',
      scoredCandidates: scores('product_detail', [
        { deduplicationKey: 'schema-product', contribution: 20 },
        { deduplicationKey: 'product-name', contribution: 20 },
        { deduplicationKey: 'main-heading', contribution: 20 },
      ]),
    });

    expect(result.selectedRole).toBe('unknown');
    expect(result.abstentionReason).toBe('unresolved_contradiction');
  });

  it('abstains when any extraction dimension is incomplete or unknown', () => {
    const { candidate: product } = independentlySupportedProduct();
    const result = assessIeaPageRoleCandidates({
      bundle: bundle([product], {
        completeness: { document: 'complete', structuredData: 'complete', mainContent: 'partial' },
      }),
      scoringPolicyVersion: 'test-policy.v1',
      scoredCandidates: scores('product_detail', [
        { deduplicationKey: 'schema-product', contribution: 20 },
        { deduplicationKey: 'product-name', contribution: 20 },
        { deduplicationKey: 'main-heading', contribution: 20 },
      ]),
    });

    expect(result.selectedRole).toBe('unknown');
    expect(result.abstentionReason).toBe('incomplete_evidence');
  });

  it('applies family-scoped penalties once and exposes them in the assessment', () => {
    const { candidate: product } = independentlySupportedProduct();
    const conflict = observation({
      id: 'offer-price-conflict',
      family: 'role_specific_content_facts',
      polarity: 'contradicts',
      contradictionKey: 'page:offer_price',
      provenance: ['json_ld'],
    });
    const withConflict = candidate('product_detail', [...product.evidence, conflict]);
    const result = assessIeaPageRoleCandidates({
      bundle: bundle([withConflict]),
      scoringPolicyVersion: 'test-policy.v1',
      scoredCandidates: scores('product_detail', [
        { deduplicationKey: 'schema-product', contribution: 20 },
        { deduplicationKey: 'product-name', contribution: 20 },
        { deduplicationKey: 'main-heading', contribution: 20 },
        { deduplicationKey: 'offer-price-conflict', contribution: 0, penalty: 5 },
      ]),
    });

    expect(result.candidates[0]?.rawScore).toBe(55);
    expect(result.candidates[0]?.evidence.find((item) => item.signalId === 'offer-price-conflict'))
      .toMatchObject({ contribution: 0, penalty: 5, contradictionKey: 'page:offer_price' });
  });

  it('rejects family-cap overflow, duplicate fact contributions and missing evidence assignments', () => {
    const overCapEvidence = [
      observation({ id: 'main-1', family: 'main_content_semantics', provenance: ['main_content'], factKey: 'fact:one' }),
      observation({ id: 'main-2', family: 'main_content_semantics', provenance: ['main_content'], factKey: 'fact:two' }),
    ];
    const duplicateFactEvidence = [
      observation({ id: 'main-1', family: 'main_content_semantics', provenance: ['main_content'], factKey: 'fact:one' }),
      observation({ id: 'main-2', family: 'main_content_semantics', provenance: ['main_content'], factKey: 'fact:one' }),
    ];
    const page = bundle([candidate('product_detail', overCapEvidence)]);

    expect(() => assessIeaPageRoleCandidates({
      bundle: page,
      scoringPolicyVersion: 'test-policy.v1',
      scoredCandidates: scores('product_detail', [
        { deduplicationKey: 'main-1', contribution: 20 },
        { deduplicationKey: 'main-2', contribution: 10 },
      ]),
    })).toThrow(/family cap/);

    expect(() => assessIeaPageRoleCandidates({
      bundle: bundle([candidate('product_detail', duplicateFactEvidence)]),
      scoringPolicyVersion: 'test-policy.v1',
      scoredCandidates: scores('product_detail', [
        { deduplicationKey: 'main-1', contribution: 10 },
        { deduplicationKey: 'main-2', contribution: 10 },
      ]),
    })).toThrow(/cannot contribute more than once/);

    expect(() => assessIeaPageRoleCandidates({
      bundle: page,
      scoringPolicyVersion: 'test-policy.v1',
      scoredCandidates: scores('product_detail', [
        { deduplicationKey: 'main-1', contribution: 10 },
      ]),
    })).toThrow(/exactly one contribution record/);
  });

  it('rejects inconsistent score, contradiction and abstention states at the shared schema boundary', () => {
    const { candidate: product } = independentlySupportedProduct();
    const result = assessIeaPageRoleCandidates({
      bundle: bundle([product]),
      scoringPolicyVersion: 'test-policy.v1',
      scoredCandidates: scores('product_detail', [
        { deduplicationKey: 'schema-product', contribution: 20 },
        { deduplicationKey: 'product-name', contribution: 20 },
        { deduplicationKey: 'main-heading', contribution: 20 },
      ]),
    });
    const scoredCandidate = result.candidates[0]!;
    const evidence = scoredCandidate.evidence[0]!;

    expect(ieaRoleCandidateSchema.safeParse({
      ...scoredCandidate,
      normalizedScore: 99,
    }).success).toBe(false);
    expect(ieaRoleEvidenceSchema.safeParse({
      ...evidence,
      polarity: 'contradicts',
      contribution: 1,
    }).success).toBe(false);
    expect(ieaRoleEvidenceSchema.safeParse({
      ...evidence,
      polarity: 'supports',
      penalty: 1,
    }).success).toBe(false);
    expect(ieaPageRoleAssessmentSchema.safeParse({
      ...result,
      selectedRole: 'unknown',
      abstentionReason: 'below_selection_threshold',
      hardGatesPassed: true,
    }).success).toBe(false);
  });

  it('does not select other until its separate qualification contract exists', () => {
    const { evidence } = independentlySupportedProduct();
    const other = candidate('other', evidence);
    const result = assessIeaPageRoleCandidates({
      bundle: bundle([other]),
      scoringPolicyVersion: 'test-policy.v1',
      scoredCandidates: scores('other', [
        { deduplicationKey: 'schema-product', contribution: 20 },
        { deduplicationKey: 'product-name', contribution: 20 },
        { deduplicationKey: 'main-heading', contribution: 20 },
      ]),
    });

    expect(result.candidates[0]?.normalizedScore).toBe(67);
    expect(result.selectedRole).toBe('unknown');
    expect(result.confidence).toBe('unsupported');
    expect(result.abstentionReason).toBe('other_requires_qualification');
    expect(result.hardGatesPassed).toBe(false);
  });

  it('keeps an empty or unsupported assessment as explicit unknown', () => {
    const result = assessIeaPageRoleCandidates({
      bundle: bundle([]),
      scoringPolicyVersion: 'test-policy.v1',
      scoredCandidates: [],
    });

    expect(result.selectedRole).toBe('unknown');
    expect(result.normalizedScore).toBe(0);
    expect(result.confidence).toBe('unsupported');
    expect(result.abstentionReason).toBe('no_supported_candidate');
  });
});
