import { describe, expect, it } from 'vitest';
import { classifierCalibrationFixtures } from './classifier-calibration-fixtures.js';
import { getIeaFactOwnership } from './fact-identity.js';
import type { IeaEvidenceFamily } from '@seo-inspector/shared';
import type {
  IeaPageRoleEvidenceBundle,
  IeaPageRoleEvidenceCandidate,
  IeaPageRoleEvidenceObservation,
} from './page-role-evidence.js';
import { assessIeaPageRoleCandidates } from './page-role-assessor.js';
import {
  IEA_PAGE_ROLE_SCORING_POLICY_VERSION,
  scoreIeaPageRoleEvidence,
} from './page-role-scoring-policy.js';

function makeObservation(
  id: string,
  family: IeaEvidenceFamily,
  provenance: NonNullable<IeaPageRoleEvidenceObservation['provenance']>,
): IeaPageRoleEvidenceObservation {
  return {
    id,
    family,
    signalId: id,
    polarity: 'supports',
    sourceObservationId: 'snapshot-1',
    sourceUrl: 'https://example.test/page',
    explanation: id,
    provenance,
    deduplicationKey: id,
    factKey: `[${family},${id}]`,
  };
}

function makeCandidate(
  role: IeaPageRoleEvidenceCandidate['role'],
  includeRoleFact = true,
): IeaPageRoleEvidenceCandidate {
  const evidence = [
    makeObservation('schema-primary-type', 'structured_semantic_data', ['json_ld']),
    makeObservation('main-heading', 'main_content_semantics', ['main_content']),
    ...(includeRoleFact
      ? [makeObservation('role-specific-fact', 'role_specific_content_facts', ['json_ld'])]
      : []),
  ];
  return {
    role,
    structuralHint: true,
    evidence,
    evidenceFamilies: [...new Set(evidence.map((item) => item.family))].sort(),
  };
}

function makeBundle(candidates: IeaPageRoleEvidenceCandidate[]): IeaPageRoleEvidenceBundle {
  return {
    pageUrl: 'https://example.test/page',
    layer: 'combined_page_role_evidence_v1',
    structuralStatus: 'hints_available',
    textDisposition: 'signals_available',
    completeness: { document: 'complete', structuredData: 'complete', mainContent: 'complete' },
    candidates,
    contextualSignals: [],
    unresolvedStructuralConflicts: [],
    crossLayerDisagreements: [],
    requiresCalibratedSharedAssessment: true,
  };
}

describe('fixture-backed IEA page-role scoring policy', () => {
  it.each([
    ['site-clean-ecommerce', 'product-a', 'product_detail'],
    ['site-clean-blog-media', 'article-a', 'article'],
    ['site-clean-service', 'service-a', 'service_detail'],
  ] as const)(
    'selects the grounded %s/%s role only with all three qualifying families and independent sources',
    (fixtureId, pageId, role) => {
      const fixture = classifierCalibrationFixtures.find((item) => item.id === fixtureId);
      const page = fixture?.pages.find((item) => item.id === pageId);
      expect(page?.expectedRole).toBe(role);
      expect(page?.extraction).toBe('complete');
      const fixtureFamilies = new Set((page?.factExamples ?? [])
        .map((fact) => getIeaFactOwnership(fact.predicate))
        .filter((family) => family !== null && family !== 'inactive'));
      expect(fixtureFamilies).toEqual(new Set([
        'structured_semantic_data',
        'main_content_semantics',
        'role_specific_content_facts',
      ]));
      const evidenceBundle = makeBundle([makeCandidate(role)]);
      const scoredCandidates = scoreIeaPageRoleEvidence(evidenceBundle);
      const result = assessIeaPageRoleCandidates({
        bundle: evidenceBundle,
        scoringPolicyVersion: IEA_PAGE_ROLE_SCORING_POLICY_VERSION,
        scoredCandidates,
      });

      expect(result.selectedRole).toBe(role);
      const assessedCandidate = result.candidates.find((candidate) => candidate.role === role);
      expect(assessedCandidate?.rawScore).toBe(65);
      expect(assessedCandidate?.normalizedScore).toBe(72);
      expect(assessedCandidate?.confidence).toBe('medium');
      expect(result.hardGatesPassed).toBe(true);
      expect(assessedCandidate?.independentEvidenceGroups).toEqual([
        'structured_markup',
        'visible_main_content',
      ]);
    },
  );

  it('does not let repeated observations in one family multiply its budget', () => {
    const candidate = makeCandidate('product_detail');
    candidate.evidence.push(
      makeObservation('second-heading', 'main_content_semantics', ['main_content']),
      makeObservation('third-heading', 'main_content_semantics', ['main_content']),
    );
    const evidenceBundle = makeBundle([candidate]);
    const scored = scoreIeaPageRoleEvidence(evidenceBundle)[0]!;

    expect(scored.evidence.filter((item) => item.contribution > 0)).toHaveLength(3);
    expect(scored.evidence.filter((item) => item.deduplicationKey === 'main-heading')[0]?.contribution).toBe(25);
    expect(scored.evidence.find((item) => item.deduplicationKey === 'second-heading')?.contribution).toBe(0);
    expect(scored.evidence.find((item) => item.deduplicationKey === 'third-heading')?.contribution).toBe(0);
  });

  it('does not qualify a page using only one structured source plus contextual URL evidence', () => {
    const candidate = makeCandidate('product_detail', false);
    candidate.evidence = [
      makeObservation('schema-primary-type', 'structured_semantic_data', ['json_ld']),
      makeObservation('url-directory', 'url_path_structure', []),
    ];
    const evidenceBundle = makeBundle([candidate]);
    const result = assessIeaPageRoleCandidates({
      bundle: evidenceBundle,
      scoringPolicyVersion: IEA_PAGE_ROLE_SCORING_POLICY_VERSION,
      scoredCandidates: scoreIeaPageRoleEvidence(evidenceBundle),
    });

    expect(result.selectedRole).toBe('unknown');
    expect(result.abstentionReason).toBe('below_selection_threshold');
  });

  it('abstains when two roles receive equally strong fixture-backed evidence', () => {
    const evidenceBundle = makeBundle([
      makeCandidate('product_detail'),
      makeCandidate('service_detail'),
    ]);
    const result = assessIeaPageRoleCandidates({
      bundle: evidenceBundle,
      scoringPolicyVersion: IEA_PAGE_ROLE_SCORING_POLICY_VERSION,
      scoredCandidates: scoreIeaPageRoleEvidence(evidenceBundle),
    });

    expect(result.selectedRole).toBe('unknown');
    expect(result.abstentionReason).toBe('candidate_margin_too_small');
  });

  it('does not assign positive points to contradictory observations', () => {
    const candidate = makeCandidate('product_detail');
    candidate.evidence.push({
      ...makeObservation('conflicting-type', 'structured_semantic_data', ['json_ld']),
      polarity: 'contradicts',
      contradictionKey: 'primary-type',
    });
    const evidenceBundle = makeBundle([candidate]);
    const scored = scoreIeaPageRoleEvidence(evidenceBundle)[0]!;

    expect(scored.evidence.find((item) => item.deduplicationKey === 'conflicting-type')?.contribution).toBe(0);
  });
});
