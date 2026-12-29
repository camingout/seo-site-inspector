import { describe, expect, it } from 'vitest';
import { classifyCheckResult } from './classification.js';
import { listChecks } from './registry.js';
import type { CheckResult, CheckResultClassification } from './types.js';

function result(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    check: 'generic_check',
    category: 'metadata',
    scope: 'page',
    severity: 'error',
    status: 'failed',
    url: 'https://example.com/',
    message: 'Відсутній Title',
    recommendation: 'Додайте Title',
    evidence: { title: null },
    ruleVersion: '1.0',
    ...overrides,
  };
}

function expectClassification(
  overrides: Partial<CheckResult>,
  expected: Partial<CheckResultClassification>,
): void {
  expect(classifyCheckResult(result(overrides))).toMatchObject(expected);
}

describe('classifyCheckResult', () => {
  it('has explicit classifications for every registered page check', () => {
    const checks = listChecks();

    expect(checks).toHaveLength(21);
    for (const definition of checks) {
      expect(
        classifyCheckResult(result({ check: definition.id, severity: 'critical' })).resultClass,
      ).not.toBe('critical_problem');
    }
  });

  it('classifies critical failures for the main summary', () => {
    expectClassification(
      { severity: 'critical' },
      {
        resultClass: 'critical_problem',
        confidence: 'high',
        visibility: 'main',
      },
    );
  });

  it('keeps ordinary errors in details', () => {
    expectClassification(
      { severity: 'error' },
      {
        resultClass: 'serious_problem',
        confidence: 'high',
        visibility: 'details',
      },
    );
  });

  it('treats warnings and notices as heuristic signals', () => {
    for (const severity of ['warning', 'notice'] as const) {
      expectClassification(
        { check: 'generic_warning_check', severity },
        {
          resultClass: 'heuristic_signal',
          visibility: 'details',
        },
      );
    }
  });

  it('keeps recommendation failures out of problem classes', () => {
    expectClassification(
      { check: 'generic_recommendation_check', severity: 'recommendation' },
      {
        resultClass: 'recommendation',
        visibility: 'details',
      },
    );
  });

  it('treats insufficient data as a coverage note', () => {
    expectClassification(
      { status: 'insufficient_data' },
      {
        resultClass: 'coverage_note',
        confidence: 'low',
        visibility: 'details',
      },
    );
  });

  it('applies the approved check-specific classifications', () => {
    expectClassification(
      { check: 'missing_h1', severity: 'warning' },
      { resultClass: 'recommendation', visibility: 'details' },
    );
    expectClassification(
      { check: 'duplicate_canonical', severity: 'warning' },
      { resultClass: 'serious_problem', visibility: 'details' },
    );
    expectClassification(
      {
        check: 'seo_relationship_redirected_url',
        severity: 'warning',
        evidence: { signalTypes: ['canonical'] },
      },
      { resultClass: 'serious_problem', visibility: 'details' },
    );
    expectClassification(
      { check: 'sitemap_discovered_url_coverage', severity: 'warning' },
      { resultClass: 'recommendation', visibility: 'details' },
    );
    expectClassification(
      {
        check: 'seo_relationship_redirected_url',
        severity: 'warning',
        evidence: { signalTypes: ['internal-link'] },
      },
      { resultClass: 'heuristic_signal', visibility: 'details' },
    );
    expectClassification(
      {
        check: 'seo_relationship_redirected_url',
        severity: 'warning',
        evidence: { signalTypes: ['sitemap'] },
      },
      { resultClass: 'recommendation', visibility: 'details' },
    );
    expectClassification(
      { check: 'hreflang_consistency', severity: 'warning' },
      { resultClass: 'serious_problem', visibility: 'details' },
    );
    expectClassification(
      { check: 'page_indexability_directives', severity: 'warning' },
      {
        resultClass: 'heuristic_signal',
        scoringEligibility: 'excluded',
        visibility: 'details',
      },
    );
    expectClassification(
      {
        check: 'page_indexability_directives',
        severity: 'warning',
        url: 'https://example.com/sign-in',
      },
      { resultClass: 'heuristic_signal', visibility: 'details' },
    );
    expectClassification(
      {
        check: 'sitemap_url_fetchability',
        severity: 'warning',
        evidence: { skipClassification: 'robots_disallow' },
      },
      { resultClass: 'serious_problem', visibility: 'details' },
    );
    expectClassification(
      {
        check: 'sitemap_url_fetchability',
        severity: 'warning',
        evidence: { skipClassification: 'audit_limit_or_policy' },
      },
      { resultClass: 'coverage_note', visibility: 'details' },
    );
    expectClassification(
      { check: 'internal_link_redirect', severity: 'warning' },
      {
        resultClass: 'recommendation',
        scoringEligibility: 'excluded',
        visibility: 'details',
      },
    );
    expectClassification(
      {
        check: 'internal_link_redirect',
        severity: 'warning',
        evidence: {
          targetUrl: 'https://example.com/old',
          targetStatus: 200,
          finalUrl: 'https://example.com/new',
          redirectChain: [
            { status: 301, from: 'https://example.com/old', to: 'https://example.com/new' },
          ],
        },
      },
      {
        resultClass: 'recommendation',
        scoringEligibility: 'excluded',
        visibility: 'details',
      },
    );
    expectClassification(
      {
        check: 'internal_link_redirect',
        severity: 'warning',
        evidence: {
          targetUrl: 'https://example.com/old',
          targetStatus: 302,
          finalUrl: null,
          redirectChain: [],
        },
      },
      {
        resultClass: 'coverage_note',
        scoringEligibility: 'excluded',
        visibility: 'details',
      },
    );
    expectClassification(
      { check: 'html_extraction_incomplete', severity: 'warning' },
      {
        resultClass: 'coverage_note',
        confidence: 'low',
        visibility: 'details',
      },
    );
    expectClassification(
      { check: 'sitemap_truncated', severity: 'warning' },
      { resultClass: 'coverage_note', visibility: 'details' },
    );
  });

  it('separates confirmed crawl problems from access and intent signals', () => {
    expectClassification(
      {
        check: 'crawl_http_status_availability',
        severity: 'error',
        status: 'failed',
        evidence: { status: 404, error: null },
      },
      { resultClass: 'serious_problem', scoringEligibility: 'included' },
    );
    expectClassification(
      { check: 'hreflang_reciprocity', severity: 'warning' },
      { resultClass: 'serious_problem', scoringEligibility: 'included' },
    );
    expectClassification(
      { check: 'robots_txt_access', severity: 'error' },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'robots_page_access', severity: 'warning' },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'page_indexability_directives', severity: 'warning' },
      { resultClass: 'heuristic_signal', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'internal_link_redirect', severity: 'warning' },
      { resultClass: 'recommendation', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'internal_link_target_blocked', severity: 'warning' },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'internal_link_target_status', severity: 'warning' },
      { resultClass: 'serious_problem', scoringEligibility: 'included' },
    );
    expectClassification(
      {
        check: 'sitemap_url_fetchability',
        severity: 'warning',
        evidence: { skipClassification: 'robots_forbidden' },
      },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
  });

  it('classifies HTTP availability and broken internal links by observed outcome', () => {
    expectClassification(
      {
        check: 'crawl_http_status_availability',
        severity: 'notice',
        status: 'passed',
        evidence: { status: 200, error: null },
      },
      { resultClass: 'information', scoringEligibility: 'included' },
    );
    expectClassification(
      {
        check: 'crawl_http_status_availability',
        severity: 'error',
        status: 'failed',
        evidence: { status: 404, error: null },
      },
      { resultClass: 'serious_problem', scoringEligibility: 'included' },
    );
    expectClassification(
      {
        check: 'crawl_http_status_availability',
        severity: 'error',
        status: 'failed',
        evidence: { status: null, error: 'Connection reset' },
      },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
    expectClassification(
      {
        check: 'crawl_http_status_availability',
        severity: 'warning',
        status: 'failed',
        evidence: { status: 302, error: null },
      },
      { resultClass: 'recommendation', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'internal_link_broken', severity: 'error' },
      { resultClass: 'serious_problem', scoringEligibility: 'included' },
    );
    expectClassification(
      {
        check: 'internal_link_broken',
        severity: 'error',
        evidence: { targetStatus: null, targetError: 'Connection reset' },
      },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
  });

  it('separates technical sitemap fetch failures from crawl coverage', () => {
    expectClassification(
      { check: 'sitemap_fetch_errors', severity: 'error' },
      {
        resultClass: 'serious_problem',
        scoringEligibility: 'included',
        guidance: { source: 'google', reference: 'Search Central: sitemaps' },
      },
    );
    expectClassification(
      { check: 'sitemap_fetch_errors', severity: 'warning' },
      {
        resultClass: 'recommendation',
        scoringEligibility: 'excluded',
      },
    );
    expectClassification(
      {
        check: 'sitemap_fetch_errors',
        severity: 'error',
        evidence: { failures: [{ code: 'fetch_failed' }] },
      },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
    expectClassification(
      {
        check: 'sitemap_fetch_errors',
        severity: 'warning',
        evidence: { failures: [{ code: 'too_many_redirects' }] },
      },
      { resultClass: 'serious_problem', scoringEligibility: 'included' },
    );
    expectClassification(
      { check: 'sitemap_missing_recommendation', severity: 'recommendation' },
      { resultClass: 'recommendation', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'crawl_page_errors', severity: 'error' },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'crawl_blocked', severity: 'error' },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'crawl_skipped_urls', severity: 'warning' },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
  });

  it('classifies aggregate crawl and sitemap diagnostics without score penalties', () => {
    expectClassification(
      { check: 'crawl_partial_content_responses', severity: 'warning' },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'internal_link_target_unverified', severity: 'warning' },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'duplicate_title_across_pages', severity: 'warning' },
      { resultClass: 'recommendation', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'sitemap_duplicate_urls', severity: 'warning' },
      { resultClass: 'recommendation', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'sitemap_url_canonical_mismatch', severity: 'warning' },
      {
        resultClass: 'recommendation',
        scoringEligibility: 'excluded',
      },
    );
    expectClassification(
      { check: 'sitemap_url_redirect', severity: 'warning' },
      { resultClass: 'recommendation', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'sitemap_url_http_status', severity: 'error' },
      { resultClass: 'serious_problem', scoringEligibility: 'included' },
    );
  });

  it('classifies shared cross-page relationship findings by evidence type', () => {
    expectClassification(
      { check: 'seo_relationship_canonical_target_http_error', severity: 'warning' },
      {
        resultClass: 'serious_problem',
        scoringEligibility: 'included',
        guidance: { source: 'google', reference: 'Search Central: canonical URLs' },
      },
    );
    expectClassification(
      { check: 'seo_relationship_hreflang_reciprocity', severity: 'warning' },
      {
        resultClass: 'serious_problem',
        scoringEligibility: 'included',
        guidance: { source: 'google', reference: 'Search Central: localized versions' },
      },
    );
    expectClassification(
      { check: 'seo_relationship_internal_link_target_http_error', severity: 'warning' },
      { resultClass: 'serious_problem', scoringEligibility: 'included' },
    );
    expectClassification(
      { check: 'seo_relationship_sitemap_noindex', severity: 'warning' },
      { resultClass: 'serious_problem', scoringEligibility: 'included' },
    );
    expectClassification(
      { check: 'seo_relationship_canonical_target_fetch_failed', severity: 'error' },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'seo_relationship_canonical_target_missing_from_sitemap', severity: 'warning' },
      { resultClass: 'recommendation', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'seo_relationship_internal_link_target_noindex', severity: 'warning' },
      { resultClass: 'heuristic_signal', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'seo_relationship_sitemap_hreflang_mismatch', severity: 'warning' },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
  });

  it('preserves the hreflang self-reference-only recommendation policy', () => {
    expectClassification(
      {
        check: 'hreflang_consistency',
        severity: 'warning',
        evidence: {
          missingSelfReference: true,
          invalidTargets: [],
          duplicateLanguages: [],
        },
      },
      {
        resultClass: 'recommendation',
        scoringEligibility: 'excluded',
        confidence: 'medium',
        guidance: {
          source: 'google',
          reference: 'Search Central: localized versions',
        },
      },
    );
  });

  it('preserves Google guidance and low confidence for approved page checks', () => {
    expectClassification(
      { check: 'missing_title', severity: 'error' },
      {
        resultClass: 'serious_problem',
        guidance: { source: 'google', reference: 'Search Central: title links' },
      },
    );
    expectClassification(
      { check: 'title_quality', severity: 'warning' },
      {
        resultClass: 'heuristic_signal',
        confidence: 'low',
        guidance: { source: 'internal' },
      },
    );
  });

  it('does not promote incomplete data through overrides', () => {
    expectClassification(
      {
        status: 'insufficient_data',
        classification: {
          resultClass: 'critical_problem',
          confidence: 'high',
          visibility: 'main',
          guidance: { source: 'internal' },
        },
      },
      {
        resultClass: 'coverage_note',
        confidence: 'low',
        visibility: 'details',
      },
    );
  });

  it('hides passed and skipped results', () => {
    expectClassification(
      { status: 'skipped' },
      { resultClass: 'information', visibility: 'hidden' },
    );
    expectClassification(
      { status: 'passed' },
      { resultClass: 'information', visibility: 'hidden' },
    );
  });

  it('keeps Health Score eligibility stable across passed, skipped and failed states', () => {
    expectClassification(
      { check: 'missing_title', status: 'passed', severity: 'error' },
      { resultClass: 'information', scoringEligibility: 'included' },
    );
    expectClassification(
      { check: 'missing_meta_description', status: 'passed', severity: 'warning' },
      { resultClass: 'information', scoringEligibility: 'excluded' },
    );
    expectClassification(
      { check: 'missing_title', status: 'skipped', severity: 'error' },
      { resultClass: 'information', scoringEligibility: 'included' },
    );
    expectClassification(
      { check: 'missing_title', status: 'insufficient_data', severity: 'error' },
      { resultClass: 'coverage_note', scoringEligibility: 'included' },
    );
    expectClassification(
      { check: 'sitemap_truncated', status: 'failed', severity: 'warning' },
      { resultClass: 'coverage_note', scoringEligibility: 'excluded' },
    );
  });

  it('allows explicit classification overrides for failed checks', () => {
    expectClassification(
      {
        severity: 'warning',
        classification: {
          resultClass: 'serious_problem',
          confidence: 'high',
          visibility: 'details',
          guidance: { source: 'google', reference: 'Search Central' },
        },
      },
      {
        resultClass: 'serious_problem',
        confidence: 'high',
        visibility: 'details',
        guidance: { source: 'google', reference: 'Search Central' },
      },
    );
  });
});
