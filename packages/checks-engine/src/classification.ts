import type { CheckResult, CheckResultClassification } from './types.js';

export type { CheckConfidence, CheckResultClass, CheckVisibility } from './types.js';

export type ClassifiedCheckResult = CheckResult & CheckResultClassification;
export type CheckClassificationInput = Pick<
  CheckResult,
  'check' | 'status' | 'severity'
> & {
  url?: string;
  evidence?: Record<string, unknown>;
  classification?: Partial<CheckResultClassification>;
};

const CHECK_RESULT_CLASSES: Readonly<Record<string, CheckResultClassification['resultClass']>> = {
  // Approved baseline policy from the unified classification contract.
  missing_title: 'serious_problem',
  missing_meta_description: 'recommendation',
  title_quality: 'heuristic_signal',
  meta_description_quality: 'heuristic_signal',
  missing_h1: 'recommendation',
  multiple_h1: 'heuristic_signal',
  missing_canonical: 'recommendation',
  images_missing_alt: 'recommendation',
  html_extraction_incomplete: 'coverage_note',
  duplicate_title: 'recommendation',
  duplicate_meta_description: 'heuristic_signal',
  duplicate_canonical: 'serious_problem',
  duplicate_ids: 'recommendation',
  heading_hierarchy: 'heuristic_signal',
  semantic_structure: 'heuristic_signal',
  missing_main_landmark: 'recommendation',
  semantic_section_headings: 'recommendation',
  semantic_article_headings: 'recommendation',
  h1_quality: 'heuristic_signal',
  hreflang_consistency: 'serious_problem',
  html_lang_consistency: 'recommendation',

  // Additional crawl, sitemap and relationship policies introduced in this stage.
  crawl_blocked: 'coverage_note',
  crawl_skipped_urls: 'coverage_note',
  crawl_http_status_availability: 'serious_problem',
  robots_txt_access: 'serious_problem',
  sitemap_truncated: 'coverage_note',
  sitemap_discovered_url_coverage: 'recommendation',
  sitemap_url_fetchability: 'coverage_note',
  sitemap_url_noindex: 'serious_problem',
  sitemap_url_canonical_mismatch: 'serious_problem',
  page_indexability_directives: 'serious_problem',
  internal_link_redirect: 'serious_problem',
  internal_link_target_blocked: 'serious_problem',
  internal_link_target_status: 'serious_problem',
};

function presentationFor(
  resultClass: CheckResultClassification['resultClass'],
  status: CheckResult['status'],
): Omit<CheckResultClassification, 'scoringEligibility'> {
  switch (resultClass) {
    case 'critical_problem':
      return {
        resultClass,
        confidence: 'high',
        visibility: 'main',
        guidance: { source: 'internal' },
      };
    case 'serious_problem':
      return {
        resultClass,
        confidence: 'high',
        visibility: 'details',
        guidance: { source: 'internal' },
      };
    case 'recommendation':
      return {
        resultClass,
        confidence: 'medium',
        visibility: 'details',
        guidance: { source: 'internal' },
      };
    case 'heuristic_signal':
      return {
        resultClass,
        confidence: 'medium',
        visibility: 'details',
        guidance: { source: 'internal' },
      };
    case 'coverage_note':
      return {
        resultClass,
        confidence: 'low',
        visibility: 'details',
        guidance: { source: 'internal' },
      };
    case 'information':
      return {
        resultClass,
        confidence: status === 'passed' ? 'high' : 'low',
        visibility: 'hidden',
        guidance: { source: 'internal' },
      };
  }
}

/**
 * Applies the shared, conservative presentation policy to a check result.
 * Explicit metadata can refine failed checks; non-failed states remain
 * informational or coverage-only regardless of legacy severity.
 */
function resolvePolicyClass(result: CheckClassificationInput): CheckResultClassification['resultClass'] {
  const rawSignalTypes = result.evidence?.signalTypes;
  const signalTypes = Array.isArray(rawSignalTypes)
    ? rawSignalTypes.filter((value): value is string => typeof value === 'string')
    : [];
  const path = result.url?.split(/[?#]/, 1)[0]?.toLowerCase() ?? '';
  const isAuthUtilityPage = /(?:^|\/)(?:sign-in|signin|login)(?:\/|$)/.test(path);
  const indexabilityClass =
    result.check === 'page_indexability_directives' && isAuthUtilityPage
      ? 'heuristic_signal'
      : undefined;
  const skipClassification = result.evidence?.skipClassification;
  const sitemapFetchabilityClass =
    result.check === 'sitemap_url_fetchability'
      ? skipClassification === 'robots_disallow' || skipClassification === 'robots_forbidden'
        ? 'serious_problem'
        : 'coverage_note'
      : undefined;
  const relationshipRedirectClass =
    result.check === 'seo_relationship_redirected_url'
      ? signalTypes.includes('canonical') || signalTypes.includes('hreflang')
        ? 'serious_problem'
        : signalTypes.includes('sitemap')
          ? 'recommendation'
          : signalTypes.includes('internal-link')
            ? 'heuristic_signal'
            : undefined
      : undefined;
  const fallbackClass =
    result.severity === 'critical'
      ? 'critical_problem'
      : (CHECK_RESULT_CLASSES[result.check] ??
        (result.severity === 'error'
          ? 'serious_problem'
          : result.severity === 'recommendation'
            ? 'recommendation'
            : 'heuristic_signal'));
  const inferredClass =
    indexabilityClass ?? sitemapFetchabilityClass ?? relationshipRedirectClass ?? fallbackClass;
  return result.classification?.resultClass ?? inferredClass;
}

function scoringEligibilityFor(
  resultClass: CheckResultClassification['resultClass'],
): CheckResultClassification['scoringEligibility'] {
  return resultClass === 'critical_problem' || resultClass === 'serious_problem'
    ? 'included'
    : 'excluded';
}

/**
 * Keeps presentation classification specific to the observed outcome while
 * preserving the underlying check's stable eligibility for Health Score.
 * A passed serious check is still an evaluated score input; a passed advisory
 * or coverage diagnostic is not a score input.
 */
export function classifyCheckResult(result: CheckClassificationInput): CheckResultClassification {
  const policyClass = resolvePolicyClass(result);
  const scoringEligibility =
    result.classification?.scoringEligibility ?? scoringEligibilityFor(policyClass);

  if (result.status === 'insufficient_data') {
    return { ...presentationFor('coverage_note', result.status), scoringEligibility };
  }

  if (result.status === 'skipped' || result.status === 'passed') {
    return { ...presentationFor('information', result.status), scoringEligibility };
  }

  const fallback = presentationFor(policyClass, result.status);
  const explicit = result.classification;
  return {
    resultClass: explicit?.resultClass ?? fallback.resultClass,
    confidence: explicit?.confidence ?? fallback.confidence,
    visibility: explicit?.visibility ?? fallback.visibility,
    guidance: explicit?.guidance ?? fallback.guidance,
    scoringEligibility,
  };
}
