import {
  ieaPageRoleAssessmentSchema,
  type IeaConfidenceBand,
  type IeaEvidenceFamily,
  type IeaPageRole,
  type IeaPageRoleAssessment,
  type IeaRoleEvidence,
} from '@seo-inspector/shared';
import { getIeaEvidenceIndependenceGroups, isIeaQualifyingEvidenceFamily } from './fact-identity.js';
import type {
  IeaPageRoleEvidenceBundle,
  IeaPageRoleEvidenceCandidate,
  IeaPageRoleEvidenceObservation,
} from './page-role-evidence.js';

const SELECTION_THRESHOLD = 65;
const REQUIRED_CANDIDATE_LEAD = 12;

const FAMILY_CAPS: Readonly<Record<IeaEvidenceFamily, number>> = {
  structured_semantic_data: 20,
  main_content_semantics: 25,
  role_specific_content_facts: 20,
  breadcrumb_hierarchy_context: 10,
  internal_link_relationships: 10,
  url_path_structure: 5,
};

export interface IeaPageRoleEvidenceContribution {
  /** Stable key of exactly one observation in the evidence bundle. */
  deduplicationKey: string;
  /** Positive contribution assigned by the separately calibrated scoring ruleset. */
  contribution: number;
  /** Family-scoped contradiction penalty assigned by the scoring ruleset. */
  penalty?: number;
}

export interface IeaPageRoleScoringInput {
  role: IeaPageRoleEvidenceCandidate['role'];
  evidence: IeaPageRoleEvidenceContribution[];
}

/**
 * The assessor owns score aggregation and selection gates, but deliberately
 * does not invent per-signal weights. Contributions must come from a
 * separately versioned, fixture-calibrated scoring policy.
 */
export function assessIeaPageRoleCandidates(input: {
  bundle: IeaPageRoleEvidenceBundle;
  scoringPolicyVersion: string;
  scoredCandidates: IeaPageRoleScoringInput[];
}): IeaPageRoleAssessment {
  const { bundle } = input;
  if (new Set(input.scoredCandidates.map((candidate) => candidate.role)).size
    !== input.scoredCandidates.length) {
    throw new Error('A role may appear only once in the scoring input.');
  }

  const bundleCandidates = new Map(bundle.candidates.map((candidate) => [candidate.role, candidate]));
  if (input.scoredCandidates.length !== bundle.candidates.length
    || input.scoredCandidates.some((candidate) => !bundleCandidates.has(candidate.role))) {
    throw new Error('Scoring input must cover every evidence candidate exactly once.');
  }

  const candidates = input.scoredCandidates.map((scored) => {
    const candidate = bundleCandidates.get(scored.role)!;
    return scoreCandidate(candidate, scored);
  }).sort((left, right) =>
    right.normalizedScore - left.normalizedScore || left.role.localeCompare(right.role),
  );

  const leader = candidates[0];
  const runnerUp = candidates[1];
  const normalizedScore = leader?.normalizedScore ?? 0;
  const leaderSource = leader && leader.role !== 'other'
    ? {
        bundleCandidate: bundleCandidates.get(leader.role)!,
        scoredCandidate: input.scoredCandidates.find((candidate) => candidate.role === leader.role)!,
      }
    : null;
  const independentGroups = leaderSource
    ? getIndependentGroups(leaderSource.bundleCandidate, leaderSource.scoredCandidate)
    : [];
  const hasQualifyingFamily = leaderSource
    ? leaderSource.bundleCandidate.evidence.some((observation) => {
        const contribution = leaderSource.scoredCandidate.evidence
          .find((item) => item.deduplicationKey === observation.deduplicationKey);
        return (contribution?.contribution ?? 0) > 0 && isIeaQualifyingEvidenceFamily(observation.family);
      })
    : false;
  const complete = leaderSource?.bundleCandidate.role === 'category_listing'
    ? bundle.completeness.document === 'complete'
      && bundle.completeness.structuredData === 'complete'
      && bundle.listingEvidenceCompleteness === 'complete'
    : Object.values(bundle.completeness).every((state) => state === 'complete');
  const margin = leader ? leader.normalizedScore - (runnerUp?.normalizedScore ?? 0) : 0;

  let abstentionReason: IeaPageRoleAssessment['abstentionReason'] = null;
  if (bundle.unresolvedStructuralConflicts.length > 0) {
    abstentionReason = 'unresolved_contradiction';
  } else if (!complete) {
    abstentionReason = 'incomplete_evidence';
  } else if (!leader) {
    abstentionReason = 'no_supported_candidate';
  } else if (leader.normalizedScore < SELECTION_THRESHOLD) {
    abstentionReason = 'below_selection_threshold';
  } else if (independentGroups.length < 2 || !hasQualifyingFamily) {
    abstentionReason = 'insufficient_independent_families';
  } else if (margin < REQUIRED_CANDIDATE_LEAD) {
    abstentionReason = 'candidate_margin_too_small';
  }

  const selectedRole: IeaPageRole = abstentionReason === null && leader
    ? leader.role
    : 'unknown';
  // A high candidate score is not classification confidence when any hard gate fails.
  const confidence = selectedRole === 'unknown' ? 'unsupported' : confidenceFor(normalizedScore);

  return ieaPageRoleAssessmentSchema.parse({
    pageUrl: bundle.pageUrl,
    scoringPolicyVersion: input.scoringPolicyVersion,
    selectedRole,
    confidence,
    normalizedScore,
    candidates,
    abstentionReason,
    hardGatesPassed: selectedRole !== 'unknown',
  });
}

function scoreCandidate(
  candidate: IeaPageRoleEvidenceCandidate,
  scored: IeaPageRoleScoringInput,
): IeaPageRoleAssessment['candidates'][number] {
  const evidenceByKey = new Map(candidate.evidence.map((item) => [item.deduplicationKey, item]));
  const contributions = new Map<string, IeaPageRoleEvidenceContribution>();
  for (const item of scored.evidence) {
    if (!evidenceByKey.has(item.deduplicationKey)) {
      throw new Error(`Unknown evidence contribution key: ${item.deduplicationKey}`);
    }
    if (contributions.has(item.deduplicationKey)) {
      throw new Error(`Duplicate evidence contribution key: ${item.deduplicationKey}`);
    }
    if (!Number.isInteger(item.contribution) || item.contribution < 0 || item.contribution > 25) {
      throw new Error('Evidence contributions must be integers between 0 and 25.');
    }
    const penalty = item.penalty ?? 0;
    if (evidenceByKey.get(item.deduplicationKey)!.polarity === 'contradicts' && item.contribution > 0) {
      throw new Error('Contradicting observations cannot add positive contributions.');
    }
    if (evidenceByKey.get(item.deduplicationKey)!.polarity === 'supports' && penalty > 0) {
      throw new Error('Contradiction penalties require a contradicting observation.');
    }
    if (!Number.isInteger(penalty) || penalty < 0 || penalty > 25) {
      throw new Error('Evidence penalties must be integers between 0 and 25.');
    }
    contributions.set(item.deduplicationKey, item);
  }
  if (contributions.size !== candidate.evidence.length) {
    throw new Error('Every evidence observation must have exactly one contribution record.');
  }

  const familyTotals = new Map<IeaEvidenceFamily, { positive: number; penalty: number }>();
  const factOwners = new Map<string, string>();
  const penalizedContradictions = new Set<string>();
  const evidence: IeaRoleEvidence[] = candidate.evidence.map((observation) => {
    const item = contributions.get(observation.deduplicationKey)!;
    const totals = familyTotals.get(observation.family) ?? { positive: 0, penalty: 0 };
    totals.positive += item.contribution;
    totals.penalty += item.penalty ?? 0;
    familyTotals.set(observation.family, totals);

    if ((item.penalty ?? 0) > 0) {
      if (!observation.contradictionKey) {
        throw new Error('A contradiction penalty requires a stable contradiction key.');
      }
      if (penalizedContradictions.has(observation.contradictionKey)) {
        throw new Error(`A contradiction may be penalized only once: ${observation.contradictionKey}`);
      }
      penalizedContradictions.add(observation.contradictionKey);
    }

    if (observation.factKey && item.contribution > 0) {
      const existingOwner = factOwners.get(observation.factKey);
      if (existingOwner && existingOwner !== observation.deduplicationKey) {
        throw new Error(`A normalized fact cannot contribute more than once: ${observation.factKey}`);
      }
      factOwners.set(observation.factKey, observation.deduplicationKey);
    }

    return {
      family: observation.family,
      signalId: observation.signalId,
      polarity: observation.polarity,
      contribution: item.contribution,
      ...(item.penalty ? { penalty: item.penalty } : {}),
      sourceObservationId: observation.sourceObservationId,
      sourceUrl: observation.sourceUrl,
      explanation: observation.explanation,
      ...(observation.factKey ? { factKey: observation.factKey } : {}),
      ...(observation.contradictionKey ? { contradictionKey: observation.contradictionKey } : {}),
      ...(observation.provenance?.length ? { provenance: observation.provenance } : {}),
    };
  });

  let rawScore = 0;
  for (const [family, totals] of familyTotals) {
    if (totals.positive > FAMILY_CAPS[family]) {
      throw new Error(`Evidence contributions exceed the ${family} family cap.`);
    }
    if (totals.penalty > totals.positive) {
      throw new Error(`Contradiction penalties exceed positive evidence in ${family}.`);
    }
    rawScore += totals.positive - totals.penalty;
  }
  if (rawScore > 90) {
    throw new Error('The active page-role raw score cannot exceed 90.');
  }

  const normalizedScore = Math.round((rawScore / 90) * 100);
  const evidenceFamilies = [...new Set(candidate.evidence
    .filter((item) => {
      const contribution = contributions.get(item.deduplicationKey)!;
      return contribution.contribution > 0 || (contribution.penalty ?? 0) > 0;
    })
    .map((item) => item.family))].sort();

  return {
    role: candidate.role,
    rawScore,
    normalizedScore,
    confidence: confidenceFor(normalizedScore),
    evidenceFamilies,
    independentEvidenceGroups: getIndependentGroups(candidate, scored),
    evidence: evidence.sort((left, right) =>
      left.family.localeCompare(right.family)
      || left.signalId.localeCompare(right.signalId)
      || (left.factKey ?? '').localeCompare(right.factKey ?? ''),
    ),
  };
}

function getIndependentGroups(
  candidate: IeaPageRoleEvidenceCandidate,
  scored: IeaPageRoleScoringInput,
): string[] {
  const contributions = new Map(scored.evidence.map((item) => [item.deduplicationKey, item.contribution]));
  const groups = new Set<string>();
  for (const observation of candidate.evidence) {
    if ((contributions.get(observation.deduplicationKey) ?? 0) <= 0) continue;
    for (const group of getIeaEvidenceIndependenceGroups(observation.family, observation.provenance ?? [])) {
      groups.add(group);
    }
  }
  return [...groups].sort();
}

function confidenceFor(score: number): IeaConfidenceBand {
  if (score >= 80) return 'high';
  if (score >= 65) return 'medium';
  if (score >= 50) return 'low';
  return 'unsupported';
}
