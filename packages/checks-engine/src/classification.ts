import type { CheckResult, CheckResultClassification } from './types.js';

export type {
  CheckConfidence,
  CheckResultClass,
  CheckVisibility,
} from './types.js';

export type ClassifiedCheckResult = CheckResult & CheckResultClassification;

/**
 * Applies the shared, conservative presentation policy to a check result.
 * Explicit classification metadata always wins; legacy severity/status are
 * used only as a compatibility fallback while checks migrate to the contract.
 */
export function classifyCheckResult(result: CheckResult): ClassifiedCheckResult {
  const explicit = result.classification;
  const fallback: CheckResultClassification = result.status === 'insufficient_data'
    ? {
        resultClass: 'coverage_note',
        confidence: 'low',
        visibility: 'details',
        guidance: { source: 'internal' },
      }
    : result.status === 'skipped'
      ? {
          resultClass: 'information',
          confidence: 'low',
          visibility: 'hidden',
          guidance: { source: 'internal' },
        }
      : result.status === 'passed'
        ? {
            resultClass: 'information',
            confidence: 'high',
            visibility: 'hidden',
            guidance: { source: 'internal' },
          }
        : result.severity === 'critical'
          ? {
              resultClass: 'critical_problem',
              confidence: 'high',
              visibility: 'main',
              guidance: { source: 'internal' },
            }
          : result.severity === 'error'
            ? {
                resultClass: 'serious_problem',
                confidence: 'high',
                visibility: 'details',
                guidance: { source: 'internal' },
              }
            : result.severity === 'recommendation'
              ? {
                  resultClass: 'recommendation',
                  confidence: 'medium',
                  visibility: 'details',
                  guidance: { source: 'internal' },
                }
              : {
                  resultClass: 'heuristic_signal',
                  confidence: 'medium',
                  visibility: 'details',
                  guidance: { source: 'internal' },
                };

  return {
    ...result,
    resultClass: explicit?.resultClass ?? fallback.resultClass,
    confidence: explicit?.confidence ?? fallback.confidence,
    visibility: explicit?.visibility ?? fallback.visibility,
    guidance: explicit?.guidance ?? fallback.guidance,
  };
}
