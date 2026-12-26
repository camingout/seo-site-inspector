import type { IeaPageRoleAssessment } from '@seo-inspector/shared';
import { assessIeaPageRoleCandidates } from './page-role-assessor.js';
import { assessIeaPageRoleEvidence, type IeaPageRoleEvidenceBundle } from './page-role-evidence.js';
import { IEA_PAGE_ROLE_SCORING_POLICY_VERSION, scoreIeaPageRoleEvidence } from './page-role-scoring-policy.js';
import type { IeaExtractedPageSnapshot } from './snapshot-extractor.js';

export interface AssessIeaPageRoleSnapshotInput {
  observationId: string;
  htmlLang: string | null;
  snapshot: IeaExtractedPageSnapshot;
}

export interface IeaPageRoleRuntimeEvaluation {
  mode: 'shadow';
  policyVersion: typeof IEA_PAGE_ROLE_SCORING_POLICY_VERSION;
  evidenceBundle: IeaPageRoleEvidenceBundle;
  scoredCandidates: ReturnType<typeof scoreIeaPageRoleEvidence>;
  assessment: IeaPageRoleAssessment;
}

/**
 * Runs the complete page-role evidence and scoring pipeline without changing
 * the active audit result. The shadow result is returned to its caller and is
 * not persisted, reported, or used by Health Score.
 */
export function assessIeaPageRoleSnapshot(
  input: AssessIeaPageRoleSnapshotInput,
): IeaPageRoleRuntimeEvaluation {
  const evidenceBundle = assessIeaPageRoleEvidence(input);
  const scoredCandidates = scoreIeaPageRoleEvidence(evidenceBundle);
  const assessment = assessIeaPageRoleCandidates({
    bundle: evidenceBundle,
    scoringPolicyVersion: IEA_PAGE_ROLE_SCORING_POLICY_VERSION,
    scoredCandidates,
  });

  return {
    mode: 'shadow',
    policyVersion: IEA_PAGE_ROLE_SCORING_POLICY_VERSION,
    evidenceBundle,
    scoredCandidates,
    assessment,
  };
}
