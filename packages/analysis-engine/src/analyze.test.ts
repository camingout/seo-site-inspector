import { describe, expect, it } from 'vitest';
import type { CheckContext } from '@seo-inspector/checks-engine';
import { parseHtmlPage } from '@seo-inspector/crawler';
import { analyzeCrawledPages, analyzeParsedPage } from './analyze.js';

function page(url: string, overrides: Partial<CheckContext['page']> = {}): CheckContext {
  return {
    url,
    page: {
      title: 'A useful page title',
      metaDescription: 'A useful page description',
      canonical: url,
      metaRobots: null,
      headings: [{ level: 1, text: 'Page heading' }],
      images: [{ alt: 'A descriptive image', hasAlt: true }],
      semanticStructure: {
        elementCounts: { main: 1, article: 0 },
        landmarkCounts: { main: 1 },
        nestingIssues: [],
        sectionsWithoutHeading: 0,
        articlesWithoutHeading: 0,
      },
      diagnostics: {
        duplicateTitleElements: 0,
        duplicateMetaDescriptions: 0,
        duplicateCanonicals: 0,
        duplicateH1: 0,
      },
      ...overrides,
    },
  };
}

const audit = {
  id: 'audit-1',
  siteUrl: 'https://example.com/',
  startedAt: '2026-12-18T00:00:00.000Z',
  completedAt: '2026-12-18T00:01:00.000Z',
  totalPages: 2,
  discoveredUrls: 2,
  crawledPages: 2,
};

describe('analyzeCrawledPages', () => {
  it('connects page checks, health scoring and report generation', () => {
    const result = analyzeCrawledPages({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      pages: [
        page('https://example.com/'),
        page('https://example.com/about/', {
          title: null,
          metaDescription: null,
          headings: [],
          images: [{ alt: null, hasAlt: false }],
        }),
      ],
    });

    expect(result.checkResults.length).toBeGreaterThan(0);
    expect(result.report.summary.totalChecks).toBe(result.checkResults.length);
    expect(result.report.summary.failedChecks).toBeGreaterThan(0);
    expect(result.report.summary.affectedPages).toBe(2);
    expect(result.report.findings.map((finding) => finding.check)).toEqual(
      expect.arrayContaining([
        'missing_title',
        'missing_meta_description',
        'missing_h1',
        'images_missing_alt',
        'meta_description_quality',
      ]),
    );
    expect(result.report.healthScore.overallScore).not.toBeNull();
  });

  it('keeps parsed-page findings equivalent to the ordinary audit pipeline', () => {
    const parsed = parseHtmlPage(
      '<html lang="uk"><head><title>Example page</title><meta name="description" content="A useful description"><link rel="canonical" href="https://example.com/page/"></head><body><main><h1>Example heading</h1></main></body></html>',
      'https://example.com/page/',
    );
    const pageAnalysis = analyzeParsedPage(parsed);
    const ordinaryAudit = analyzeCrawledPages({
      audit: { ...audit, totalPages: 1, discoveredUrls: 1, crawledPages: 1 },
      generatedAt: '2026-12-18T00:02:00.000Z',
      pages: [pageAnalysis.context],
    });

    expect(pageAnalysis.checkResults).toEqual(ordinaryAudit.checkResults);
  });

  it('respects selected check configuration', () => {
    const result = analyzeCrawledPages({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      pages: [page('https://example.com/', { title: null, metaDescription: null })],
      checkOptions: { enabledChecks: ['missing_title'] },
    });

    expect(result.checkResults.map((check) => check.check)).toEqual(['missing_title']);
    expect(result.report.summary.totalChecks).toBe(1);
    expect(result.report.findings).toHaveLength(1);
  });

  it('supports an audit with no successfully parsed pages', () => {
    const result = analyzeCrawledPages({
      audit: { ...audit, totalPages: 0, crawledPages: 0 },
      generatedAt: '2026-12-18T00:02:00.000Z',
      pages: [],
    });

    expect(result.checkResults).toEqual([]);
    expect(result.report.summary.totalChecks).toBe(0);
    expect(result.report.healthScore.overallScore).toBeNull();
  });
});
