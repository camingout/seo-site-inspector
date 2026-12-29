import type { CheckResult, CheckResultClassification } from './types.js';

export type { CheckConfidence, CheckResultClass, CheckVisibility } from './types.js';

export type ClassifiedCheckResult = CheckResult & CheckResultClassification;
export type CheckClassificationInput = Pick<CheckResult, 'check' | 'status' | 'severity'> & {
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
  crawl_partial_content_responses: 'coverage_note',
  crawl_non_document_responses: 'coverage_note',
  crawl_unusable_document_responses: 'coverage_note',
  crawl_page_errors: 'coverage_note',
  crawl_skipped_urls: 'coverage_note',
  sitemap_missing_recommendation: 'recommendation',
  crawl_http_status_availability: 'serious_problem',
  hreflang_reciprocity: 'serious_problem',
  robots_txt_access: 'coverage_note',
  robots_txt_missing_recommendation: 'recommendation',
  robots_page_access: 'coverage_note',
  sitemap_truncated: 'coverage_note',
  sitemap_discovered_url_coverage: 'recommendation',
  sitemap_url_fetchability: 'coverage_note',
  sitemap_url_noindex: 'serious_problem',
  sitemap_url_canonical_mismatch: 'recommendation',
  page_indexability_directives: 'heuristic_signal',
  internal_link_redirect: 'recommendation',
  internal_link_target_blocked: 'coverage_note',
  internal_link_target_status: 'serious_problem',
  internal_link_broken: 'serious_problem',
  seo_relationship_canonical_target_missing_from_sitemap: 'recommendation',
  seo_relationship_canonical_target_http_error: 'serious_problem',
  seo_relationship_canonical_target_fetch_failed: 'coverage_note',
  seo_relationship_canonical_noindex: 'serious_problem',
  seo_relationship_canonical_robots_blocked: 'coverage_note',
  seo_relationship_hreflang_target_http_error: 'serious_problem',
  seo_relationship_hreflang_target_fetch_failed: 'coverage_note',
  seo_relationship_hreflang_reciprocity: 'serious_problem',
  seo_relationship_hreflang_target_noindex: 'serious_problem',
  seo_relationship_hreflang_target_robots_blocked: 'coverage_note',
  seo_relationship_hreflang_canonical_mismatch: 'serious_problem',
  seo_relationship_language_conflict: 'serious_problem',
  seo_relationship_internal_link_target_http_error: 'serious_problem',
  seo_relationship_internal_link_target_fetch_failed: 'coverage_note',
  seo_relationship_internal_link_target_noindex: 'heuristic_signal',
  seo_relationship_internal_link_target_robots_blocked: 'coverage_note',
  seo_relationship_sitemap_noindex: 'serious_problem',
  seo_relationship_sitemap_canonical_mismatch: 'recommendation',
  seo_relationship_sitemap_robots_blocked: 'coverage_note',
  seo_relationship_sitemap_hreflang_target_missing: 'recommendation',
  seo_relationship_sitemap_hreflang_canonical_mismatch: 'serious_problem',
  seo_relationship_sitemap_hreflang_mismatch: 'coverage_note',
  internal_link_target_unverified: 'coverage_note',
  duplicate_title_across_pages: 'recommendation',
  sitemap_duplicate_urls: 'recommendation',
  sitemap_duplicate_documents: 'recommendation',
  sitemap_duplicate_references: 'recommendation',
  sitemap_document_aliases: 'recommendation',
  sitemap_invalid_lastmod: 'recommendation',
  sitemap_document_redirect: 'recommendation',
  sitemap_url_redirect: 'recommendation',
  sitemap_url_http_status: 'serious_problem',
};

/**
 * Scoring eligibility is a separate policy from the class shown in the report.
 * In particular, successful results for advisory checks do not increase score
 * coverage, while successful results for score-eligible checks do.
 */
const CHECK_SCORING_ELIGIBILITY: Readonly<
  Record<string, CheckResultClassification['scoringEligibility']>
> = {
  missing_title: 'included',
  missing_meta_description: 'excluded',
  title_quality: 'excluded',
  meta_description_quality: 'excluded',
  missing_h1: 'excluded',
  multiple_h1: 'excluded',
  missing_canonical: 'excluded',
  images_missing_alt: 'excluded',
  html_extraction_incomplete: 'excluded',
  duplicate_title: 'excluded',
  duplicate_meta_description: 'excluded',
  duplicate_canonical: 'included',
  duplicate_ids: 'excluded',
  heading_hierarchy: 'excluded',
  semantic_structure: 'excluded',
  missing_main_landmark: 'excluded',
  semantic_section_headings: 'excluded',
  semantic_article_headings: 'excluded',
  h1_quality: 'excluded',
  hreflang_consistency: 'included',
  html_lang_consistency: 'excluded',
  crawl_blocked: 'excluded',
  crawl_skipped_urls: 'excluded',
  sitemap_truncated: 'excluded',
  sitemap_discovered_url_coverage: 'excluded',
  sitemap_url_fetchability: 'excluded',
  sitemap_url_noindex: 'included',
  sitemap_url_canonical_mismatch: 'excluded',
  crawl_http_status_availability: 'included',
  crawl_partial_content_responses: 'excluded',
  crawl_non_document_responses: 'excluded',
  crawl_unusable_document_responses: 'excluded',
  crawl_page_errors: 'excluded',
  sitemap_missing_recommendation: 'excluded',
  hreflang_reciprocity: 'included',
  robots_txt_access: 'excluded',
  robots_txt_missing_recommendation: 'excluded',
  robots_page_access: 'excluded',
  page_indexability_directives: 'excluded',
  internal_link_redirect: 'excluded',
  internal_link_target_blocked: 'excluded',
  internal_link_target_status: 'included',
  internal_link_broken: 'included',
  seo_relationship_canonical_target_missing_from_sitemap: 'excluded',
  seo_relationship_canonical_target_http_error: 'included',
  seo_relationship_canonical_target_fetch_failed: 'excluded',
  seo_relationship_canonical_noindex: 'included',
  seo_relationship_canonical_robots_blocked: 'excluded',
  seo_relationship_hreflang_target_http_error: 'included',
  seo_relationship_hreflang_target_fetch_failed: 'excluded',
  seo_relationship_hreflang_reciprocity: 'included',
  seo_relationship_hreflang_target_noindex: 'included',
  seo_relationship_hreflang_target_robots_blocked: 'excluded',
  seo_relationship_hreflang_canonical_mismatch: 'included',
  seo_relationship_language_conflict: 'included',
  seo_relationship_internal_link_target_http_error: 'included',
  seo_relationship_internal_link_target_fetch_failed: 'excluded',
  seo_relationship_internal_link_target_noindex: 'excluded',
  seo_relationship_internal_link_target_robots_blocked: 'excluded',
  seo_relationship_sitemap_noindex: 'included',
  seo_relationship_sitemap_canonical_mismatch: 'excluded',
  seo_relationship_sitemap_robots_blocked: 'excluded',
  seo_relationship_sitemap_hreflang_target_missing: 'excluded',
  seo_relationship_sitemap_hreflang_canonical_mismatch: 'included',
  seo_relationship_sitemap_hreflang_mismatch: 'excluded',
  internal_link_target_unverified: 'excluded',
  duplicate_title_across_pages: 'excluded',
  sitemap_duplicate_urls: 'excluded',
  sitemap_duplicate_documents: 'excluded',
  sitemap_duplicate_references: 'excluded',
  sitemap_document_aliases: 'excluded',
  sitemap_invalid_lastmod: 'excluded',
  sitemap_document_redirect: 'excluded',
  sitemap_url_redirect: 'excluded',
  sitemap_url_http_status: 'included',
};

const CHECK_GUIDANCE: Readonly<Record<string, CheckResultClassification['guidance']>> = {
  missing_title: { source: 'google', reference: 'Search Central: title links' },
  missing_meta_description: { source: 'google', reference: 'Search Central: snippets' },
  title_quality: { source: 'internal' },
  meta_description_quality: { source: 'internal' },
  missing_h1: { source: 'web_standard' },
  multiple_h1: { source: 'web_standard' },
  missing_canonical: { source: 'google', reference: 'Search Central: canonical URLs' },
  images_missing_alt: { source: 'google', reference: 'Search Central: image SEO' },
  html_extraction_incomplete: { source: 'internal' },
  duplicate_title: { source: 'web_standard' },
  duplicate_meta_description: { source: 'internal' },
  duplicate_canonical: { source: 'google', reference: 'Search Central: canonical URLs' },
  duplicate_ids: { source: 'web_standard' },
  heading_hierarchy: { source: 'web_standard' },
  semantic_structure: { source: 'web_standard' },
  missing_main_landmark: { source: 'web_standard' },
  semantic_section_headings: { source: 'web_standard' },
  semantic_article_headings: { source: 'web_standard' },
  h1_quality: { source: 'internal' },
  hreflang_consistency: {
    source: 'google',
    reference: 'Search Central: localized versions',
  },
  html_lang_consistency: { source: 'web_standard' },
  sitemap_url_noindex: { source: 'google', reference: 'Search Central: robots meta tag' },
  sitemap_url_canonical_mismatch: {
    source: 'google',
    reference: 'Search Central: canonical URLs',
  },
  page_indexability_directives: { source: 'internal' },
  hreflang_reciprocity: {
    source: 'google',
    reference: 'Search Central: localized versions',
  },
  crawl_http_status_availability: { source: 'web_standard' },
  duplicate_title_across_pages: { source: 'web_standard' },
  sitemap_url_http_status: { source: 'web_standard' },
  sitemap_url_redirect: { source: 'web_standard' },
  sitemap_invalid_lastmod: { source: 'web_standard' },
  internal_link_redirect: { source: 'web_standard' },
  internal_link_target_blocked: { source: 'web_standard' },
  internal_link_target_status: { source: 'web_standard' },
};

const LOW_CONFIDENCE_CHECKS = new Set([
  'title_quality',
  'meta_description_quality',
  'multiple_h1',
  'duplicate_meta_description',
  'heading_hierarchy',
  'semantic_structure',
  'h1_quality',
]);

function signalTypesFor(result: CheckClassificationInput): string[] {
  const rawSignalTypes = result.evidence?.signalTypes;
  return Array.isArray(rawSignalTypes)
    ? rawSignalTypes.filter((value): value is string => typeof value === 'string')
    : [];
}

function isHreflangSelfReferenceOnly(result: CheckClassificationInput): boolean {
  const evidence = result.evidence ?? {};
  return (
    result.check === 'hreflang_consistency' &&
    evidence.missingSelfReference === true &&
    Array.isArray(evidence.invalidTargets) &&
    evidence.invalidTargets.length === 0 &&
    Array.isArray(evidence.duplicateLanguages) &&
    evidence.duplicateLanguages.length === 0
  );
}

function isAuthUtilityPage(result: CheckClassificationInput): boolean {
  const path = result.url?.split(/[?#]/, 1)[0]?.toLowerCase() ?? '';
  return /(?:^|\/)(?:sign-in|signin|login)(?:\/|$)/.test(path);
}

function internalLinkRedirectClass(
  result: CheckClassificationInput,
): CheckResultClassification['resultClass'] | undefined {
  if (result.check !== 'internal_link_redirect') return undefined;

  const evidence = result.evidence ?? {};
  const redirectChain = evidence.redirectChain;
  const hasFollowedRedirect =
    (Array.isArray(redirectChain) && redirectChain.length > 0) ||
    (typeof evidence.finalUrl === 'string' &&
      typeof evidence.targetUrl === 'string' &&
      evidence.finalUrl !== evidence.targetUrl);
  const targetStatus = evidence.targetStatus;
  const isUnresolvedRedirect =
    typeof targetStatus === 'number' &&
    targetStatus >= 300 &&
    targetStatus < 400 &&
    !hasFollowedRedirect;

  return isUnresolvedRedirect ? 'coverage_note' : 'recommendation';
}

function resolvePolicyClass(
  result: CheckClassificationInput,
): CheckResultClassification['resultClass'] {
  const signalTypes = signalTypesFor(result);
  const indexabilityClass =
    result.check === 'page_indexability_directives' && isAuthUtilityPage(result)
      ? 'heuristic_signal'
      : undefined;
  const sitemapFetchabilityClass =
    result.check === 'sitemap_url_fetchability'
      ? result.evidence?.skipClassification === 'robots_disallow'
        ? 'serious_problem'
        : 'coverage_note'
      : undefined;
  const internalLinkBrokenClass =
    result.check === 'internal_link_broken' &&
    result.evidence?.targetStatus === null &&
    result.evidence?.targetError !== null &&
    result.evidence?.targetError !== undefined
      ? 'coverage_note'
      : undefined;
  const internalLinkRedirectResultClass = internalLinkRedirectClass(result);
  const crawlHttpStatusClass =
    result.check === 'crawl_http_status_availability'
      ? result.evidence?.error !== null && result.evidence?.status === null
        ? 'coverage_note'
        : result.status === 'failed' && result.severity === 'warning'
          ? 'recommendation'
          : 'serious_problem'
      : undefined;
  const sitemapFetchErrorClass =
    result.check === 'sitemap_fetch_errors'
      ? sitemapFetchIsCoverageOnly(result)
        ? 'coverage_note'
        : sitemapFetchHasConfirmedFailure(result) || result.severity === 'error'
          ? 'serious_problem'
          : 'recommendation'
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
    CHECK_RESULT_CLASSES[result.check] ??
    (result.severity === 'critical'
      ? 'critical_problem'
      : result.severity === 'error'
        ? 'serious_problem'
        : result.severity === 'recommendation'
          ? 'recommendation'
          : 'heuristic_signal');
  const inferredClass =
    (isHreflangSelfReferenceOnly(result) ? 'recommendation' : undefined) ??
    internalLinkBrokenClass ??
    internalLinkRedirectResultClass ??
    crawlHttpStatusClass ??
    sitemapFetchErrorClass ??
    indexabilityClass ??
    sitemapFetchabilityClass ??
    relationshipRedirectClass ??
    fallbackClass;
  return result.classification?.resultClass ?? inferredClass;
}

function scoringEligibilityFor(
  resultClass: CheckResultClassification['resultClass'],
): CheckResultClassification['scoringEligibility'] {
  return resultClass === 'critical_problem' || resultClass === 'serious_problem'
    ? 'included'
    : 'excluded';
}

function resolveScoringEligibility(
  result: CheckClassificationInput,
  resultClass: CheckResultClassification['resultClass'],
): CheckResultClassification['scoringEligibility'] {
  if (result.classification?.scoringEligibility) {
    return result.classification.scoringEligibility;
  }
  if (isHreflangSelfReferenceOnly(result)) return 'excluded';
  if (result.check === 'page_indexability_directives' && isAuthUtilityPage(result)) {
    return 'excluded';
  }
  if (
    result.check === 'internal_link_broken' &&
    result.evidence?.targetStatus === null &&
    result.evidence?.targetError !== null &&
    result.evidence?.targetError !== undefined
  ) {
    return 'excluded';
  }
  if (
    result.check === 'crawl_http_status_availability' &&
    result.evidence?.error !== null &&
    result.evidence?.status === null
  ) {
    return 'excluded';
  }
  if (
    result.check === 'crawl_http_status_availability' &&
    result.status === 'failed' &&
    result.severity === 'warning'
  ) {
    return 'excluded';
  }
  if (result.check === 'sitemap_fetch_errors' && sitemapFetchIsCoverageOnly(result)) {
    return 'excluded';
  }
  if (result.check === 'sitemap_url_fetchability') {
    return result.evidence?.skipClassification === 'robots_disallow' ? 'included' : 'excluded';
  }
  if (result.check === 'seo_relationship_redirected_url') {
    const signalTypes = signalTypesFor(result);
    return signalTypes.includes('canonical') || signalTypes.includes('hreflang')
      ? 'included'
      : 'excluded';
  }
  return CHECK_SCORING_ELIGIBILITY[result.check] ?? scoringEligibilityFor(resultClass);
}

function sitemapFailureCodes(result: CheckClassificationInput): string[] {
  const failures = result.evidence?.failures;
  if (!Array.isArray(failures)) return [];
  return failures.flatMap((failure) => {
    if (!failure || typeof failure !== 'object' || Array.isArray(failure)) return [];
    const code = (failure as Record<string, unknown>).code;
    return typeof code === 'string' ? [code] : [];
  });
}

function sitemapFetchIsCoverageOnly(result: CheckClassificationInput): boolean {
  const codes = sitemapFailureCodes(result);
  return (
    codes.length > 0 &&
    codes.every((code) => code === 'fetch_failed' || code === 'decompressed_too_large')
  );
}

function sitemapFetchHasConfirmedFailure(result: CheckClassificationInput): boolean {
  const confirmedCodes = new Set([
    'http_error',
    'invalid_xml',
    'unsupported_content',
    'decompression_failed',
    'redirect_loop',
    'too_many_redirects',
    'invalid_url',
  ]);
  return sitemapFailureCodes(result).some((code) => confirmedCodes.has(code));
}

function guidanceFor(
  check: string,
  evidence?: Record<string, unknown>,
): CheckResultClassification['guidance'] {
  if (check === 'internal_link_broken') return { source: 'web_standard' };
  if (check === 'crawl_http_status_availability') {
    return { source: 'google', reference: 'Search Central: HTTP status codes' };
  }
  if (check === 'sitemap_fetch_errors' || check === 'sitemap_missing_recommendation') {
    return { source: 'google', reference: 'Search Central: sitemaps' };
  }
  if (check.startsWith('seo_relationship_')) {
    if (check.includes('internal_link')) return { source: 'web_standard' };
    if (check.includes('robots_blocked')) {
      return { source: 'google', reference: 'Search Central: robots.txt' };
    }
    if (check.includes('noindex')) {
      return { source: 'google', reference: 'Search Central: robots meta tag' };
    }
    if (check.includes('hreflang') || check.includes('language_conflict')) {
      return { source: 'google', reference: 'Search Central: localized versions' };
    }
    if (check.includes('canonical')) {
      return { source: 'google', reference: 'Search Central: canonical URLs' };
    }
    if (check.includes('sitemap')) {
      return { source: 'google', reference: 'Search Central: sitemaps' };
    }
  }
  if (check === 'seo_relationship_redirected_url') {
    const signalTypes = signalTypesFor({
      check,
      status: 'failed',
      severity: 'warning',
      ...(evidence ? { evidence } : {}),
    });
    if (signalTypes.includes('canonical')) {
      return { source: 'google', reference: 'Search Central: canonical URLs' };
    }
    if (signalTypes.includes('hreflang')) {
      return { source: 'google', reference: 'Search Central: localized versions' };
    }
    if (signalTypes.includes('sitemap') || signalTypes.includes('internal-link')) {
      return { source: 'web_standard' };
    }
  }
  return CHECK_GUIDANCE[check] ?? { source: 'internal' };
}

function presentationFor(
  resultClass: CheckResultClassification['resultClass'],
  status: CheckResult['status'],
  check: string,
  evidence?: Record<string, unknown>,
): Omit<CheckResultClassification, 'scoringEligibility'> {
  switch (resultClass) {
    case 'critical_problem':
      return {
        resultClass,
        confidence: 'high',
        visibility: 'main',
        guidance: guidanceFor(check, evidence),
      };
    case 'serious_problem':
      return {
        resultClass,
        confidence: 'high',
        visibility: 'details',
        guidance: guidanceFor(check, evidence),
      };
    case 'recommendation':
      return {
        resultClass,
        confidence: 'medium',
        visibility: 'details',
        guidance: guidanceFor(check, evidence),
      };
    case 'heuristic_signal':
      return {
        resultClass,
        confidence: LOW_CONFIDENCE_CHECKS.has(check) ? 'low' : 'medium',
        visibility: 'details',
        guidance: guidanceFor(check, evidence),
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
export function classifyCheckResult(result: CheckClassificationInput): CheckResultClassification {
  const policyClass = resolvePolicyClass(result);
  const scoringEligibility = resolveScoringEligibility(result, policyClass);

  if (result.status === 'insufficient_data') {
    return {
      ...presentationFor('coverage_note', result.status, result.check, result.evidence),
      scoringEligibility,
    };
  }

  if (result.status === 'skipped' || result.status === 'passed') {
    return {
      ...presentationFor('information', result.status, result.check, result.evidence),
      scoringEligibility,
    };
  }

  const fallback = presentationFor(policyClass, result.status, result.check, result.evidence);
  const explicit = result.classification;
  return {
    resultClass: explicit?.resultClass ?? fallback.resultClass,
    confidence: explicit?.confidence ?? fallback.confidence,
    visibility: explicit?.visibility ?? fallback.visibility,
    guidance: explicit?.guidance ?? fallback.guidance,
    scoringEligibility,
  };
}
