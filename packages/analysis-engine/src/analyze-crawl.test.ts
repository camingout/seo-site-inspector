import { describe, expect, it } from 'vitest';
import { runCrawl } from '@seo-inspector/crawler';
import type { HttpFetchResult } from '@seo-inspector/crawler';
import { analyzeCrawlResult } from './analyze-crawl.js';

function response(url: string, status: number, text = '', contentType = 'text/html'): HttpFetchResult {
  const body = Buffer.from(text);
  return { requestedUrl: url, finalUrl: url, status, headers: { 'content-type': contentType }, body, text, redirectChain: [] };
}

describe('analyzeCrawlResult', () => {
  it('feeds crawled HTML into checks, scoring and report generation', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) => url.endsWith('/robots.txt')
        ? response(url, 404, '', 'text/plain')
        : response(url, 200, '<html><head></head><body><p>No title or headings</p></body></html>'),
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-crawl',
        siteUrl: 'https://example.com/',
        startedAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-18T00:02:00.000Z',
      crawl,
    });

    expect(result.report.audit.crawledPages).toBe(1);
    expect(result.report.audit.discoveredUrls).toBe(1);
    expect(result.report.findings.map((finding) => finding.check)).toEqual(
      expect.arrayContaining(['missing_title', 'missing_meta_description', 'missing_h1']),
    );
    expect(result.report.healthScore.overallScore).not.toBeNull();
  });
});
