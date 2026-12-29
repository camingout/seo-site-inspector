import { describe, expect, it } from 'vitest';
import { classifyCheckResult } from './classification.js';
import type { CheckResult } from './types.js';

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

describe('classifyCheckResult', () => {
  it('classifies critical failures for the main summary', () => {
    const classified = classifyCheckResult(result({ severity: 'critical' }));

    expect(classified).toMatchObject({
      resultClass: 'critical_problem',
      confidence: 'high',
      visibility: 'main',
    });
  });

  it('keeps ordinary errors in details', () => {
    const classified = classifyCheckResult(result({ severity: 'error' }));

    expect(classified).toMatchObject({
      resultClass: 'serious_problem',
      confidence: 'high',
      visibility: 'details',
    });
  });

  it('treats warnings and notices as heuristic signals', () => {
    for (const severity of ['warning', 'notice'] as const) {
      const classified = classifyCheckResult(result({ check: 'generic_warning_check', severity }));

      expect(classified).toMatchObject({
        resultClass: 'heuristic_signal',
        visibility: 'details',
      });
    }
  });

  it('keeps recommendation failures out of problem classes', () => {
    const classified = classifyCheckResult(
      result({ check: 'generic_recommendation_check', severity: 'recommendation' }),
    );

    expect(classified).toMatchObject({
      resultClass: 'recommendation',
      visibility: 'details',
    });
  });

  it('treats insufficient data as a coverage note', () => {
    const classified = classifyCheckResult(result({ status: 'insufficient_data' }));

    expect(classified).toMatchObject({
      resultClass: 'coverage_note',
      confidence: 'low',
      visibility: 'details',
    });
  });

  it('applies the approved check-specific classifications', () => {
    expect(classifyCheckResult(result({ check: 'missing_h1', severity: 'warning' }))).toMatchObject(
      {
        resultClass: 'recommendation',
        visibility: 'details',
      },
    );
    expect(
      classifyCheckResult(result({ check: 'duplicate_canonical', severity: 'warning' })),
    ).toMatchObject({
      resultClass: 'serious_problem',
      visibility: 'details',
    });
    expect(
      classifyCheckResult(
        result({
          check: 'seo_relationship_redirected_url',
          severity: 'warning',
          evidence: { signalTypes: ['canonical'] },
        }),
      ),
    ).toMatchObject({
      resultClass: 'serious_problem',
      visibility: 'details',
    });
    expect(
      classifyCheckResult(
        result({ check: 'sitemap_discovered_url_coverage', severity: 'warning' }),
      ),
    ).toMatchObject({
      resultClass: 'recommendation',
      visibility: 'details',
    });
    expect(
      classifyCheckResult(
        result({
          check: 'seo_relationship_redirected_url',
          severity: 'warning',
          evidence: { signalTypes: ['internal-link'] },
        }),
      ),
    ).toMatchObject({
      resultClass: 'heuristic_signal',
      visibility: 'details',
    });
    expect(
      classifyCheckResult(
        result({
          check: 'seo_relationship_redirected_url',
          severity: 'warning',
          evidence: { signalTypes: ['sitemap'] },
        }),
      ),
    ).toMatchObject({
      resultClass: 'recommendation',
      visibility: 'details',
    });
    expect(
      classifyCheckResult(result({ check: 'hreflang_consistency', severity: 'warning' })),
    ).toMatchObject({
      resultClass: 'serious_problem',
      visibility: 'details',
    });
    expect(
      classifyCheckResult(result({ check: 'page_indexability_directives', severity: 'warning' })),
    ).toMatchObject({
      resultClass: 'heuristic_signal',
      scoringEligibility: 'excluded',
      visibility: 'details',
    });
    expect(
      classifyCheckResult(
        result({
          check: 'page_indexability_directives',
          severity: 'warning',
          url: 'https://example.com/sign-in',
        }),
      ),
    ).toMatchObject({
      resultClass: 'heuristic_signal',
      visibility: 'details',
    });
    expect(
      classifyCheckResult(
        result({
          check: 'sitemap_url_fetchability',
          severity: 'warning',
          evidence: { skipClassification: 'robots_disallow' },
        }),
      ),
    ).toMatchObject({
      resultClass: 'serious_problem',
      visibility: 'details',
    });
    expect(
      classifyCheckResult(
        result({
          check: 'sitemap_url_fetchability',
          severity: 'warning',
          evidence: { skipClassification: 'audit_limit_or_policy' },
        }),
      ),
    ).toMatchObject({
      resultClass: 'coverage_note',
      visibility: 'details',
    });
    expect(
      classifyCheckResult(result({ check: 'internal_link_redirect', severity: 'warning' })),
    ).toMatchObject({
      resultClass: 'serious_problem',
      visibility: 'details',
    });
    expect(
      classifyCheckResult(result({ check: 'html_extraction_incomplete', severity: 'warning' })),
    ).toMatchObject({
      resultClass: 'coverage_note',
      confidence: 'low',
      visibility: 'details',
    });
    expect(
      classifyCheckResult(result({ check: 'sitemap_truncated', severity: 'warning' })),
    ).toMatchObject({
      resultClass: 'coverage_note',
      visibility: 'details',
    });
  });

  it('separates confirmed crawl problems from access and intent signals', () => {
    expect(
      classifyCheckResult(
        result({ check: 'crawl_http_status_availability', severity: 'warning' }),
      ),
    ).toMatchObject({
      resultClass: 'serious_problem',
      scoringEligibility: 'included',
    });
    expect(
      classifyCheckResult(
        result({ check: 'hreflang_reciprocity', severity: 'warning' }),
      ),
    ).toMatchObject({
      resultClass: 'serious_problem',
      scoringEligibility: 'included',
    });
    expect(
      classifyCheckResult(
        result({ check: 'robots_txt_access', severity: 'error' }),
      ),
    ).toMatchObject({
      resultClass: 'coverage_note',
      scoringEligibility: 'excluded',
    });
    expect(
      classifyCheckResult(
        result({ check: 'robots_page_access', severity: 'warning' }),
      ),
    ).toMatchObject({
      resultClass: 'coverage_note',
      scoringEligibility: 'excluded',
    });
    expect(
      classifyCheckResult(
        result({ check: 'page_indexability_directives', severity: 'warning' }),
      ),
    ).toMatchObject({
      resultClass: 'heuristic_signal',
      scoringEligibility: 'excluded',
    });
    expect(
      classifyCheckResult(
        result({ check: 'internal_link_redirect', severity: 'warning' }),
      ),
    ).toMatchObject({
      resultClass: 'recommendation',
      scoringEligibility: 'excluded',
    });
    expect(
      classifyCheckResult(
        result({ check: 'internal_link_target_blocked', severity: 'warning' }),
      ),
    ).toMatchObject({
      resultClass: 'coverage_note',
      scoringEligibility: 'excluded',
    });
    expect(
      classifyCheckResult(
        result({ check: 'internal_link_target_status', severity: 'warning' }),
      ),
    ).toMatchObject({
      resultClass: 'serious_problem',
      scoringEligibility: 'included',
    });
    expect(
      classifyCheckResult(
        result({
          check: 'sitemap_url_fetchability',
          severity: 'warning',
          evidence: { skipClassification: 'robots_forbidden' },
        }),
      ),
    ).toMatchObject({
      resultClass: 'coverage_note',
      scoringEligibility: 'excluded',
    });
  });

  it('classifies aggregate crawl and sitemap diagnostics without score penalties', () => {
    expect(
      classifyCheckResult(
        result({ check: 'crawl_partial_content_responses', severity: 'warning' }),
      ),
    ).toMatchObject({
      resultClass: 'coverage_note',
      scoringEligibility: 'excluded',
    });
    expect(
      classifyCheckResult(
        result({ check: 'internal_link_target_unverified', severity: 'warning' }),
      ),
    ).toMatchObject({
      resultClass: 'coverage_note',
      scoringEligibility: 'excluded',
    });
    expect(
      classifyCheckResult(
        result({ check: 'duplicate_title_across_pages', severity: 'warning' }),
      ),
    ).toMatchObject({
      resultClass: 'recommendation',
      scoringEligibility: 'excluded',
    });
    expect(
      classifyCheckResult(
        result({ check: 'sitemap_duplicate_urls', severity: 'warning' }),
      ),
    ).toMatchObject({
      resultClass: 'recommendation',
      scoringEligibility: 'excluded',
    });
    expect(
      classifyCheckResult(
        result({ check: 'sitemap_url_redirect', severity: 'warning' }),
      ),
    ).toMatchObject({
      resultClass: 'recommendation',
      scoringEligibility: 'excluded',
    });
    expect(
      classifyCheckResult(
        result({ check: 'sitemap_url_http_status', severity: 'error' }),
      ),
    ).toMatchObject({
      resultClass: 'serious_problem',
      scoringEligibility: 'included',
    });
  });

  it('preserves the hreflang self-reference-only recommendation policy', () => {
    const classified = classifyCheckResult(
      result({
        check: 'hreflang_consistency',
        severity: 'warning',
        evidence: {
          missingSelfReference: true,
          invalidTargets: [],
          duplicateLanguages: [],
        },
      }),
    );

    expect(classified).toMatchObject({
      resultClass: 'recommendation',
      scoringEligibility: 'excluded',
      confidence: 'medium',
      guidance: {
        source: 'google',
        reference: 'Search Central: localized versions',
      },
    });
  });

  it('preserves Google guidance and low confidence for approved page checks', () => {
    expect(
      classifyCheckResult(result({ check: 'missing_title', severity: 'error' })),
    ).toMatchObject({
      resultClass: 'serious_problem',
      guidance: { source: 'google', reference: 'Search Central: title links' },
    });
    expect(
      classifyCheckResult(result({ check: 'title_quality', severity: 'warning' })),
    ).toMatchObject({
      resultClass: 'heuristic_signal',
      confidence: 'low',
      guidance: { source: 'internal' },
    });
  });

  it('does not promote incomplete data through overrides', () => {
    const classified = classifyCheckResult(
      result({
        status: 'insufficient_data',
        classification: {
          resultClass: 'critical_problem',
          confidence: 'high',
          visibility: 'main',
          guidance: { source: 'internal' },
        },
      }),
    );

    expect(classified).toMatchObject({
      resultClass: 'coverage_note',
      confidence: 'low',
      visibility: 'details',
    });
  });

  it('hides passed and skipped results', () => {
    const skipped = classifyCheckResult(result({ status: 'skipped' }));
    const passed = classifyCheckResult(result({ status: 'passed' }));

    expect(skipped).toMatchObject({
      resultClass: 'information',
      visibility: 'hidden',
    });
    expect(passed).toMatchObject({
      resultClass: 'information',
      visibility: 'hidden',
    });
  });

  it('keeps Health Score eligibility stable across passed, skipped and failed states', () => {
    expect(
      classifyCheckResult(
        result({
          check: 'missing_title',
          status: 'passed',
          severity: 'error',
        }),
      ),
    ).toMatchObject({
      resultClass: 'information',
      scoringEligibility: 'included',
    });

    expect(
      classifyCheckResult(
        result({
          check: 'missing_meta_description',
          status: 'passed',
          severity: 'warning',
        }),
      ),
    ).toMatchObject({
      resultClass: 'information',
      scoringEligibility: 'excluded',
    });

    expect(
      classifyCheckResult(
        result({
          check: 'missing_title',
          status: 'skipped',
          severity: 'error',
        }),
      ),
    ).toMatchObject({
      resultClass: 'information',
      scoringEligibility: 'included',
    });

    expect(
      classifyCheckResult(
        result({
          check: 'missing_title',
          status: 'insufficient_data',
          severity: 'error',
        }),
      ),
    ).toMatchObject({
      resultClass: 'coverage_note',
      scoringEligibility: 'included',
    });

    expect(
      classifyCheckResult(
        result({
          check: 'sitemap_truncated',
          status: 'failed',
          severity: 'warning',
        }),
      ),
    ).toMatchObject({
      resultClass: 'coverage_note',
      scoringEligibility: 'excluded',
    });
  });

  it('allows explicit classification overrides for failed checks', () => {
    const classified = classifyCheckResult(
      result({
        severity: 'warning',
        classification: {
          resultClass: 'serious_problem',
          confidence: 'high',
          visibility: 'details',
          guidance: { source: 'google', reference: 'Search Central' },
        },
      }),
    );

    expect(classified).toMatchObject({
      resultClass: 'serious_problem',
      confidence: 'high',
      visibility: 'details',
      guidance: { source: 'google', reference: 'Search Central' },
    });
  });
});
