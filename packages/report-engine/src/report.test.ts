import { describe, expect, it } from 'vitest';
import type { CheckResult } from '@seo-inspector/checks-engine';
import type { HealthScoreResult } from '@seo-inspector/scoring-engine';
import { generateSeoAuditReport } from './report.js';

const healthScore: HealthScoreResult = {
  version: '1.0',
  overallScore: 82,
  coverage: 90,
  applicableWeight: 100,
  testedWeight: 90,
  criticalIssues: 1,
  modules: [],
  explanation: 'Оцінка 82/100.',
};

function check(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    check: 'missing_title',
    category: 'metadata',
    scope: 'page',
    severity: 'error',
    status: 'failed',
    url: 'https://example.com/a/',
    message: 'Відсутній Title',
    recommendation: 'Додайте Title',
    evidence: { title: null },
    ruleVersion: '1.0',
    ...overrides,
  };
}

const audit = {
  id: 'audit-1',
  siteUrl: 'https://example.com/',
  startedAt: '2026-12-18T00:00:00.000Z',
  completedAt: '2026-12-18T00:01:00.000Z',
  totalPages: 3,
  discoveredUrls: 4,
  crawledPages: 3,
};

describe('generateSeoAuditReport', () => {
  it('groups repeated failures by rule and retains unique URLs and evidence', () => {
    const results = [
      check(),
      check({ url: 'https://example.com/b/', evidence: { title: '' } }),
      check({ status: 'passed', url: 'https://example.com/c/' }),
      check({ status: 'skipped', check: 'missing_h1' }),
      check({ status: 'insufficient_data', check: 'missing_canonical' }),
    ];

    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: results,
      healthScore,
    });

    expect(report.summary).toEqual({
      totalChecks: 5,
      passedChecks: 1,
      failedChecks: 2,
      skippedChecks: 1,
      insufficientDataChecks: 1,
      findingGroups: 2,
      affectedPages: 2,
    });
    const titleFinding = report.findings.find((finding) => finding.check === 'missing_title');
    expect(titleFinding?.occurrence...[truncated]