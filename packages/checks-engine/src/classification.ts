import type { CheckResult, CheckResultClassification } from './types.js';

export type {
  CheckConfidence,
  CheckResultClass,
  CheckVisibility,
} from './types.js';

export type ClassifiedCheckResult = CheckResult & CheckResultClassification;
export type CheckClassificationInput = Pick<CheckResult, 'status' | 'severity'> & {
  classification?: Partial<CheckResultClassification>;
};

/**
 * Applies the shared, conservative presentation policy to a check result.
 * Explicit classification metadata always wins; legacy severity/status are
 * used only as a compatibility fallback while checks migrate to the contract.
 */
export function classifyCheckResult(
  result: CheckClassificationInput,
): CheckResultClassification {
  const explicit = result.classification;
  let fallback: CheckResultClassification;

  if (result.status === 'insufficient_data') {
    fallback = {
      resultClass: 'coverage_note',
      confidence: 'low',
      visibility: 'details',
      guidance: { source: 'internal' },
    };
  } else if (result.status === 'skipped' || result.status === 'passed') {
    fallback = {
      resultClass: 'information',
      confidence: result.status === 'passed' ? 'high' : 'low',
      visibility: 'hidden',
      guidance: { source: 'internal' },
    };
  } else if (result.severity === 'critical') {
    fallback = {
      resultClass: 'critical_problem',
      confidence: 'high',
      visibility: 'main',
      guidance: { source: 'internal' },
    };
  } else if (result.severity === 'error') {
    fallback = {
      resultClass: 'serious_problem',
      confidence: 'high',
      visibility: 'details',
      guidance: { source: 'internal' },
    };
  } else if (result.severity === 'recommendation') {
    fallback = {
      resultClass: 'recommendation',
      confidence: 'medium',
      visibility: 'details',
      guidance: { source: 'internal' },
    };
  } else {
    fallback = {
      resultClass: 'heuristic_signal',
      confidence: 'medium',
      visibility: 'details',
      guidance: { source: 'internal' },
    };
  }

  const canOverride = result.status === 'failed';
  return {
    resultClass: canOverride ? explicit?.resultClass ?? fallback.resultClass : fallback.resultClass,
    confidence: canOverride ? explicit?.confidence ?? fallback.confidence : fallback.confidence,
    visibility: canOverride ? explicit?.visibility ?? fallback.visibility : fallback.visibility,
    guidance: canOverride ? explicit?.guidance ?? fallback.guidance : fallback.guidance,
  };
}
