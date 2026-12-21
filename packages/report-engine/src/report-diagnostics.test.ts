import { describe, expect, it } from 'vitest';
import type { CheckResult } from '@seo-inspector/checks-engine';
import type { HealthScoreResult } from '@seo-inspector/scoring-engine';
import { generateSeoAuditReport } from './report.js';

const healthScore: HealthScoreResult = {
  version: '1.0', overallScore: 82, coverage: 90, applicableWeight: 100,
  testedWeight: 90, criticalIssues: 1, modules: [], explanation: 'Оцінка 82/100.',
};
const audit = {
  id: 'audit-1', siteUrl: 'https://example.com/',
  startedAt: '2026-12-21T10:00:00.000Z', completedAt: '2026-12-21T10:01:00.000Z',
  totalPages: 1, discoveredUrls: 1, crawledPages: 1,
};

describe('report site diagnostics', () => {
  it('includes diagnostic insights separately without changing technical score or check totals', () => {
    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-21T10:02:00.000Z',
      checkResults: [] as CheckResult[],
      healthScore,
      siteDiagnostics: {
        generatedAt: '2026-12-21T10:02:00.000Z',
        signals: [{
          kind: 'google_presence', status: 'available', checkedAt: '2026-12-21T10:00:00.000Z',
          source: 'search', note: null, checkedUrlCount: 2, indexedUrlCount: 0, evidenceUrls: [],
          inspections: [
            { url: 'https://example.com/', verdict: 'FAIL', coverageState: 'Crawled - currently not indexed', lastCrawlTime: null, googleCanonical: null, userCanonical: null, referringSitemaps: [] },
            { url: 'https://example.com/about', verdict: 'FAIL', coverageState: 'Crawled - currently not indexed', lastCrawlTime: null, googleCanonical: null, userCanonical: null, referringSitemaps: [] },
          ],
        }],
        insights: [],
      },
    });

    expect(report.siteDiagnostics?.insights.map((item) => item.code)).toEqual(['google_presence_not_confirmed']);
    expect(report.healthScore).toBe(healthScore);
    expect(report.summary.totalChecks).toBe(0);
    expect(report.summary.failedChecks).toBe(0);
    expect(report.findings).toEqual([]);
  });

  it('omits diagnostics when no external diagnostic evidence was supplied', () => {
    const report = generateSeoAuditReport({
      audit, generatedAt: '2026-12-21T10:02:00.000Z', checkResults: [], healthScore,
    });
    expect(report).not.toHaveProperty('siteDiagnostics');
  });
});
