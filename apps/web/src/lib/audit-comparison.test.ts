import { describe, expect, it } from 'vitest';
import type { SeoAuditReport } from '@seo-inspector/report-engine';
import { compareAuditReports } from './audit-comparison.js';

function report(
  id: string,
  findings: SeoAuditReport['findings'],
  crawledPages = 2,
  overallScore = id === 'old' ? 60 : 80,
): SeoAuditReport {
  return {
    schemaVersion: '1.0',
    generatedAt: '2026-12-22T10:00:00.000Z',
    audit: {
      id,
      siteUrl: 'https://example.com/',
      startedAt: '2026-12-22T09:00:00.000Z',
      completedAt: '2026-12-22T10:00:00.000Z',
      totalPages: crawledPages,
      discoveredUrls: crawledPages,
      crawledPages,
    },
    summary: {
      totalChecks: 1,
      passedChecks: 0,
      failedChecks: findings.length,
      skippedChecks: 0,
      insufficientDataChecks: 0,
      findingGroups: findings.length,
      affectedPages: findings.reduce((sum, finding) => sum + finding.affectedUrls.length, 0),
    },
    healthScore: {
      overallScore,
      coverage: 100,
      criticalIssues: 0,
      explanation: '',
      modules: [],
    },
    sitemapCoverage: null,
    findings,
    recommendations: [],
  } as unknown as SeoAuditReport;
}

function finding(check: string, url: string, severity: 'critical' | 'error' | 'warning' = 'error') {
  return {
    check,
    category: 'metadata',
    scope: 'page',
    severity,
    message: check,
    recommendation: null,
    occurrences: 1,
    affectedUrls: [url],
    evidence: [],
  } as unknown as SeoAuditReport['findings'][number];
}

describe('compareAuditReports', () => {
  it('classifies resolved, new and persisting findings using crawled URL coverage', () => {
    const previous = report('old', [
      finding('missing-title', 'https://example.com/old'),
      finding('missing-description', 'https://example.com/shared'),
      finding('duplicate-h1', 'https://example.com/shared'),
    ]);
    const current = report('new', [
      finding('missing-description', 'https://example.com/shared'),
      finding('thin-content', 'https://example.com/shared'),
    ]);

    const result = compareAuditReports(
      previous,
      current,
      ['https://example.com/old', 'https://example.com/shared'],
      ['https://example.com/old', 'https://example.com/shared'],
      'final_full',
      'final_full',
    );

    expect(result.counts.resolved).toBe(2);
    expect(result.counts.new).toBe(1);
    expect(result.counts.persisting).toBe(1);
    expect(result.findings.find((item) => item.check === 'missing-title')?.status).toBe('resolved');
  });

  it('does not call a finding resolved when its URL was not crawled again', () => {
    const previous = report('old', [finding('missing-title', 'https://example.com/old')]);
    const current = report('new', []);
    const result = compareAuditReports(
      previous,
      current,
      ['https://example.com/old'],
      ['https://example.com/new'],
      'final_full',
      'final_full',
    );

    expect(result.counts.unknown).toBe(1);
    expect(result.counts.resolved).toBe(0);
  });


  it('calculates score delta from the rounded scores shown in the comparison', () => {
    const previous = report('old', [], 2, 94.6);
    const current = report('new', [], 2, 100);

    const result = compareAuditReports(
      previous,
      current,
      ['https://example.com/'],
      ['https://example.com/'],
      'final_full',
      'final_full',
    );

    expect(Math.round(result.previousAudit.score!)).toBe(95);
    expect(Math.round(result.currentAudit.score!)).toBe(100);
    expect(result.scoreDelta).toBe(5);
  });

  it('marks different report kinds as different scope', () => {
    const previous = report('old', [finding('missing-title', 'https://example.com/')]);
    const current = report('new', []);
    const result = compareAuditReports(
      previous,
      current,
      ['https://example.com/'],
      ['https://example.com/'],
      'provisional_express',
      'final_full',
    );

    expect(result.compatibility).toBe('different_scope');
    expect(result.counts.unknown).toBe(1);
  });
});
