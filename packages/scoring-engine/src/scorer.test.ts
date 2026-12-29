import { describe, expect, it } from 'vitest';
import { calculateHealthScore } from './scorer.js';
import type { ScoringCheckResult } from './types.js';

function result(overrides: Partial<ScoringCheckResult> = {}): ScoringCheckResult {
  return {
    check: 'missing_title',
    category: 'metadata',
    scope: 'page',
    severity: 'error',
    status: 'failed',
    url: 'https://example.com/',
    ...overrides,
  };
}

describe('calculateHealthScore', () => {
  it('returns a weighted score and coverage from fully tested modules', () => {
    const score = calculateHealthScore({
      totalPages: 2,
      results: [result(), result({ status: 'passed', url: 'https://example.com/about/' })],
    });

    expect(score.overallScore).not.toBeNull();
    expect(score.overallScore).toBeLessThan(100);
    expect(score.coverage).toBe(10);
    expect(score.testedWeight).toBe(10);
    expect(score.modules.find((item) => item.module === 'metadata')?.status).toBe('issues_found');
    expect(score.modules.find((item) => item.module === 'sitemap')?.status).toBe('not_tested');
  });

  it('uses the highest severity for a rule regardless of result order', () => {
    const lowFirst = calculateHealthScore({
      totalPages: 2,
      results: [
        result({ severity: 'warning', url: 'https://example.com/a' }),
        result({ severity: 'critical', url: 'https://example.com/b' }),
      ],
    });
    const highFirst = calculateHealthScore({
      totalPages: 2,
      results: [
        result({ severity: 'critical', url: 'https://example.com/b' }),
        result({ severity: 'warning', url: 'https://example.com/a' }),
      ],
    });

    expect(lowFirst.modules.find((item) => item.module === 'metadata')?.penalty).toBe(7);
    expect(highFirst.modules.find((item) => item.module === 'metadata')?.penalty).toBe(7);
  });

  it('scores serious problems as errors even when the legacy severity is warning', () => {
    const score = calculateHealthScore({
      totalPages: 2,
      results: [
        result({
          severity: 'warning',
          resultClass: 'serious_problem',
          url: 'https://example.com/a',
        }),
      ],
    });

    expect(score.modules.find((item) => item.module === 'metadata')?.penalty).toBe(1.38);
  });

  it('does not score recommendations or heuristic signals', () => {
    const score = calculateHealthScore({
      totalPages: 2,
      results: [
        result({
          check: 'missing_meta_description',
          severity: 'error',
          resultClass: 'recommendation',
        }),
        result({
          check: 'images_missing_alt',
          severity: 'critical',
          resultClass: 'heuristic_signal',
        }),
      ],
    });

    expect(score.modules.find((item) => item.module === 'metadata')?.status).toBe('not_tested');
    expect(score.modules.find((item) => item.module === 'images')?.status).toBe('not_tested');
    expect(score.testedWeight).toBe(0);
    expect(score.criticalIssues).toBe(0);
  });

  it('treats failed coverage notes as incomplete data, not SEO failures', () => {
    const score = calculateHealthScore({
      totalPages: 2,
      results: [
        result({
          check: 'missing_title',
          category: 'metadata',
          severity: 'critical',
          resultClass: 'coverage_note',
        }),
      ],
    });
    const metadata = score.modules.find((item) => item.module === 'metadata');

    expect(metadata).toMatchObject({
      status: 'insufficient_data',
      failedChecks: 0,
      insufficientDataChecks: 1,
      penalty: 0,
      score: null,
    });
    expect(score.criticalIssues).toBe(0);
  });

  it('applies one root-cause penalty across multiple scoring modules', () => {
    const affectedUrls = ['https://example.com/a', 'https://example.com/b'];
    const score = calculateHealthScore({
      totalPages: 2,
      results: [
        result({
          check: 'canonical_redirect_root',
          category: 'canonical',
          severity: 'warning',
          resultClass: 'critical_problem',
          scoringGroupId: 'redirect:target-a',
          affectedUrls,
          scoringOwner: 'canonical',
        }),
        result({
          check: 'hreflang_redirect_root',
          category: 'internationalization',
          severity: 'error',
          resultClass: 'critical_problem',
          scoringGroupId: 'redirect:target-a',
          affectedUrls,
          scoringOwner: 'international_seo',
        }),
      ],
    });
    const canonical = score.modules.find((item) => item.module === 'canonical');
    const international = score.modules.find((item) => item.module === 'international_seo');

    expect(canonical?.penalty).toBe(7);
    expect(international?.penalty).toBe(0);
    expect(score.modules.reduce((total, item) => total + item.penalty, 0)).toBe(7);
    expect(score.criticalIssues).toBe(1);
  });

  it('applies a site-level failure to the whole site even when it has no URL', () => {
    const score = calculateHealthScore({
      totalPages: 12,
      results: [result({ check: 'site_issue', scope: 'site', url: null })],
    });
    const metadata = score.modules.find((item) => item.module === 'metadata');

    expect(metadata?.score).toBeLessThan(10);
    expect(metadata?.affectedPages).toBe(12);
  });

  it('assigns crawl failures to relevant SEO modules and excludes crawl diagnostics', () => {
    const score = calculateHealthScore({
      totalPages: 2,
      results: [
        result({
          check: 'crawl_page_errors',
          category: 'crawl',
          scope: 'site',
          severity: 'error',
          url: null,
          affectedRatio: 0.25,
        }),
        result({
          check: 'crawl_blocked',
          category: 'crawl',
          scope: 'site',
          severity: 'error',
          url: null,
        }),
        result({
          check: 'crawl_skipped_urls',
          category: 'crawl',
          scope: 'site',
          severity: 'warning',
          url: null,
        }),
        result({
          check: 'html_extraction_incomplete',
          category: 'crawl',
          scope: 'page',
          severity: 'warning',
        }),
      ],
    });

    expect(score.modules.find((item) => item.module === 'http_status_availability')).toMatchObject({
      status: 'issues_found',
      failedChecks: 1,
      affectedPages: 1,
      penalty: 1.03,
    });
    expect(score.modules.find((item) => item.module === 'crawlability_indexability')).toMatchObject(
      {
        status: 'not_tested',
        failedChecks: 0,
        penalty: 0,
      },
    );
    expect(score.criticalIssues).toBe(0);
  });

  it('applies aggregate crawl errors proportionally instead of treating them as site-wide failures', () => {
    const score = calculateHealthScore({
      totalPages: 4,
      results: [
        result({
          check: 'crawl_page_errors',
          category: 'crawl',
          scope: 'site',
          severity: 'error',
          url: null,
          affectedRatio: 0.25,
        }),
      ],
    });
    expect(score.modules.find((item) => item.module === 'http_status_availability')).toMatchObject({
      penalty: 1.03,
      affectedPages: 1,
    });
  });

  it('excludes audit completeness warnings from SEO module scoring', () => {
    const score = calculateHealthScore({
      totalPages: 1,
      results: [
        result({
          check: 'sitemap_truncated',
          category: 'sitemap',
          scope: 'site',
          severity: 'warning',
          scoringOwner: null,
        }),
      ],
    });

    expect(score.modules.find((item) => item.module === 'sitemap')?.status).toBe('not_tested');
    expect(score.modules.find((item) => item.module === 'sitemap')?.penalty).toBe(0);
  });

  it('marks a module as partially tested when some checks lack data', () => {
    const score = calculateHealthScore({
      totalPages: 1,
      results: [
        result({ status: 'passed', category: 'sitemap' }),
        result({
          check: 'sitemap_url_fetchability',
          category: 'sitemap',
          status: 'insufficient_data',
        }),
      ],
    });
    const sitemap = score.modules.find((item) => item.module === 'sitemap');

    expect(sitemap).toMatchObject({
      status: 'partially_tested',
      totalChecks: 2,
      testedChecks: 1,
      insufficientDataChecks: 1,
      skippedChecks: 0,
      score: 8,
    });
    expect(score.testedWeight).toBe(4);
    expect(score.coverage).toBe(4);
  });

  it('marks a module as partially tested when some checks are skipped', () => {
    const score = calculateHealthScore({
      totalPages: 1,
      results: [
        result({ status: 'passed', category: 'sitemap' }),
        result({ check: 'sitemap_optional_check', category: 'sitemap', status: 'skipped' }),
      ],
    });
    const sitemap = score.modules.find((item) => item.module === 'sitemap');

    expect(sitemap).toMatchObject({
      status: 'partially_tested',
      totalChecks: 2,
      testedChecks: 1,
      insufficientDataChecks: 0,
      skippedChecks: 1,
      score: 8,
    });
    expect(sitemap?.explanation).toContain('пропущено: 1');
    expect(score.testedWeight).toBe(4);
    expect(score.coverage).toBe(4);
  });

  it('keeps issues_found as the primary status while exposing skipped checks', () => {
    const score = calculateHealthScore({
      totalPages: 1,
      results: [
        result({ category: 'sitemap' }),
        result({ check: 'sitemap_optional_check', category: 'sitemap', status: 'skipped' }),
      ],
    });
    const sitemap = score.modules.find((item) => item.module === 'sitemap');

    expect(sitemap).toMatchObject({
      status: 'issues_found',
      testedChecks: 1,
      skippedChecks: 1,
      failedChecks: 1,
    });
    expect(sitemap?.explanation).toContain('пропущено: 1');
    expect(score.coverage).toBe(4);
  });

  it('does not assign a score when all checks were skipped', () => {
    const score = calculateHealthScore({
      totalPages: 1,
      results: [result({ category: 'sitemap', status: 'skipped' })],
    });
    const sitemap = score.modules.find((item) => item.module === 'sitemap');

    expect(sitemap).toMatchObject({
      status: 'not_tested',
      score: null,
      totalChecks: 1,
      testedChecks: 0,
      skippedChecks: 1,
    });
    expect(sitemap?.explanation).toContain('усі 1 перевірок пропущено');
    expect(score.testedWeight).toBe(0);
    expect(score.coverage).toBe(0);
  });

  it('does not score not-applicable modules and reports full coverage for remaining tested modules', () => {
    const score = calculateHealthScore({
      totalPages: 1,
      results: [result({ status: 'passed' })],
      notApplicableModules: [
        'crawlability_indexability',
        'http_status_availability',
        'canonical',
        'internal_links',
        'sitemap',
        'headings',
        'semantic_structure',
        'images',
        'structured_data',
        'international_seo',
      ],
    });

    expect(score.overallScore).toBe(100);
    expect(score.coverage).toBe(100);
    expect(score.applicableWeight).toBe(10);
    expect(score.testedWeight).toBe(10);
  });

  it('excludes explicitly unscored diagnostics from the critical issue count', () => {
    const score = calculateHealthScore({
      totalPages: 1,
      results: [result({ check: 'audit_diagnostic', severity: 'critical', scoringOwner: null })],
    });

    expect(score.criticalIssues).toBe(0);
    expect(score.overallScore).toBeNull();
  });

  it('excludes critical findings from modules marked not applicable', () => {
    const score = calculateHealthScore({
      totalPages: 1,
      results: [
        result({
          check: 'critical_canonical_issue',
          category: 'canonical',
          severity: 'critical',
          status: 'failed',
        }),
        result({
          check: 'critical_metadata_issue',
          category: 'metadata',
          severity: 'critical',
          status: 'failed',
        }),
      ],
      notApplicableModules: ['canonical'],
    });

    expect(score.modules.find((item) => item.module === 'canonical')).toMatchObject({
      status: 'not_applicable',
      score: null,
      failedChecks: 0,
    });
    expect(score.criticalIssues).toBe(1);
  });

  it('counts critical issues separately from the overall score', () => {
    const score = calculateHealthScore({
      totalPages: 1,
      results: [result({ severity: 'critical' })],
    });

    expect(score.criticalIssues).toBe(1);
    expect(score.overallScore).not.toBeNull();
  });

  it('returns no score when no module has tested results', () => {
    const score = calculateHealthScore({
      totalPages: 0,
      results: [result({ status: 'insufficient_data' })],
    });

    expect(score.overallScore).toBeNull();
    expect(score.coverage).toBe(0);
  });

  it('excludes the H1 quality heuristic from Health Score penalties', () => {
    const score = calculateHealthScore({
      totalPages: 1,
      results: [
        result({
          check: 'h1_quality',
          category: 'headings',
          severity: 'recommendation',
          status: 'failed',
        }),
      ],
    });
    expect(score.modules.find((item) => item.module === 'headings')?.status).toBe('not_tested');
    expect(score.modules.find((item) => item.module === 'headings')?.penalty).toBe(0);
    expect(score.overallScore).toBeNull();
  });

  it('excludes a missing main landmark recommendation from Health Score', () => {
    const score = calculateHealthScore({
      totalPages: 1,
      results: [
        result({
          check: 'missing_main_landmark',
          category: 'semantic structure',
          severity: 'recommendation',
          status: 'failed',
        }),
      ],
    });

    expect(score.modules.find((item) => item.module === 'semantic_structure')?.status).toBe(
      'not_tested',
    );
    expect(score.modules.find((item) => item.module === 'semantic_structure')?.penalty).toBe(0);
    expect(score.overallScore).toBeNull();
  });

  it('excludes semantic section heading recommendations from Health Score', () => {
    const score = calculateHealthScore({
      totalPages: 1,
      results: [
        result({
          check: 'semantic_section_headings',
          category: 'semantic structure',
          severity: 'recommendation',
          status: 'failed',
        }),
      ],
    });

    expect(score.modules.find((item) => item.module === 'semantic_structure')?.status).toBe(
      'not_tested',
    );
    expect(score.modules.find((item) => item.module === 'semantic_structure')?.penalty).toBe(0);
    expect(score.overallScore).toBeNull();
  });

  it('rejects non-finite and negative module weights', () => {
    expect(() =>
      calculateHealthScore({
        totalPages: 1,
        results: [],
        config: { moduleWeights: { metadata: Number.NaN } },
      }),
    ).toThrow('Weight for metadata must be a finite non-negative number');
    expect(() =>
      calculateHealthScore({
        totalPages: 1,
        results: [],
        config: { moduleWeights: { metadata: -1, canonical: 21 } },
      }),
    ).toThrow('Weight for metadata must be a finite non-negative number');
  });

  it('rejects invalid page counts and non-100 weight configurations', () => {
    expect(() => calculateHealthScore({ totalPages: -1, results: [] })).toThrow(RangeError);
    expect(() =>
      calculateHealthScore({
        totalPages: 1,
        results: [],
        config: { moduleWeights: { metadata: 12 } },
      }),
    ).toThrow('Configured module weights must sum to 100');
  });
  it('never lets recommendation-severity checks affect Health Score or coverage', () => {
    const baseline = calculateHealthScore({
      totalPages: 1,
      results: [result({ status: 'passed' })],
    });
    const withRecommendation = calculateHealthScore({
      totalPages: 1,
      results: [
        result({ status: 'passed' }),
        result({
          check: 'new_advisory_rule',
          category: 'metadata',
          severity: 'recommendation',
          status: 'failed',
          scoringOwner: 'metadata',
        }),
      ],
    });

    expect(withRecommendation.overallScore).toBe(baseline.overallScore);
    expect(withRecommendation.coverage).toBe(baseline.coverage);
    expect(withRecommendation.testedWeight).toBe(baseline.testedWeight);
    expect(withRecommendation.modules.find((item) => item.module === 'metadata')).toMatchObject({
      status: 'passed',
      penalty: 0,
      testedChecks: 1,
      totalChecks: 1,
    });
    expect(withRecommendation.criticalIssues).toBe(0);
  });

  it('excludes passed advisory and coverage results from score coverage', () => {
    const baseline = calculateHealthScore({
      totalPages: 1,
      results: [
        result({
          status: 'passed',
          resultClass: 'information',
          scoringEligibility: 'included',
        }),
      ],
    });
    const withAdvisoryResults = calculateHealthScore({
      totalPages: 1,
      results: [
        result({
          status: 'passed',
          resultClass: 'information',
          scoringEligibility: 'included',
        }),
        result({
          check: 'passed_recommendation',
          status: 'passed',
          resultClass: 'information',
          scoringEligibility: 'excluded',
          scoringOwner: 'metadata',
        }),
        result({
          check: 'passed_coverage_note',
          status: 'passed',
          resultClass: 'information',
          scoringEligibility: 'excluded',
          scoringOwner: 'metadata',
        }),
      ],
    });

    expect(withAdvisoryResults.overallScore).toBe(baseline.overallScore);
    expect(withAdvisoryResults.coverage).toBe(baseline.coverage);
    expect(withAdvisoryResults.modules.find((item) => item.module === 'metadata')).toMatchObject({
      totalChecks: 1,
      testedChecks: 1,
      status: 'passed',
    });
  });

  it('counts skipped and insufficient-data states only for score-eligible checks', () => {
    const score = calculateHealthScore({
      totalPages: 1,
      results: [
        result({
          status: 'passed',
          resultClass: 'information',
          scoringEligibility: 'included',
        }),
        result({
          check: 'eligible_skipped_check',
          status: 'skipped',
          resultClass: 'information',
          scoringEligibility: 'included',
        }),
        result({
          check: 'eligible_insufficient_data_check',
          status: 'insufficient_data',
          resultClass: 'coverage_note',
          scoringEligibility: 'included',
        }),
        result({
          check: 'advisory_skipped_check',
          status: 'skipped',
          resultClass: 'information',
          scoringEligibility: 'excluded',
          scoringOwner: 'metadata',
        }),
      ],
    });

    expect(score.modules.find((item) => item.module === 'metadata')).toMatchObject({
      totalChecks: 3,
      testedChecks: 1,
      skippedChecks: 1,
      insufficientDataChecks: 1,
      status: 'partially_tested',
    });
  });

  it('scores internationalization checks in the international SEO module', () => {
    const score = calculateHealthScore({
      totalPages: 2,
      results: [
        result({
          check: 'hreflang_reciprocity',
          category: 'internationalization',
          scope: 'site',
          severity: 'warning',
          status: 'failed',
          url: 'https://example.com/',
        }),
      ],
    });

    expect(score.modules.find((item) => item.module === 'international_seo')).toMatchObject({
      status: 'issues_found',
      failedChecks: 1,
      penalty: 0.5,
      affectedPages: 2,
    });
  });
});
