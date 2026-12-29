import { describe, expect, it } from 'vitest';
import type { SeoAuditReport } from '@seo-inspector/report-engine';
import { restoreLegacyHttpAvailability, type LegacyHttpUrlRow } from './legacy-http-module.js';

function legacyReport(): SeoAuditReport {
  return {
    schemaVersion: '1.0',
    generatedAt: '2026-12-22T01:33:56.188Z',
    audit: {
      id: '630d2ac8-5982-43b0-b38c-c63d4e225dda',
      siteUrl: 'https://example.com/',
      startedAt: '2026-12-22T01:33:13.859Z',
      completedAt: '2026-12-22T01:33:56.188Z',
      totalPages: 8,
      discoveredUrls: 8,
      crawledPages: 8,
    },
    summary: {
      totalChecks: 10,
      passedChecks: 9,
      failedChecks: 1,
      skippedChecks: 0,
      insufficientDataChecks: 0,
      criticalProblemChecks: 0,
      seriousProblemChecks: 0,
      recommendationChecks: 0,
      heuristicSignalChecks: 1,
      coverageNoteChecks: 0,
      informationChecks: 9,
      findingGroups: 1,
      affectedPages: 1,
    },
    healthScore: {
      version: '1.0', overallScore: 97.29, coverage: 56,
      applicableWeight: 100, testedWeight: 56, criticalIssues: 0,
      explanation: 'Legacy score',
      modules: [
        {
          module: 'http_status_availability', weight: 15, score: null, penalty: 0,
          status: 'not_tested', totalChecks: 0, testedChecks: 0,
          insufficientDataChecks: 0, skippedChecks: 0, failedChecks: 0,
          affectedPages: 0, explanation: 'У цьому аудиті модуль не перевірявся.',
        },
        {
          module: 'metadata', weight: 10, score: 10, penalty: 0, status: 'passed',
          totalChecks: 10, testedChecks: 10, insufficientDataChecks: 0,
          skippedChecks: 0, failedChecks: 0, affectedPages: 0,
          explanation: 'Passed',
        },
      ],
    },
    sitemapCoverage: null,
    relationshipRootCauses: [],
    findings: [{
      check: 'missing_title', category: 'metadata', scope: 'page', status: 'failed', severity: 'warning',
      message: 'Title missing', recommendation: 'Add a title', occurrences: 1,
      affectedUrls: ['https://example.com/old'], evidence: [],
    }],
    actionableIssues: [],
    recommendations: [{
      check: 'missing_title', severity: 'warning', text: 'Add a title',
      affectedUrls: ['https://example.com/old'],
    }],
  };
}

const url = (normalized_url: string, http_status: number | null, extra: Partial<LegacyHttpUrlRow> = {}): LegacyHttpUrlRow => ({
  normalized_url,
  http_status,
  crawl_status: 'completed',
  failure_reason: null,
  redirect_target: null,
  ...extra,
});

describe('restoreLegacyHttpAvailability', () => {
  it('restores a healthy HTTP module from persisted successful URL observations', () => {
    const report = restoreLegacyHttpAvailability(legacyReport(), [
      url('https://example.com/', 200),
      url('https://example.com/about', 200),
      url('https://example.com/contact', 200),
    ]);

    const httpModule = report.healthScore.modules.find((item) => item.module === 'http_status_availability');
    expect(httpModule).toMatchObject({
      weight: 15, score: 15, penalty: 0, status: 'passed',
      totalChecks: 3, testedChecks: 3, failedChecks: 0, affectedPages: 0,
    });
    expect(report.healthScore.testedWeight).toBe(71);
    expect(report.healthScore.coverage).toBe(71);
    expect(report.summary.totalChecks).toBe(13);
    expect(report.summary.passedChecks).toBe(12);
    expect(report.findings).toHaveLength(1);
  });

  it('restores failed HTTP statuses and their evidence without fetching the URLs', () => {
    const report = restoreLegacyHttpAvailability(legacyReport(), [
      url('https://example.com/', 200),
      url('https://example.com/missing', 404),
      url('https://example.com/server-error', 503),
      url('https://example.com/network-error', null, {
        crawl_status: 'failed',
        failure_reason: 'Connection timed out',
      }),
    ]);

    const httpModule = report.healthScore.modules.find((item) => item.module === 'http_status_availability');
    expect(httpModule).toMatchObject({
      score: 11.91, penalty: 3.09, status: 'issues_found',
      totalChecks: 4, testedChecks: 4, failedChecks: 1, affectedPages: 3,
    });
    const httpFindings = report.findings.filter((finding) => finding.check === 'crawl_http_status_availability');
    expect(httpFindings).toHaveLength(3);
    expect(httpFindings.flatMap((finding) => finding.affectedUrls).sort()).toEqual([
      'https://example.com/network-error',
      'https://example.com/server-error',
      'https://example.com/missing',
    ].sort());
    expect(httpFindings.every((finding) => finding.status === 'failed')).toBe(true);
    expect(report.actionableIssues).toHaveLength(3);
    expect(report.summary.failedChecks).toBe(4);
    expect(report.summary.findingGroups).toBe(4);
  });

  it('leaves reports unchanged when there are no attempted URL observations', () => {
    const original = legacyReport();
    const result = restoreLegacyHttpAvailability(original, [
      url('https://example.com/skipped', null, { crawl_status: 'skipped' }),
    ]);
    expect(result).toBe(original);
  });

  it('does not overwrite a module that already has check results', () => {
    const original = legacyReport();
    original.healthScore.modules[0] = {
      ...original.healthScore.modules[0]!,
      score: 15, status: 'passed', totalChecks: 8, testedChecks: 8,
    };
    expect(restoreLegacyHttpAvailability(original, [url('https://example.com/', 200)])).toBe(original);
  });
});
