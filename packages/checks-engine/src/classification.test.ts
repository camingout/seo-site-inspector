import { describe, expect, it } from 'vitest';
import { classifyCheckResult } from './classification.js';
import type { CheckResult } from './types.js';

function result(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    check: 'missing_title',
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
  it('classifies critical confirmed failures for the main summary', () => {
    expect(classifyCheckResult(result({ severity: 'critical' }))).toMatchObject({
      resultClass: 'critical_problem',
      confidence: 'high',
      visibility: 'main',
    });
  });

  it('keeps ordinary errors in details rather than the main summary', () => {
    expect(classifyCheckResult(result({ severity: 'error' }))).toMatchObject({
      resultClass: 'serious_problem',
      confidence: 'high',
      visibility: 'details',
    });
  });

  it('treats warning and notice failures as heuristic signals by default', () => {
    for (const severity of ['warning', 'notice'] as const) {
      expect(classifyCheckResult(result({ severity }))).toMatchObject({
        resultClass: 'heuristic_signal',
        visibility: 'details',
      });
    }
  });

  it('keeps recommendation-severity failures out of problem classes', () => {
    expect(classifyCheckResult(result({ severity: 'recommendation' }))).toMatchObject({
      resultClass: 'recommendation',
      visibility: 'details',
    });
  });

  it('treats insufficient data as a coverage note, not a problem', () => {
    expect(
      classifyCheckResult(result({ status: 'insufficient_data' })),
    ).toMatchObject({
      resultClass: 'coverage_note',
      confidence: 'low',
      visibility: 'details',
    });
  });

  it('does not allow incomplete data to be promoted into a problem by an override', () => {
    expect(
      classifyCheckResult(
        result({
          status: 'insufficient_data',
          classification: {
            resultClass: 'critical_problem',
            confidence: 'high',
            visibility: 'main',
            guidance: { source: 'internal' },
          },
        }),
      ),
    ).toMatchObject({
      resultClass: 'coverage_note',
      confidence: 'low',
      visibility: 'details',
    });
  });

  it('hides skipped and passed results from the issue presentation', () => {
    expect(classifyCheckResult(result({ status: 'skipped' }))).toMatchObject({
      resultClass: 'information',
      visibility: 'hidden',
    });
    expect(classifyCheckResult(result({ status: 'passed' }))).toMatchObject({
      resultClass: 'information',
      visibility: 'hidden',
    });
  });

  it('allows a check to explicitly override the compatibility fallback', () => {
    expect(
      classifyCheckResult(
        result({
          severity: 'warning',
          classification: {
            resultClass: 'serious_problem',
            confidence: 'high',
            visibility: 'details',
            guidance: { source: 'google', reference: 'Search Central' },
          },
        }),
      ),
    ).toMatchObject({
      resultClass: 'serious_problem',
      confidence: 'high',
      visibility: 'details',
      guidance: { source: 'google', reference: 'Search Central' },
    });
  });
});
