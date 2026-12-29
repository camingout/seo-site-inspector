import { describe, expect, it } from 'vitest';
import { classifyCheckResult } from './classification.js';
import type { CheckResult } from './types.js';

function result(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    check: 'legacy_check',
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
      const classified = classifyCheckResult(result({ severity }));

      expect(classified).toMatchObject({
        resultClass: 'heuristic_signal',
        visibility: 'details',
      });
    }
  });

  it('keeps recommendation failures out of problem classes', () => {
    const classified = classifyCheckResult(result({ severity: 'recommendation' }));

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


describe('per-check classification policy', () => {
  it('treats a missing hreflang self-reference as a recommendation', () => {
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
      confidence: 'medium',
      visibility: 'details',
    });
  });

  it('keeps malformed hreflang targets as serious problems', () => {
    const classified = classifyCheckResult(
      result({
        check: 'hreflang_consistency',
        severity: 'warning',
        evidence: {
          missingSelfReference: true,
          invalidTargets: [{ lang: 'uk', href: '/missing/' }],
          duplicateLanguages: [],
        },
      }),
    );

    expect(classified.resultClass).toBe('serious_problem');
  });
});
