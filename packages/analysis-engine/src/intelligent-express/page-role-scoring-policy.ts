import type { IeaEvidenceFamily } from '@seo-inspector/shared';
import type { IeaPageRoleEvidenceBundle } from './page-role-evidence.js';
import type { IeaPageRoleScoringInput } from './page-role-assessor.js';

/**
 * Versioned, conservative page-role scoring policy.
 *
 * The family budgets are the already-approved caps enforced by the shared
 * assessor. A family earns its budget once when it has at least one positive,
 * attributable observation; additional observations in that family do not
 * create extra votes. Context families can add ranking context but cannot pass
 * the qualifying-family gate. Contradictions are not numerically discounted:
 * the currently extracted primary-entity contradiction is a hard abstention
 * gate, and no other contradiction class is yet sufficiently represented by
 * executable fixtures to justify a penalty.
 */
export const IEA_PAGE_ROLE_SCORING_POLICY_VERSION = '2026-12-26.family-budget.v3';

const FAMILY_BUDGETS: Readonly<Record<IeaEvidenceFamily, number>> = {
  structured_semantic_data: 20,
  main_content_semantics: 25,
  role_specific_content_facts: 20,
  breadcrumb_hierarchy_context: 5,
  internal_link_relationships: 10,
  url_path_structure: 5,
};

/**
 * Convert the evidence bundle into the complete scoring input required by the
 * shared assessor. The deterministic representative observation is selected
 * by stable signal/fact identity, never by extraction order.
 */
export function scoreIeaPageRoleEvidence(
  bundle: IeaPageRoleEvidenceBundle,
): IeaPageRoleScoringInput[] {
  return bundle.candidates.map((candidate) => {
    const representatives = new Map<IeaEvidenceFamily, string>();
    const ordered = [...candidate.evidence].sort((left, right) =>
      left.family.localeCompare(right.family)
      || left.signalId.localeCompare(right.signalId)
      || (left.factKey ?? '').localeCompare(right.factKey ?? '')
      || left.deduplicationKey.localeCompare(right.deduplicationKey),
    );

    for (const observation of ordered) {
      if (observation.polarity !== 'supports' || representatives.has(observation.family)) continue;
      representatives.set(observation.family, observation.deduplicationKey);
    }

    return {
      role: candidate.role,
      evidence: candidate.evidence.map((observation) => ({
        deduplicationKey: observation.deduplicationKey,
        contribution: representatives.get(observation.family) === observation.deduplicationKey
          ? candidate.role === 'category_listing'
            && observation.family === 'role_specific_content_facts'
            && observation.provenance?.includes('dom_structure')
            ? 25
            : FAMILY_BUDGETS[observation.family]
          : 0,
      })),
    };
  });
}
