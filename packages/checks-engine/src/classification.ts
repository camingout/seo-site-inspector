import type { CheckResult, CheckResultClassification } from './types.js';

export type { CheckConfidence, CheckResultClass, CheckVisibility } from './types.js';

export type ClassifiedCheckResult = CheckResult & CheckResultClassification;
export type CheckClassificationInput = Pick<CheckResult, 'status' | 'severity'> & {
  check?: string;
  evidence?: Record<string, unknown>;
  classification?: Partial<CheckResultClassification>;
};

/**
 * Explicit presentation policy for registered page checks.
 * Classes describe the nature of a finding, not its Health Score weight.
 */
const CHECK_CLASSIFICATIONS: Record<string, CheckResultClassification> = {
  missing_title: {
    resultClass: 'serious_problem',
    confidence: 'high',
    visibility: 'details',
    guidance: { source: 'google', reference: 'Search Central: title links' },
  },
  missing_meta_description: {
    resultClass: 'recommendation',
    confidence: 'medium',
    visibility: 'details',
    guidance: { source: 'google', reference: 'Search Central: snippets' },
  },
  title_quality: {
    resultClass: 'heuristic_signal',
    confidence: 'low',
    visibility: 'details',
    guidance: { source: 'internal' },
  },
  meta_description_quality: {
    resultClass: 'heuristic_signal',
    confidence: 'low',
    visibility: 'details',
    guidance: { source: 'internal' },
  },
  missing_h1: {
    resultClass: 'recommendation',
    confidence: 'medium',
    visibility: 'details',
    guidance: { source: 'web_standard' },
  },
  multiple_h1: {
    resultClass: 'heuristic_signal',
    confidence: 'low',
    visibility: 'details',
    guidance: { source: 'web_standard' },
  },
  missing_canonical: {
    resultClass: 'recommendation',
    confidence: 'medium',
    visibility: 'details',
    guidance: { source: 'google', reference: 'Search Central: canonical URLs' },
  },
  images_missing_alt: {
    resultClass: 'recommendation',
    confidence: 'medium',
    visibility: 'details',
    guidance: { source: 'google', reference: 'Search Central: image SEO' },
  },
  html_extraction_incomplete: {
    resultClass: 'coverage_note',
    confidence: 'low',
    visibility: 'details',
    guidance: { source: 'internal' },
  },
  duplicate_title: {
    resultClass: 'recommendation',
    confidence: 'medium',
    visibility: 'details',
    guidance: { source: 'web_standard' },
  },
  duplicate_meta_description: {
    resultClass: 'heuristic_signal',
    confidence: 'low',
    visibility: 'details',
    guidance: { source: 'internal' },
  },
  duplicate_canonical: {
    resultClass: 'serious_problem',
    confidence: 'high',
    visibility: 'details',
    guidance: { source: 'google', reference: 'Search Central: canonical URLs' },
  },
  duplicate_ids: {
    resultClass: 'recommendation',
    confidence: 'medium',
    visibility: 'details',
    guidance: { source: 'web_standard' },
  },
  heading_hierarchy: {
    resultClass: 'heuristic_signal',
    confidence: 'low',
    visibility: 'details',
    guidance: { source: 'web_standard' },
  },
  semantic_structure: {
    resultClass: 'heuristic_signal',
    confidence: 'low',
    visibility: 'details',
    guidance: { source: 'web_standard' },
  },
  missing_main_landmark: {
    resultClass: 'recommendation',
    confidence: 'medium',
    visibility: 'details',
    guidance: { source: 'web_standard' },
  },
  semantic_section_headings: {
    resultClass: 'recommendation',
    confidence: 'medium',
    visibility: 'details',
    guidance: { source: 'web_standard' },
  },
  semantic_article_headings: {
    resultClass: 'recommendation',
    confidence: 'medium',
    visibility: 'details',
    guidance: { source: 'web_standard' },
  },
  h1_quality: {
    resultClass: 'heuristic_signal',
    confidence: 'low',
    visibility: 'details',
    guidance: { source: 'internal' },
  },
  hreflang_consistency: {
    resultClass: 'serious_problem',
    confidence: 'high',
    visibility: 'details',
    guidance: { source: 'google', reference: 'Search Central: localized versions' },
  },
  html_lang_consistency: {
    resultClass: 'recommendation',
    confidence: 'medium',
    visibility: 'details',
    guidance: { source: 'web_standard' },
  },
};

/**
 * Applies the shared, conservative presentation policy to a check result.
 * Explicit result metadata takes precedence over the per-check policy, which
 * takes precedence over the legacy severity fallback. Non-failed states remain
 * informational or coverage-only regardless of any override.
 */
export function classifyCheckResult(result: CheckClassificationInput): CheckResultClassification {
  const explicit = result.classification;
  const policy = result.check ? CHECK_CLASSIFICATIONS[result.check] : undefined;
  const evidence = result.evidence ?? {};
  const isHreflangSelfReferenceOnly =
    result.check === 'hreflang_consistency' &&
    evidence.missingSelfReference === true &&
    Array.isArray(evidence.invalidTargets) &&
    evidence.invalidTargets.length === 0 &&
    Array.isArray(evidence.duplicateLanguages) &&
    evidence.duplicateLanguages.length === 0;
  const checkPolicy = isHreflangSelfReferenceOnly
    ? {
        resultClass: 'recommendation' as const,
        confidence: 'medium' as const,
        visibility: 'details' as const,
        guidance: { source: 'google' as const, reference: 'Search Central: localized versions' },
      }
    : policy;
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

  if (result.status !== 'failed') return fallback;

  return {
    resultClass: explicit?.resultClass ?? checkPolicy?.resultClass ?? fallback.resultClass,
    confidence: explicit?.confidence ?? checkPolicy?.confidence ?? fallback.confidence,
    visibility: explicit?.visibility ?? checkPolicy?.visibility ?? fallback.visibility,
    guidance: explicit?.guidance ?? checkPolicy?.guidance ?? fallback.guidance,
  };
}
