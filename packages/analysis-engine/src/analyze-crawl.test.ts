import { describe, expect, it } from 'vitest';
import { parseHtmlPage, runCrawl } from '@seo-inspector/crawler';
import type { HttpFetchResult } from '@seo-inspector/crawler';
import type { CheckResult } from '@seo-inspector/checks-engine';
import {
  analyzeCrawlResult,
  extractAffectedSourceUrls,
  resolveRelationshipScoringOwner,
} from './analyze-crawl.js';
import { uberemServicePageSource } from './intelligent-express/real-page-replay-fixtures.js';

function response(
  url: string,
  status: number,
  text = '',
  contentType = 'text/html',
): HttpFetchResult {
  const body = Buffer.from(text);
  return {
    requestedUrl: url,
    finalUrl: url,
    status,
    headers: { 'content-type': contentType },
    body,
    text,
    redirectChain: [],
  };
}

function relationshipCheck(check: string, evidence: Record<string, unknown> = {}): CheckResult {
  return {
    check,
    category: 'url relationships',
    scope: 'site',
    severity: 'warning',
    status: 'failed',
    url: 'https://example.com/',
    message: 'Relationship finding',
    recommendation: null,
    evidence,
    ruleVersion: '1.0',
  };
}

describe('extractAffectedSourceUrls', () => {
  it('retains the source pages affected by relationship root causes', () => {
    const sourceUrl = 'https://example.com/uk/page';
    const targetUrl = 'https://example.com/en/page';

    expect(
      extractAffectedSourceUrls(
        relationshipCheck('seo_relationship_canonical_target_http_error', {
          sourceUrl,
          targetUrl,
        }),
      ),
    ).toEqual([sourceUrl]);
    expect(
      extractAffectedSourceUrls(
        relationshipCheck('seo_relationship_hreflang_reciprocity', {
          sourceUrl,
          targetUrl,
        }),
      ),
    ).toEqual([sourceUrl, targetUrl]);
    expect(
      extractAffectedSourceUrls(relationshipCheck('seo_relationship_sitemap_noindex')),
    ).toEqual(['https://example.com/']);
    expect(
      extractAffectedSourceUrls(
        relationshipCheck('seo_relationship_redirected_url', {
          references: [{ sourceUrl }, { sourceUrl: targetUrl }],
        }),
      ),
    ).toEqual([sourceUrl, targetUrl]);
  });
});

describe('resolveRelationshipScoringOwner', () => {
  it('maps confirmed relationship findings to shared score modules', () => {
    expect(
      resolveRelationshipScoringOwner(
        relationshipCheck('seo_relationship_canonical_target_http_error'),
      ),
    ).toBe('canonical');
    expect(
      resolveRelationshipScoringOwner(relationshipCheck('seo_relationship_hreflang_reciprocity')),
    ).toBe('international_seo');
    expect(
      resolveRelationshipScoringOwner(relationshipCheck('seo_relationship_language_conflict')),
    ).toBe('international_seo');
    expect(
      resolveRelationshipScoringOwner(
        relationshipCheck('seo_relationship_internal_link_target_http_error'),
      ),
    ).toBe('internal_links');
    expect(
      resolveRelationshipScoringOwner(relationshipCheck('seo_relationship_sitemap_noindex')),
    ).toBe('sitemap');
    expect(
      resolveRelationshipScoringOwner(
        relationshipCheck('seo_relationship_sitemap_hreflang_canonical_mismatch'),
      ),
    ).toBe('international_seo');
  });

  it('uses the relationship signal type for redirected URLs', () => {
    expect(
      resolveRelationshipScoringOwner(
        relationshipCheck('seo_relationship_redirected_url', {
          signalTypes: ['canonical', 'hreflang'],
        }),
      ),
    ).toBe('canonical');
    expect(
      resolveRelationshipScoringOwner(
        relationshipCheck('seo_relationship_redirected_url', {
          signalTypes: ['internal-link'],
        }),
      ),
    ).toBe('internal_links');
    expect(
      resolveRelationshipScoringOwner(
        relationshipCheck('seo_relationship_redirected_url', {
          signalTypes: ['sitemap'],
        }),
      ),
    ).toBe('sitemap');
  });
});

describe('analyzeCrawlResult', () => {
  it('runs bounded page-role scoring in memory without adding it to the report or Health Score', async () => {
    const crawl = await runCrawl(
      { startUrl: uberemServicePageSource.url, mode: 'crawl', maxPages: 1 },
      async (url) =>
        url.endsWith('/robots.txt')
          ? response(url, 404, '', 'text/plain')
          : response(url, 200, uberemServicePageSource.html),
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-iea-shadow-uberem',
        siteUrl: uberemServicePageSource.url,
        startedAt: '2026-12-26T00:00:00.000Z',
        completedAt: '2026-12-26T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-26T00:02:00.000Z',
      crawl,
    });

    expect(result.ieaShadow).toMatchObject({
      mode: 'shadow',
      status: 'completed',
      maxUrlBudget: 25,
      evaluatedPageCount: 1,
    });
    expect(result.ieaShadow?.evaluations[0]).toMatchObject({
      selectedRole: 'service_detail',
      hardGatesPassed: true,
      abstentionReason: null,
    });
    expect(result.report).not.toHaveProperty('ieaShadow');
    expect(result.report.healthScore).toBeDefined();
    expect(result.checkResults.length).toBeGreaterThan(0);
  });

  it('skips an oversized ordinary inventory instead of choosing an arbitrary first-25 sample', async () => {
    const seed = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', maxPages: 1 },
      async (url) =>
        url.endsWith('/robots.txt')
          ? response(url, 404, '', 'text/plain')
          : response(
              url,
              200,
              '<html lang="uk"><body><main><h1>Головна</h1><p>Загальний вміст сторінки.</p></main></body></html>',
            ),
    );
    const pages = Array.from({ length: 26 }, (_, index) => {
      const url = `https://example.com/page-${String(index + 1).padStart(2, '0')}/`;
      const parsed = parseHtmlPage(
        '<html lang="uk"><body><main><h1>Сторінка</h1><p>Загальний вміст сторінки.</p></main></body></html>',
        url,
      );
      return {
        requestedUrl: url,
        finalUrl: url,
        depth: 0,
        status: 200,
        contentType: 'text/html',
        redirectChain: [],
        parsed,
        error: null,
        skipReason: null,
      };
    });
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-iea-shadow-over-budget',
        siteUrl: 'https://example.com/',
        startedAt: '2026-12-26T00:00:00.000Z',
        completedAt: '2026-12-26T00:01:00.000Z',
        totalPages: 26,
        discoveredUrls: 26,
        crawledPages: 26,
      },
      generatedAt: '2026-12-26T00:02:00.000Z',
      crawl: { ...seed, pages },
    });

    expect(result.ieaShadow).toMatchObject({
      mode: 'shadow',
      status: 'skipped',
      maxUrlBudget: 25,
      evaluatedPageCount: 0,
      skippedReason: 'inventory_exceeds_budget',
    });
    expect(result.ieaShadow?.evaluations).toEqual([]);
  });

  it('reports hreflang-only representatives admitted during Template Deep Audit discovery', async () => {
    const sitemap =
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc></url></urlset>';
    const alternates = [
      '<link rel="alternate" hreflang="uk" href="/uk/">',
      '<link rel="alternate" hreflang="ru" href="/ru/">',
    ].join('');
    const crawl = await runCrawl(
      {
        startUrl: 'https://example.com/',
        mode: 'combined',
        allowExpressFallback: false,
        templateDeepAudit: true,
      },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml')
          return response(url, 200, sitemap, 'application/xml');
        if (url === 'https://example.com/')
          return response(
            url,
            200,
            '<html lang="uk"><head>' + alternates + '</head><body><h1>Головна</h1></body></html>',
          );
        if (url === 'https://example.com/uk/')
          return response(
            url,
            200,
            '<html lang="uk"><head><link rel="alternate" hreflang="uk" href="/uk/"><link rel="alternate" hreflang="ru" href="/ru/"></head><body><h1>Українська</h1></body></html>',
          );
        if (url === 'https://example.com/ru/')
          return response(
            url,
            200,
            '<html lang="ru"><head><link rel="alternate" hreflang="ru" href="/ru/"><link rel="alternate" hreflang="uk" href="/uk/"></head><body><h1>Русский</h1></body></html>',
          );
        throw new Error('Unexpected URL: ' + url);
      },
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-template-hreflang-only',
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

    const template = result.report.audit.templateAudit?.templates.find((item) => item.key === '/');
    expect(result.report.audit.auditType).toBe('template_deep');
    expect(template?.selectedUrls).toEqual(
      expect.arrayContaining([
        'https://example.com/',
        'https://example.com/uk/',
        'https://example.com/ru/',
      ]),
    );
    expect(template?.checkedUrls).toEqual(
      expect.arrayContaining(['https://example.com/uk/', 'https://example.com/ru/']),
    );
    expect(template?.hreflangOnlyUrls).toEqual([
      'https://example.com/ru/',
      'https://example.com/uk/',
    ]);
    expect(result.report.audit.templateAudit?.checkedUrlCount).toBe(3);
  });

  it('passes hreflang reciprocity when crawled language pages link back with the source language', async () => {
    const requested: string[] = [];
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/uk/', mode: 'crawl', concurrency: 1 },
      async (url) => {
        requested.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/uk/')
          return response(
            url,
            200,
            '<html lang="uk"><head><link rel="alternate" hreflang="uk" href="/uk/"><link rel="alternate" hreflang="ru" href="/ru/"></head><body><h1>Українська</h1></body></html>',
          );
        if (url === 'https://example.com/ru/')
          return response(
            url,
            200,
            '<html lang="ru"><head><link rel="alternate" hreflang="ru" href="/ru/"><link rel="alternate" hreflang="uk" href="/uk/"></head><body><h1>Русский</h1></body></html>',
          );
        throw new Error('Unexpected URL: ' + url);
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-hreflang-reciprocal',
        siteUrl: 'https://example.com/uk/',
        startedAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-18T00:02:00.000Z',
      crawl,
    });
    expect(requested).toContain('https://example.com/ru/');
    expect(result.checkResults.find((item) => item.check === 'hreflang_reciprocity')).toMatchObject(
      { status: 'passed', evidence: { issueCount: 0, unknownCount: 0, additionalFetches: 0 } },
    );
  });

  it('validates x-default targets using the source document language for the reverse reference', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/uk/', mode: 'crawl', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/uk/')
          return response(
            url,
            200,
            '<html lang="uk"><head><link rel="alternate" hreflang="uk" href="/uk/"><link rel="alternate" hreflang="x-default" href="/default/"></head><body><h1>Українська</h1></body></html>',
          );
        if (url === 'https://example.com/default/')
          return response(
            url,
            200,
            '<html lang="en"><head><link rel="alternate" hreflang="en" href="/default/"><link rel="alternate" hreflang="uk" href="/uk/"></head><body><h1>Default</h1></body></html>',
          );
        throw new Error('Unexpected URL: ' + url);
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-hreflang-x-default',
        siteUrl: 'https://example.com/uk/',
        startedAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-18T00:02:00.000Z',
      crawl,
    });
    expect(result.checkResults.find((item) => item.check === 'hreflang_reciprocity')).toMatchObject(
      { status: 'passed', evidence: { issueCount: 0, unknownCount: 0 } },
    );
  });

  it('fails hreflang reciprocity when a fetched target omits the reverse reference', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/uk/', mode: 'crawl', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/uk/')
          return response(
            url,
            200,
            '<html lang="uk"><head><link rel="alternate" hreflang="uk" href="/uk/"><link rel="alternate" hreflang="ru" href="/ru/"></head><body><h1>Українська</h1></body></html>',
          );
        if (url === 'https://example.com/ru/')
          return response(
            url,
            200,
            '<html lang="ru"><head><link rel="alternate" hreflang="ru" href="/ru/"></head><body><h1>Русский</h1></body></html>',
          );
        throw new Error('Unexpected URL: ' + url);
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-hreflang-no-reverse',
        siteUrl: 'https://example.com/uk/',
        startedAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-18T00:02:00.000Z',
      crawl,
    });
    expect(result.checkResults.find((item) => item.check === 'hreflang_reciprocity')).toMatchObject(
      {
        status: 'failed',
        evidence: {
          issueCount: 1,
          issues: [expect.objectContaining({ reason: 'missing_reverse_reference' })],
        },
      },
    );
  });

  it('does not fail hreflang reciprocity when a target page was not crawled', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/uk/', mode: 'crawl', maxPages: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        return response(
          url,
          200,
          '<html lang="uk"><head><link rel="alternate" hreflang="uk" href="/uk/"><link rel="alternate" hreflang="ru" href="/ru/"></head><body><h1>Українська</h1></body></html>',
        );
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-hreflang-unknown-target',
        siteUrl: 'https://example.com/uk/',
        startedAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-18T00:02:00.000Z',
      crawl,
    });
    expect(result.checkResults.find((item) => item.check === 'hreflang_reciprocity')).toMatchObject(
      {
        status: 'insufficient_data',
        evidence: { issueCount: 0, unknownCount: 1, additionalFetches: 0 },
      },
    );
  });

  it('fails hreflang reciprocity when the reverse language does not match the source document language', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/uk/', mode: 'crawl', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/uk/')
          return response(
            url,
            200,
            '<html lang="uk"><head><link rel="alternate" hreflang="uk" href="/uk/"><link rel="alternate" hreflang="ru" href="/ru/"></head><body><h1>Українська</h1></body></html>',
          );
        if (url === 'https://example.com/ru/')
          return response(
            url,
            200,
            '<html lang="ru"><head><link rel="alternate" hreflang="ru" href="/ru/"><link rel="alternate" hreflang="en" href="/uk/"></head><body><h1>Русский</h1></body></html>',
          );
        throw new Error('Unexpected URL: ' + url);
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-hreflang-language-mismatch',
        siteUrl: 'https://example.com/uk/',
        startedAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-18T00:02:00.000Z',
      crawl,
    });
    expect(result.checkResults.find((item) => item.check === 'hreflang_reciprocity')).toMatchObject(
      {
        status: 'failed',
        evidence: {
          issueCount: 1,
          issues: [
            expect.objectContaining({
              reason: 'reverse_language_mismatch',
              expectedSourceLanguage: 'uk',
            }),
          ],
        },
      },
    );
  });

  it('uses the self hreflang language instead of a conflicting HTML lang for reciprocity', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/en/', mode: 'crawl', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/en/')
          return response(
            url,
            200,
            '<html lang="uk"><head><link rel="alternate" hreflang="uk" href="/"><link rel="alternate" hreflang="en" href="/en/"></head><body><h1>English</h1></body></html>',
          );
        if (url === 'https://example.com/')
          return response(
            url,
            200,
            '<html lang="uk"><head><link rel="alternate" hreflang="uk" href="/"><link rel="alternate" hreflang="en" href="/en/"></head><body><h1>Українська</h1></body></html>',
          );
        throw new Error('Unexpected URL: ' + url);
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-hreflang-html-lang-conflict',
        siteUrl: 'https://example.com/en/',
        startedAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-18T00:02:00.000Z',
      crawl,
    });
    expect(result.checkResults.find((item) => item.check === 'hreflang_reciprocity')).toMatchObject(
      { status: 'passed', evidence: { issueCount: 0, unknownCount: 0 } },
    );
    expect(
      result.checkResults.find((item) => item.check === 'html_lang_consistency'),
    ).toMatchObject({ status: 'failed', evidence: { htmlLang: 'uk', expectedLanguage: 'en' } });
  });

  it('uses the source page self hreflang language when HTML lang is missing', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/uk/', mode: 'crawl', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/uk/')
          return response(
            url,
            200,
            '<html><head><link rel="alternate" hreflang="uk" href="/uk/"><link rel="alternate" hreflang="ru" href="/ru/"></head><body><h1>Українська</h1></body></html>',
          );
        if (url === 'https://example.com/ru/')
          return response(
            url,
            200,
            '<html lang="ru"><head><link rel="alternate" hreflang="ru" href="/ru/"><link rel="alternate" hreflang="uk" href="/uk/"></head><body><h1>Русский</h1></body></html>',
          );
        throw new Error('Unexpected URL: ' + url);
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-hreflang-no-source-language',
        siteUrl: 'https://example.com/uk/',
        startedAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-18T00:02:00.000Z',
      crawl,
    });
    expect(result.checkResults.find((item) => item.check === 'hreflang_reciprocity')).toMatchObject(
      { status: 'passed', evidence: { issueCount: 0, unknownCount: 0 } },
    );
  });

  it('does not treat HTTP 206 Partial Content as a complete HTML page', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) =>
        url.endsWith('/robots.txt')
          ? response(url, 404, '', 'text/plain')
          : response(
              url,
              206,
              '<html><head><title>Partial</title></head><body><h1>Partial</h1></body></html>',
            ),
    );

    expect(crawl.pages).toHaveLength(1);
    expect(crawl.pages[0]).toMatchObject({
      status: 206,
      parsed: null,
      skipReason: 'HTTP 206 Partial Content; response is incomplete and was not parsed.',
    });

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-partial-content',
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

    expect(result.report.audit.crawledPages).toBe(0);
    expect(result.checkResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          check: 'crawl_partial_content_responses',
          category: 'crawl',
          severity: 'warning',
          status: 'failed',
          evidence: expect.objectContaining({ responseCount: 1 }),
        }),
      ]),
    );
  });

  it.each([
    { status: 302, contentType: 'text/html', label: '3xx without a followed redirect' },
    { status: 200, contentType: 'application/pdf', label: 'successful non-HTML response' },
  ])('marks $label as incomplete page evidence', async ({ status, contentType }) => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) =>
        url.endsWith('/robots.txt')
          ? response(url, 404, '', 'text/plain')
          : response(url, status, 'not an analyzable HTML document', contentType),
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-unusable-document',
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
    expect(result.checkResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          check: 'crawl_unusable_document_responses',
          status: 'failed',
          evidence: expect.objectContaining({ responseCount: 1 }),
        }),
        expect.objectContaining({
          check: 'duplicate_title_across_pages',
          status: 'insufficient_data',
          evidence: expect.objectContaining({ crawlComplete: false }),
        }),
      ]),
    );
  });

  it('matches fragment links to their normalized crawled page', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/') {
          return response(
            url,
            200,
            '<html><head><title>Home</title></head><body><a href="/page#details">Details</a></body></html>',
          );
        }
        if (url === 'https://example.com/page') {
          return response(
            url,
            200,
            '<html><head><title>Page</title></head><body><h1>Page</h1></body></html>',
          );
        }
        throw new Error('Unexpected URL: ' + url);
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-fragment-link',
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
    expect(result.checkResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          check: 'internal_link_target_status',
          status: 'passed',
          url: 'https://example.com/page',
        }),
      ]),
    );
    expect(result.checkResults).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          check: 'internal_link_not_crawled',
          url: 'https://example.com/page',
        }),
      ]),
    );
  });

  it('feeds crawled HTML into checks, scoring and report generation', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) =>
        url.endsWith('/robots.txt')
          ? response(url, 404, '', 'text/plain')
          : response(
              url,
              200,
              '<html><head></head><body><p>No title or headings</p></body></html>',
            ),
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
    expect(result.report.audit).toMatchObject({
      totalPages: 1,
      attemptedUrls: 1,
      completedUrls: 1,
      failedUrls: 0,
      skippedUrls: 0,
      httpErrorUrls: 0,
    });
    expect(result.report.findings.map((finding) => finding.check)).toEqual(
      expect.arrayContaining(['missing_title', 'missing_meta_description', 'missing_h1']),
    );
    expect(result.report.healthScore.overallScore).not.toBeNull();
  });
  it('reports sitemap duplicates, canonical and noindex issues without refetching URLs', async () => {
    const requested: string[] = [];
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        requested.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url><url><loc>https://example.com/page#part</loc></url></urlset>',
            'application/xml',
          );
        }
        if (url === 'https://example.com/page') {
          return response(
            url,
            200,
            '<html><head><link rel="canonical" href="https://example.com/other"><meta name="robots" content="noindex"></head><body><h1>Page</h1></body></html>',
          );
        }
        return response(
          url,
          200,
          '<html><head><title>Home</title></head><body><h1>Home</h1></body></html>',
        );
      },
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-sitemap',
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

    expect(requested.filter((url) => url === 'https://example.com/page')).toHaveLength(1);
    expect(result.checkResults.map((item) => item.check)).toEqual(
      expect.arrayContaining([
        'sitemap_duplicate_urls',
        'sitemap_url_http_status',
        'sitemap_url_canonical_mismatch',
        'sitemap_url_noindex',
      ]),
    );
    expect(result.report.findings.map((item) => item.check)).toEqual(
      expect.arrayContaining([
        'sitemap_duplicate_urls',
        'sitemap_url_canonical_mismatch',
        'sitemap_url_noindex',
      ]),
    );
    expect(
      result.checkResults.find((item) => item.check === 'sitemap_duplicate_urls'),
    ).toMatchObject({
      status: 'failed',
      scope: 'site',
      evidence: { duplicateGroups: 1 },
    });
  });

  it('scores failed HTTP statuses for sitemap URLs in the sitemap module', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/gone</loc></url><url><loc>https://example.com/noindex</loc></url></urlset>',
            'application/xml',
          );
        }
        if (url.endsWith('/gone')) return response(url, 404, 'Not found', 'text/plain');
        if (url.endsWith('/noindex')) {
          return response(
            url,
            200,
            '<html><head><meta name="robots" content="noindex"><title>Noindex</title></head><body><h1>Noindex</h1></body></html>',
          );
        }
        return response(
          url,
          200,
          '<html><head><title>Home</title></head><body><h1>Home</h1></body></html>',
        );
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-sitemap-http-status',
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

    expect(
      result.checkResults.find(
        (item) =>
          item.check === 'sitemap_url_http_status' && item.url === 'https://example.com/gone',
      ),
    ).toMatchObject({ status: 'failed', severity: 'error' });
    expect(
      result.report.healthScore.modules.find((module) => module.module === 'sitemap')?.penalty,
    ).toBeGreaterThan(0);
    expect(
      result.report.healthScore.modules.find((module) => module.module === 'sitemap')?.failedChecks,
    ).toBe(1);
    expect(
      result.report.healthScore.modules.find(
        (module) => module.module === 'crawlability_indexability',
      )?.penalty ?? 0,
    ).toBe(0);
  });

  it('reuses redirect destination facts for sitemap entries without refetching or reparsing', async () => {
    const requested: string[] = [];
    const landingUrl = 'https://example.com/z-landing';
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', concurrency: 1 },
      async (url) => {
        requested.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a-old</loc></url><url><loc>https://example.com/z-landing</loc></url></urlset>',
            'application/xml',
          );
        }
        if (url === 'https://example.com/a-old') {
          const result = response(
            url,
            200,
            '<html><head><link rel="canonical" href="https://example.com/canonical"><meta name="robots" content="noindex"></head><body><h1>Landing</h1></body></html>',
          );
          result.finalUrl = landingUrl;
          result.redirectChain = [{ from: url, to: landingUrl, status: 301 }];
          return result;
        }
        return response(
          url,
          200,
          '<html><head><title>Home</title></head><body><h1>Home</h1></body></html>',
        );
      },
    );

    const landingPage = crawl.pages.find((page) => page.requestedUrl === landingUrl);
    expect(landingPage).toMatchObject({
      status: 200,
      finalUrl: landingUrl,
      parsed: null,
      skipReason: 'URL was already processed as the final destination of another request.',
    });
    expect(requested.filter((url) => url === landingUrl)).toHaveLength(0);

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-redirect-destination',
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

    expect(
      result.checkResults.find(
        (item) => item.check === 'sitemap_url_http_status' && item.url === landingUrl,
      ),
    ).toMatchObject({ status: 'passed', evidence: { status: 200 } });
    expect(
      result.checkResults.find(
        (item) => item.check === 'sitemap_url_canonical_mismatch' && item.url === landingUrl,
      ),
    ).toMatchObject({ status: 'failed', evidence: { canonical: 'https://example.com/canonical' } });
    expect(
      result.checkResults.find(
        (item) => item.check === 'sitemap_url_noindex' && item.url === landingUrl,
      ),
    ).toMatchObject({ status: 'failed', evidence: { metaRobots: 'noindex' } });
  });

  it('marks sitemap coverage incomplete when the analysis input still has pending queue items', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc></url></urlset>',
            'application/xml',
          );
        }
        return response(
          url,
          200,
          '<html><head><title>Home</title></head><body><h1>Home</h1></body></html>',
        );
      },
    );
    const partialCrawl = {
      ...crawl,
      queue: crawl.queue.map((item) => ({ ...item, status: 'queued' as const })),
      counts: { ...crawl.counts, completed: 0, queued: crawl.queue.length },
    };

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-partial-queue',
        siteUrl: 'https://example.com/',
        startedAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-18T00:02:00.000Z',
      crawl: partialCrawl,
    });

    expect(
      result.checkResults.find((item) => item.check === 'sitemap_discovered_url_coverage'),
    ).toMatchObject({ status: 'insufficient_data', evidence: { coverageComplete: false } });
    expect(
      result.checkResults.find((item) => item.check === 'duplicate_title_across_pages'),
    ).toMatchObject({ status: 'insufficient_data', evidence: { crawlComplete: false } });
  });

  it('includes ordinary crawl HTTP and network failures in the audit report', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/') {
          return response(
            url,
            200,
            '<html><body><a href="/missing">Missing</a><a href="/offline">Offline</a></body></html>',
          );
        }
        if (url.endsWith('/missing')) return response(url, 404, 'Not found', 'text/plain');
        throw new Error('Connection reset');
      },
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-crawl-errors',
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

    const finding = result.checkResults.find((item) => item.check === 'crawl_page_errors');
    expect(finding).toMatchObject({
      status: 'failed',
      scope: 'site',
      severity: 'error',
      evidence: { failureCount: 2 },
    });
    expect(finding?.evidence.failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ requestedUrl: 'https://example.com/missing', status: 404 }),
        expect.objectContaining({
          requestedUrl: 'https://example.com/offline',
          error: 'Connection reset',
        }),
      ]),
    );
    expect(result.report.findings.map((item) => item.check)).toEqual(
      expect.arrayContaining(['crawl_page_errors', 'crawl_http_status_availability']),
    );
    expect(
      result.report.healthScore.modules.find(
        (module) => module.module === 'http_status_availability',
      ),
    ).toMatchObject({
      status: 'passed',
      totalChecks: 1,
      testedChecks: 1,
      failedChecks: 0,
      penalty: 0,
    });
    expect(
      result.report.healthScore.modules.find((module) => module.module === 'internal_links')
        ?.penalty,
    ).toBeGreaterThan(0);
    expect(result.report.audit).toMatchObject({
      attemptedUrls: 3,
      completedUrls: 2,
      failedUrls: 1,
      skippedUrls: 0,
      httpErrorUrls: 1,
    });
  });

  it('scores successful HTTP responses so the availability module is not N/A', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/') {
          return response(
            url,
            200,
            '<html><body><a href="/about">About</a><h1>Home</h1></body></html>',
          );
        }
        return response(url, 200, '<html><body><h1>About</h1></body></html>');
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-http-success',
        siteUrl: 'https://example.com/',
        startedAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-18T00:02:00.000Z',
      crawl: { ...crawl, sitemap: null },
    });

    expect(
      result.checkResults.filter((item) => item.check === 'crawl_http_status_availability'),
    ).toHaveLength(2);
    expect(
      result.checkResults
        .filter((item) => item.check === 'crawl_http_status_availability')
        .every((item) => item.status === 'passed'),
    ).toBe(true);
    expect(
      result.report.healthScore.modules.find(
        (module) => module.module === 'http_status_availability',
      ),
    ).toMatchObject({
      status: 'passed',
      score: 15,
      totalChecks: 2,
      testedChecks: 2,
      failedChecks: 0,
    });
    expect(
      result.report.healthScore.modules.find(
        (module) => module.module === 'crawlability_indexability',
      ),
    ).toMatchObject({ status: 'not_tested', totalChecks: 0, penalty: 0 });
  });

  it('reports URLs skipped by robots rules and crawl limits', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', maxDepth: 1, concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) {
          return response(url, 200, 'User-agent: *\nDisallow: /private', 'text/plain');
        }
        if (url.endsWith('/level-one')) {
          return response(url, 200, '<html><body><a href="/deeper">Deeper</a></body></html>');
        }
        return response(
          url,
          200,
          '<html><body><a href="/private">Private</a><a href="/level-one">Level one</a></body></html>',
        );
      },
    );

    // Robots-blocked and depth-limited links remain observable without queue rows.
    expect(crawl.queue.some((item) => item.url === 'https://example.com/deeper')).toBe(false);
    expect(crawl.queueSnapshot.overflowInternalLinkCount).toBe(1);
    expect(crawl.queueSnapshot.overflowInternalLinkSamples).toEqual([
      expect.objectContaining({
        url: 'https://example.com/deeper',
        reason: 'Maximum crawl depth reached',
      }),
    ]);
    expect(crawl.queue.some((item) => item.url === 'https://example.com/private')).toBe(false);
    expect(
      crawl.pages.find((page) => page.requestedUrl === 'https://example.com/')?.parsed?.links,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ resolvedUrl: 'https://example.com/private', isInternal: true }),
      ]),
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-crawl-skipped',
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

    const finding = result.checkResults.find((item) => item.check === 'crawl_skipped_urls');
    expect(finding).toMatchObject({
      status: 'failed',
      scope: 'site',
      severity: 'warning',
      message: 'Обмеження обходу або правила доступу вплинули на повноту перевірки URL',
      recommendation: expect.stringContaining('не є кількістю унікальних URL'),
      evidence: { skippedCount: 0, overflowInternalLinkCount: 1 },
    });
    expect(finding?.evidence.overflowInternalLinkSamples).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          url: 'https://example.com/deeper',
          reason: 'Maximum crawl depth reached',
        }),
      ]),
    );
    expect(result.report.findings.map((item) => item.check)).toContain('crawl_skipped_urls');
    expect(result.report.audit).toMatchObject({
      attemptedUrls: 2,
      completedUrls: 2,
      failedUrls: 0,
      skippedUrls: 0,
      httpErrorUrls: 0,
    });
  });

  it('reports a crawl blocked by unavailable robots policy', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) => {
        if (url.endsWith('/robots.txt')) throw new Error('robots unavailable');
        throw new Error('Page must not be requested');
      },
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-crawl-blocked',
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

    expect(result.checkResults.find((item) => item.check === 'crawl_blocked')).toMatchObject({
      status: 'failed',
      severity: 'error',
      evidence: { reason: expect.stringContaining('robots.txt could not be verified') },
    });
    expect(result.report.findings.map((item) => item.check)).toContain('crawl_blocked');
    expect(
      result.report.healthScore.modules.find(
        (module) => module.module === 'crawlability_indexability',
      ),
    ).toMatchObject({
      status: 'not_tested',
      totalChecks: 0,
      testedChecks: 0,
      insufficientDataChecks: 0,
      penalty: 0,
    });
  });

  it('detects X-Robots-Tag noindex on sitemap URLs', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml'))
          return response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc></url><url><loc>https://example.com/header-noindex</loc></url></urlset>',
            'application/xml',
          );
        const result = response(
          url,
          200,
          '<html><head><title>Page</title></head><body><h1>Page</h1></body></html>',
        );
        if (url.endsWith('/header-noindex'))
          result.headers['x-robots-tag'] = 'googlebot: noindex, nofollow';
        return result;
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-x-robots',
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
    expect(
      result.checkResults.find(
        (item) => item.check === 'sitemap_url_noindex' && item.url?.endsWith('/header-noindex'),
      ),
    ).toMatchObject({
      status: 'failed',
      evidence: { xRobotsTag: 'googlebot: noindex, nofollow', detectedIn: ['x_robots_tag'] },
    });
    expect(
      result.checkResults.find(
        (item) => item.check === 'sitemap_url_noindex' && item.url?.endsWith('/header-noindex'),
      )?.evidence.rootCauseId,
    ).toBe(
      result.checkResults.find(
        (item) =>
          item.check === 'seo_relationship_sitemap_noindex' &&
          item.evidence.targetUrl === 'https://example.com/header-noindex',
      )?.evidence.rootCauseId,
    );
    expect(
      result.checkResults.find(
        (item) =>
          item.check === 'page_indexability_directives' && item.url?.endsWith('/header-noindex'),
      ),
    ).toMatchObject({
      status: 'failed',
      evidence: { noindexInHeader: true },
    });
    expect(
      result.report.healthScore.modules.find(
        (module) => module.module === 'crawlability_indexability',
      )?.penalty,
    ).toBeGreaterThan(0);
    expect(
      result.report.healthScore.modules.find((module) => module.module === 'sitemap')?.penalty,
    ).toBe(0);
  });

  it('reports semantic articles that have no heading or accessible name', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) =>
        url.endsWith('/robots.txt')
          ? response(url, 404, '', 'text/plain')
          : response(
              url,
              200,
              '<html><head><title>Article page</title></head><body><main><article><p>Article content</p></article></main></body></html>',
            ),
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-article-heading',
        siteUrl: 'https://example.com/',
        startedAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-18T00:02:00.000Z',
      crawl: { ...crawl, sitemap: null },
    });

    expect(
      result.checkResults.find((item) => item.check === 'semantic_article_headings'),
    ).toMatchObject({
      status: 'failed',
      severity: 'recommendation',
      evidence: { articleCount: 1, articlesWithoutHeading: 1 },
    });
  });

  it('scores meta noindex on crawled pages even when the URL is not in a sitemap', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) =>
        url.endsWith('/robots.txt')
          ? response(url, 404, '', 'text/plain')
          : response(
              url,
              200,
              '<html><head><meta name="robots" content="noindex,follow"><title>Home</title></head><body><h1>Home</h1></body></html>',
            ),
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-meta-noindex',
        siteUrl: 'https://example.com/',
        startedAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-18T00:02:00.000Z',
      crawl: { ...crawl, sitemap: null },
    });

    expect(
      result.checkResults.find((item) => item.check === 'page_indexability_directives'),
    ).toMatchObject({
      status: 'failed',
      severity: 'warning',
      evidence: { metaRobots: 'noindex,follow', noindexInMeta: true, noindexInHeader: false },
    });
    expect(
      result.report.healthScore.modules.find(
        (module) => module.module === 'crawlability_indexability',
      ),
    ).toMatchObject({ status: 'not_tested', totalChecks: 0, penalty: 0, score: null });
  });

  it('includes duplicate child sitemap references in analysis and report findings', async () => {
    const requested: string[] = [];
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        requested.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            200,
            '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/child.xml</loc></sitemap><sitemap><loc>https://example.com/child.xml#again</loc></sitemap></sitemapindex>',
            'application/xml',
          );
        }
        if (url === 'https://example.com/child.xml') {
          return response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
            'application/xml',
          );
        }
        return response(
          url,
          200,
          '<html><head><title>Page</title></head><body><h1>Page</h1></body></html>',
        );
      },
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-duplicate-sitemaps',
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

    expect(requested.filter((url) => url === 'https://example.com/child.xml')).toHaveLength(1);
    expect(
      result.checkResults.find((item) => item.check === 'sitemap_duplicate_documents'),
    ).toMatchObject({
      status: 'failed',
      scope: 'site',
      evidence: { duplicateGroups: 1 },
    });
    expect(result.report.findings.map((item) => item.check)).toContain(
      'sitemap_duplicate_documents',
    );
  });

  it('reports sitemap document redirects in the integrated audit report', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml') {
          const result = response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
            'application/xml',
          );
          result.finalUrl = 'https://example.com/sitemaps/main.xml';
          result.redirectChain = [{ from: url, to: result.finalUrl, status: 301 }];
          return result;
        }
        return response(
          url,
          200,
          '<html><head><title>Page</title><link rel="canonical" href="https://example.com/page"></head><body><h1>Page</h1></body></html>',
        );
      },
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-sitemap-redirect',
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

    expect(
      result.checkResults.find((item) => item.check === 'sitemap_document_redirect'),
    ).toMatchObject({
      url: 'https://example.com/sitemap.xml',
      scope: 'site',
      severity: 'warning',
      status: 'failed',
      evidence: {
        finalUrl: 'https://example.com/sitemaps/main.xml',
        redirectCount: 1,
      },
    });
    expect(result.report.findings.map((item) => item.check)).toContain('sitemap_document_redirect');
  });

  it('scores sitemap page issues against processed HTML pages, not the full URL inventory', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) {
          return response(
            url,
            200,
            'User-agent: *\nDisallow: /blocked\nDisallow: /blocked-extra',
            'text/plain',
          );
        }
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc></url><url><loc>https://example.com/blocked</loc></url><url><loc>https://example.com/blocked-extra</loc></url></urlset>',
            'application/xml',
          );
        }
        return response(
          url,
          200,
          '<html><head><title>Home</title></head><body><a href="/blocked">Blocked</a><h1>Home</h1></body></html>',
        );
      },
    );

    expect(crawl.queue.length).toBeGreaterThan(
      crawl.pages.filter((page) => page.parsed !== null).length,
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-sitemap-score-denominator',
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

    const crawlabilityModule = result.report.healthScore.modules.find(
      (module) => module.module === 'crawlability_indexability',
    );
    expect(result.report.audit.crawledPages).toBe(1);
    expect(
      result.checkResults.find((item) => item.check === 'sitemap_url_fetchability'),
    ).toMatchObject({
      status: 'failed',
      scope: 'page',
      severity: 'warning',
      url: 'https://example.com/blocked',
    });
    expect(crawlabilityModule?.penalty).toBe(5.5);
    expect(
      result.report.healthScore.modules.find((module) => module.module === 'sitemap')?.penalty,
    ).toBe(0);
  });

  it('surfaces a truncated sitemap as a site-level report finding', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', maxPages: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/one</loc></url><url><loc>https://example.com/two</loc></url></urlset>',
            'application/xml',
          );
        }
        return response(
          url,
          200,
          '<html><head><title>Home</title></head><body><h1>Home</h1></body></html>',
        );
      },
    );

    // Exercise analysis of an explicitly incomplete sitemap inventory. The crawler's
    // page-queue limit no longer truncates sitemap discovery itself.
    if (crawl.sitemap) crawl.sitemap.truncated = true;
    expect(crawl.sitemap?.truncated).toBe(true);
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-truncated-sitemap',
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

    expect(result.checkResults.find((item) => item.check === 'sitemap_truncated')).toMatchObject({
      scope: 'site',
      severity: 'warning',
      status: 'failed',
    });
    expect(result.report.findings.map((item) => item.check)).toContain('sitemap_truncated');
  });

  it('surfaces duplicate page declarations in persisted audit analysis and report findings', async () => {
    const html =
      '<html><head><title>Page</title>' +
      '<meta name="description" content="First">' +
      '<meta name="description" content="Second">' +
      '<link rel="canonical" href="https://example.com/first">' +
      '<link rel="canonical" href="https://example.com/second">' +
      '</head><body><h1>First heading</h1><h1>Second heading</h1></body></html>';
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) =>
        url.endsWith('/robots.txt')
          ? response(url, 404, '', 'text/plain')
          : response(url, 200, html),
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-duplicate-page-declarations',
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

    expect(result.checkResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          check: 'duplicate_meta_description',
          status: 'failed',
          evidence: { duplicateCount: 1 },
        }),
        expect.objectContaining({
          check: 'duplicate_canonical',
          status: 'failed',
          evidence: { duplicateCount: 1 },
        }),
        expect.objectContaining({
          check: 'multiple_h1',
          status: 'failed',
          evidence: {
            h1Count: 2,
            duplicateCount: 1,
            headings: ['First heading', 'Second heading'],
          },
        }),
      ]),
    );
    expect(result.report.findings.map((finding) => finding.check)).toEqual(
      expect.arrayContaining(['duplicate_meta_description', 'duplicate_canonical', 'multiple_h1']),
    );
  });

  it('keeps sitemap metadata checks available when only the body traversal is truncated', async () => {
    const largeHtml =
      '<html><head><title>Page</title>' +
      '<link rel="canonical" href="https://example.com/other">' +
      '<meta name="robots" content="noindex"></head><body>' +
      '<div></div>'.repeat(100_010) +
      '</body></html>';
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
            'application/xml',
          );
        }
        return response(url, 200, largeHtml);
      },
    );

    const page = crawl.pages.find((item) => item.requestedUrl === 'https://example.com/page');
    expect(page?.parsed?.semanticStructure.traversalTruncated).toBe(true);

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-truncated-html-metadata',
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

    expect(
      result.checkResults.find(
        (item) => item.check === 'sitemap_url_canonical_mismatch' && item.url?.endsWith('/page'),
      ),
    ).toMatchObject({ status: 'failed', evidence: { metadataAvailable: true } });
    expect(
      result.checkResults.find(
        (item) => item.check === 'sitemap_url_noindex' && item.url?.endsWith('/page'),
      ),
    ).toMatchObject({ status: 'failed', evidence: { metadataAvailable: true } });
  }, 10_000);

  it('detects duplicate titles and descriptions across pages', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/') {
          return response(
            url,
            200,
            '<html><head><title>Shared title</title><meta name="description" content="Shared description"></head><body><a href="/one">One</a><a href="/two">Two</a></body></html>',
          );
        }
        return response(
          url,
          200,
          '<html><head><title>  SHARED   TITLE </title><meta name="description" content="Shared description"></head><body><h1>Page</h1></body></html>',
        );
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-cross-page-duplicates',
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

    expect(
      result.checkResults.find((item) => item.check === 'duplicate_title_across_pages'),
    ).toMatchObject({
      scope: 'site',
      status: 'failed',
      evidence: { duplicateGroups: 1, affectedPageCount: 3, analyzedPageCount: 3 },
    });
    expect(
      result.checkResults.find((item) => item.check === 'duplicate_meta_description_across_pages'),
    ).toMatchObject({
      scope: 'site',
      status: 'failed',
      evidence: { duplicateGroups: 1, affectedPageCount: 3, analyzedPageCount: 3 },
    });
    expect(result.report.findings.map((finding) => finding.check)).toEqual(
      expect.arrayContaining([
        'duplicate_title_across_pages',
        'duplicate_meta_description_across_pages',
      ]),
    );
  });

  it('respects enabled and disabled check filters for cross-page metadata checks', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', concurrency: 1 },
      async (url) =>
        url.endsWith('/robots.txt')
          ? response(url, 404, '', 'text/plain')
          : response(
              url,
              200,
              '<html><head><title>Shared title</title><meta name="description" content="Shared description"></head><body><a href="/child">Child</a></body></html>',
            ),
    );
    const input = {
      audit: {
        id: 'audit-cross-page-filter',
        siteUrl: 'https://example.com/',
        startedAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-18T00:02:00.000Z',
      crawl,
    };

    const enabledOnly = analyzeCrawlResult({
      ...input,
      checkOptions: { enabledChecks: ['missing_title'] },
    });
    expect(enabledOnly.checkResults.map((item) => item.check)).not.toEqual(
      expect.arrayContaining([
        'duplicate_title_across_pages',
        'duplicate_meta_description_across_pages',
      ]),
    );

    const disabledOne = analyzeCrawlResult({
      ...input,
      checkOptions: { disabledChecks: ['duplicate_title_across_pages'] },
    });
    expect(
      disabledOne.checkResults.some((item) => item.check === 'duplicate_title_across_pages'),
    ).toBe(false);
    expect(
      disabledOne.checkResults.some(
        (item) => item.check === 'duplicate_meta_description_across_pages',
      ),
    ).toBe(true);
  });

  it('does not report clean cross-page metadata checks as passed when crawl coverage is incomplete', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', maxDepth: 0, concurrency: 1 },
      async (url) =>
        url.endsWith('/robots.txt')
          ? response(url, 404, '', 'text/plain')
          : response(
              url,
              200,
              '<html><head><title>Unique title</title><meta name="description" content="Unique description"></head><body><a href="/not-crawled">Not crawled</a></body></html>',
            ),
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-incomplete-cross-page-duplicates',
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

    expect(
      result.checkResults.find((item) => item.check === 'duplicate_title_across_pages'),
    ).toMatchObject({
      scope: 'site',
      status: 'insufficient_data',
      evidence: { duplicateGroups: 0, crawlComplete: false },
    });
    expect(
      result.checkResults.find((item) => item.check === 'duplicate_meta_description_across_pages'),
    ).toMatchObject({
      scope: 'site',
      status: 'insufficient_data',
      evidence: { duplicateGroups: 0, crawlComplete: false },
    });
  });

  it('checks observed internal links against crawl results without refetching targets', async () => {
    const requested: string[] = [];
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', concurrency: 1 },
      async (url) => {
        requested.push(url);
        if (url.endsWith('/robots.txt'))
          return response(url, 200, 'User-agent: *\nDisallow: /private', 'text/plain');
        if (url.endsWith('/broken')) return response(url, 404, 'Not found', 'text/plain');
        if (url.endsWith('/redirect')) {
          const result = response(url, 200, '<html><body><h1>Moved</h1></body></html>');
          result.finalUrl = 'https://example.com/landing';
          result.redirectChain = [{ from: url, to: result.finalUrl, status: 301 }];
          return result;
        }
        return response(
          url,
          200,
          '<html><head><title>Home page</title></head><body>' +
            '<a href="/broken">Broken\n    page</a><a href="/broken">Broken again</a>' +
            '<a href="/redirect">Redirect</a><a href="/private">Private</a></body></html>',
        );
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-internal-links',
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
    expect(requested.filter((url) => url === 'https://example.com/broken')).toHaveLength(1);
    expect(requested.filter((url) => url === 'https://example.com/redirect')).toHaveLength(1);
    expect(requested.some((url) => url === 'https://example.com/private')).toBe(false);
    expect(result.checkResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          check: 'internal_link_broken',
          status: 'failed',
          url: 'https://example.com/broken',
          evidence: expect.objectContaining({
            sourceUrl: 'https://example.com/',
            occurrences: 2,
            anchorTexts: ['Broken page', 'Broken again'],
          }),
        }),
        expect.objectContaining({
          check: 'internal_link_redirect',
          status: 'failed',
          url: 'https://example.com/redirect',
        }),
        expect.objectContaining({
          check: 'internal_link_target_blocked',
          status: 'failed',
          url: 'https://example.com/private',
        }),
      ]),
    );
    expect(result.report.findings.map((finding) => finding.check)).toEqual(
      expect.arrayContaining([
        'internal_link_broken',
        'internal_link_redirect',
        'internal_link_target_blocked',
      ]),
    );
    expect(
      result.checkResults.find(
        (item) =>
          item.check === 'internal_link_broken' &&
          item.evidence.targetUrl === 'https://example.com/missing',
      )?.evidence.rootCauseId,
    ).toBe(
      result.checkResults.find(
        (item) =>
          item.check === 'seo_relationship_internal_link_target_http_error' &&
          item.evidence.targetUrl === 'https://example.com/missing',
      )?.evidence.rootCauseId,
    );
    expect(
      result.report.healthScore.modules.find((module) => module.module === 'internal_links')
        ?.penalty,
    ).toBeGreaterThan(0);
    expect(
      result.report.healthScore.modules.find(
        (module) => module.module === 'crawlability_indexability',
      )?.penalty,
    ).toBeGreaterThan(0);
  });
  it.each([300, 302])(
    'does not mark an unresolved HTTP %i response as a healthy internal link target',
    async (status) => {
      const crawl = await runCrawl(
        { startUrl: 'https://example.com/', mode: 'crawl', concurrency: 1 },
        async (url) => {
          if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
          if (url === 'https://example.com/') {
            return response(
              url,
              200,
              '<html><head><title>Home</title></head><body><a href="/unresolved">Unresolved destination</a></body></html>',
            );
          }
          if (url === 'https://example.com/unresolved') {
            return response(
              url,
              status,
              'Redirect response without a Location header',
              'text/plain',
            );
          }
          throw new Error('Unexpected URL: ' + url);
        },
      );

      const result = analyzeCrawlResult({
        audit: {
          id: 'audit-unresolved-redirect-' + status,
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

      expect(result.checkResults).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            check: 'internal_link_redirect',
            severity: 'warning',
            status: 'failed',
            url: 'https://example.com/unresolved',
            evidence: expect.objectContaining({ targetStatus: status, redirectChain: [] }),
          }),
        ]),
      );
      expect(result.checkResults).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            check: 'internal_link_target_status',
            status: 'passed',
            url: 'https://example.com/unresolved',
          }),
        ]),
      );
    },
  );

  it.each([204, 205, 304])(
    'does not treat HTTP %i without a page representation as a healthy internal link target',
    async (status) => {
      const crawl = await runCrawl(
        { startUrl: 'https://example.com/', mode: 'crawl', concurrency: 1 },
        async (url) => {
          if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
          if (url === 'https://example.com/') {
            return response(
              url,
              200,
              '<html><head><title>Home</title></head><body><a href="/empty">Empty destination</a></body></html>',
            );
          }
          if (url === 'https://example.com/empty') return response(url, status, '', 'text/html');
          throw new Error('Unexpected URL: ' + url);
        },
      );

      const result = analyzeCrawlResult({
        audit: {
          id: 'audit-empty-response-' + status,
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

      expect(result.checkResults).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            check: 'internal_link_target_status',
            severity: 'warning',
            status: 'failed',
            url: 'https://example.com/empty',
            evidence: expect.objectContaining({ targetStatus: status }),
          }),
        ]),
      );
      expect(result.checkResults).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            check: 'internal_link_redirect',
            url: 'https://example.com/empty',
          }),
          expect.objectContaining({
            check: 'internal_link_target_status',
            status: 'passed',
            url: 'https://example.com/empty',
          }),
        ]),
      );
    },
  );

  it('marks cross-origin internal links unverified when the target robots policy is unreachable', async () => {
    const requested: string[] = [];
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', includeSubdomains: true },
      async (url) => {
        requested.push(url);
        if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
        if (url === 'https://www.example.com/robots.txt')
          return response(url, 503, '', 'text/plain');
        if (url === 'https://example.com/') {
          return response(
            url,
            200,
            '<html><head><title>Home</title></head><body><a href="https://www.example.com/private">Private area</a></body></html>',
          );
        }
        throw new Error(
          'The target page must not be fetched when its robots policy is unreachable.',
        );
      },
    );

    expect(crawl.robotsByOrigin?.['https://www.example.com']?.status).toBe('unreachable');
    expect(requested).not.toContain('https://www.example.com/private');

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-internal-link-robots-unreachable',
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

    expect(result.checkResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          check: 'internal_link_target_unverified',
          severity: 'notice',
          status: 'insufficient_data',
          url: 'https://www.example.com/private',
          evidence: expect.objectContaining({
            robotsStatus: 'unreachable',
            robotsAllowed: null,
            sourceUrl: 'https://example.com/',
          }),
        }),
      ]),
    );
  });

  it('uses the crawl User-Agent when classifying internal link robots access', async () => {
    const crawl = await runCrawl(
      {
        startUrl: 'https://example.com/',
        mode: 'crawl',
        concurrency: 1,
        userAgent: 'CustomAuditBot',
      },
      async (url) => {
        if (url.endsWith('/robots.txt'))
          return response(
            url,
            200,
            'User-agent: *\nAllow: /\nUser-agent: CustomAuditBot\nDisallow: /private',
            'text/plain',
          );
        if (url === 'https://example.com/')
          return response(
            url,
            200,
            '<html><head><title>Home</title></head><body><a href="/private">Private</a></body></html>',
          );
        throw new Error('A URL disallowed for CustomAuditBot must not be fetched.');
      },
    );

    expect(crawl.userAgent).toBe('CustomAuditBot');
    expect(crawl.pages.some((page) => page.requestedUrl === 'https://example.com/private')).toBe(
      false,
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-custom-robots-agent',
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

    expect(result.checkResults).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          check: 'internal_link_target_blocked',
          status: 'failed',
          url: 'https://example.com/private',
          evidence: expect.objectContaining({
            robotsStatus: 'available',
            robotsAllowed: false,
            robotsMatchedRule: 'Disallow: /private',
          }),
        }),
      ]),
    );
  });

  it('explains that a link-level rel="nofollow" edge was intentionally not crawled', async () => {
    const requested: string[] = [];
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', concurrency: 1 },
      async (url) => {
        requested.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        return response(
          url,
          200,
          '<html><head><title>Home</title></head><body><a href="/nofollow-child" rel="nofollow">Do not follow</a></body></html>',
        );
      },
    );

    expect(requested).not.toContain('https://example.com/nofollow-child');
    expect(crawl.queue.some((item) => item.url === 'https://example.com/nofollow-child')).toBe(
      false,
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-nofollow-link',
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

    expect(
      result.checkResults.find(
        (item) =>
          item.check === 'internal_link_not_crawled' &&
          item.url === 'https://example.com/nofollow-child',
      ),
    ).toMatchObject({
      status: 'insufficient_data',
      evidence: { nofollowOnly: true, occurrences: 1 },
      recommendation: expect.stringContaining('rel="nofollow"'),
    });
  });

  it('recognizes whitespace-separated nofollow directives on a source page', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        return response(
          url,
          200,
          '<html><head><meta name="robots" content="noindex nofollow"></head><body><a href="/child">Child</a></body></html>',
        );
      },
    );
    expect(crawl.pages).toHaveLength(1);
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-nofollow-source',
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
    expect(
      result.checkResults.find(
        (item) =>
          item.check === 'internal_link_not_crawled' && item.url === 'https://example.com/child',
      )?.recommendation,
    ).toContain('сторінці з nofollow');
  });

  it('uses observed Content-Type before URL extensions for sitemap page coverage', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
              '<url><loc>https://example.com/</loc></url>' +
              '<url><loc>https://example.com/download</loc></url>' +
              '<url><loc>https://example.com/manual.pdf</loc></url>' +
              '</urlset>',
            'application/xml',
          );
        }
        if (url === 'https://example.com/download') {
          return response(url, 200, 'PDF bytes', 'application/pdf');
        }
        if (url === 'https://example.com/manual.pdf') {
          return response(
            url,
            200,
            '<html><head><title>HTML manual</title></head><body><h1>Manual</h1></body></html>',
            'text/html',
          );
        }
        if (url === 'https://example.com/') {
          return response(
            url,
            200,
            '<html><head><title>Home</title></head><body>' +
              '<a href="/download">Download</a>' +
              '<a href="/manual.pdf">Manual</a>' +
              '<a href="/missing-from-sitemap">Missing page</a></body></html>',
          );
        }
        return response(
          url,
          200,
          '<html><head><title>Page</title></head><body><h1>Page</h1></body></html>',
        );
      },
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-sitemap-content-type-priority',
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

    expect(
      result.checkResults.find((item) => item.check === 'sitemap_discovered_url_coverage'),
    ).toMatchObject({
      status: 'failed',
      evidence: {
        discoveredUrlCount: 3,
        inSitemapCount: 2,
        missingFromSitemapCount: 1,
        missingFromSitemapPercent: 33.3,
        missingUrls: ['https://example.com/missing-from-sitemap'],
        coverageComplete: true,
      },
    });
  });

  it('does not penalize sitemap coverage from an incomplete crawl sample', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', concurrency: 1, maxPages: 3 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
              '<url><loc>https://example.com/</loc></url>' +
              '<url><loc>https://example.com/listed</loc></url>' +
              '</urlset>',
            'application/xml',
          );
        }
        if (url === 'https://example.com/') {
          return response(
            url,
            200,
            '<html><head><title>Home page</title></head><body>' +
              '<a href="/missing-from-sitemap">Missing</a>' +
              '<a href="/overflow">Overflow</a></body></html>',
          );
        }
        return response(
          url,
          200,
          '<html><head><title>Page</title></head><body><p>Content</p></body></html>',
        );
      },
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-partial-sitemap-coverage',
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

    const coverage = result.checkResults.find(
      (item) => item.check === 'sitemap_discovered_url_coverage',
    );
    expect(coverage).toMatchObject({
      status: 'failed',
      evidence: {
        missingFromSitemapCount: 1,
        coverageComplete: false,
      },
    });
    expect(
      result.report.healthScore.modules.find((module) => module.module === 'sitemap')?.penalty,
    ).toBe(0);
  });

  it('keeps sitemap coverage complete when foreign-host entries are excluded by crawl scope', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
              '<url><loc>https://example.com/</loc></url>' +
              '<url><loc>https://blog.example.com/foreign</loc></url>' +
              '</urlset>',
            'application/xml',
          );
        }
        return response(
          url,
          200,
          '<html><head><title>Home</title></head><body><h1>Home</h1></body></html>',
        );
      },
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-sitemap-out-of-scope',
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

    expect(crawl.sitemap?.failures).toEqual([
      expect.objectContaining({ code: 'outside_scope', url: 'https://blog.example.com/foreign' }),
    ]);
    expect(result.checkResults.find((item) => item.check === 'sitemap_fetch_errors')).toMatchObject(
      {
        status: 'passed',
        evidence: { failureCount: 0, ignoredOutOfScopeCount: 1 },
      },
    );
    expect(
      result.checkResults.find((item) => item.check === 'sitemap_discovered_url_coverage'),
    ).toMatchObject({
      status: 'passed',
      evidence: { coverageComplete: true, discoveredUrlCount: 1, missingFromSitemapCount: 0 },
    });
  });

  it('reports the percentage of discovered queue URLs missing from the sitemap', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
              '<url><loc>https://example.com/</loc></url>' +
              '<url><loc>https://example.com/listed#section</loc></url>' +
              '</urlset>',
            'application/xml',
          );
        }
        if (url === 'https://example.com/') {
          return response(
            url,
            200,
            '<html><head><title>Home page</title></head><body><a href="/missing-from-sitemap">Missing</a></body></html>',
          );
        }
        return response(
          url,
          200,
          '<html><head><title>Listed page</title></head><body><p>Content</p></body></html>',
        );
      },
    );

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-sitemap-coverage',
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

    expect(
      result.checkResults.find((item) => item.check === 'sitemap_discovered_url_coverage'),
    ).toMatchObject({
      category: 'sitemap',
      scope: 'site',
      severity: 'notice',
      status: 'failed',
      evidence: {
        discoveredUrlCount: 3,
        inSitemapCount: 2,
        missingFromSitemapCount: 1,
        missingFromSitemapPercent: 33.3,
        missingUrls: ['https://example.com/missing-from-sitemap'],
        coverageComplete: true,
      },
    });
    expect(result.report.findings.map((finding) => finding.check)).toContain(
      'sitemap_discovered_url_coverage',
    );
  });

  it('treats every explicitly bounded Express scope as incomplete for sitemap coverage scoring', async () => {
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', concurrency: 1 },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc></url></urlset>',
            'application/xml',
          );
        }
        if (url === 'https://example.com/') {
          return response(
            url,
            200,
            '<html><head><title>Home</title></head><body><a href="/about">About</a></body></html>',
          );
        }
        return response(
          url,
          200,
          '<html><head><title>About</title></head><body><h1>About</h1></body></html>',
        );
      },
    );
    const boundedCrawl = {
      ...crawl,
      auditScope: {
        kind: 'express' as const,
        reason: 'sitemap_inventory_incomplete' as const,
        maxPages: 25 as const,
        maxDepth: 1 as const,
        selectionStrategy: 'homepage_then_first_unique_in_scope_links_in_document_order' as const,
        message: 'Bounded Express test scope',
      },
    };

    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-express-coverage',
        siteUrl: 'https://example.com/',
        startedAt: '2026-12-18T00:00:00.000Z',
        completedAt: '2026-12-18T00:01:00.000Z',
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: '2026-12-18T00:02:00.000Z',
      crawl: boundedCrawl,
    });

    expect(
      result.checkResults.find((item) => item.check === 'sitemap_discovered_url_coverage'),
    ).toMatchObject({ status: 'failed', evidence: { coverageComplete: false } });
    expect(
      result.report.healthScore.modules.find((module) => module.module === 'sitemap')?.penalty,
    ).toBe(0);
  });

  it('preserves the Express Audit scope in the generated report metadata', async () => {
    const crawl = await runCrawl({ startUrl: 'https://example.com/' }, async (url) => {
      if (
        url.endsWith('/robots.txt') ||
        url.endsWith('/sitemap.xml') ||
        url.endsWith('/sitemap_index.xml') ||
        url.endsWith('/sitemap-index.xml')
      ) {
        return response(url, 404, '', 'text/plain');
      }
      return response(
        url,
        200,
        '<html><head><title>Home</title></head><body><h1>Home</h1></body></html>',
      );
    });

    expect(crawl.auditScope).toMatchObject({ kind: 'express', maxPages: 25, maxDepth: 1 });
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-express-scope',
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

    expect(result.report.audit.auditScope).toMatchObject({
      kind: 'express',
      reason: 'robots_missing_and_sitemap_missing',
      maxPages: 25,
      maxDepth: 1,
      selectionStrategy: 'homepage_then_first_unique_in_scope_links_in_document_order',
    });
    expect(result.report.audit.auditScope?.message).toContain(
      'до 24 унікальних внутрішніх посилань',
    );
    expect(
      result.checkResults.find((item) => item.check === 'robots_txt_missing_recommendation'),
    ).toMatchObject({ status: 'failed', severity: 'recommendation' });
    expect(
      result.checkResults.find((item) => item.check === 'sitemap_missing_recommendation'),
    ).toMatchObject({ status: 'failed', severity: 'recommendation' });
    expect(result.checkResults.find((item) => item.check === 'sitemap_fetch_errors')).toMatchObject(
      { status: 'insufficient_data', evidence: { failureCount: 0, noSitemapFound: true } },
    );
    expect(
      result.report.healthScore.modules.find(
        (module) => module.module === 'crawlability_indexability',
      )?.penalty,
    ).toBe(0);
    expect(
      result.report.healthScore.modules.find((module) => module.module === 'sitemap')?.penalty,
    ).toBe(0);
  });

  it('reports HTML-derived template classifications from the standalone Template Deep Audit', async () => {
    const sitemapUrls = [
      'https://example.com/',
      'https://example.com/page-0.html',
      'https://example.com/page-1.html',
      'https://example.com/page-2.html',
    ];
    const sitemap = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${sitemapUrls.map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', templateDeepAudit: true },
      async (url) => {
        if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml')
          return response(url, 200, sitemap, 'application/xml');
        const type = url.endsWith('page-1.html') ? 'Product' : 'Article';
        const html = `<html><head><title>${type}</title><script type="application/ld+json">{"@context":"https://schema.org","@type":"${type}"}</script></head><body><main><h1>${type}</h1></main></body></html>`;
        return response(url, 200, html);
      },
    );

    expect(crawl.templateAudit?.phase).toBe('completed');
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-template-deep',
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

    expect(result.report.audit.auditType).toBe('template_deep');
    expect(result.report.sitemapCoverage).toBeNull();
    expect(
      result.checkResults.some((item) => item.check === 'sitemap_discovered_url_coverage'),
    ).toBe(false);
    expect(result.report.audit.templateAudit?.inventoryUrlCount).toBe(4);
    expect(result.report.audit.templateAudit?.selectedUrlCount).toBe(4);
    const pageTemplate = result.report.audit.templateAudit?.templates.find(
      (template) => template.key === '/:page.html',
    );
    expect(pageTemplate?.checkedUrlCount).toBe(3);
    expect(pageTemplate?.detectedSignals?.map((signal) => signal.type)).toEqual(
      expect.arrayContaining(['article', 'product']),
    );
    expect(
      pageTemplate?.detectedSignals?.every(
        (signal) => typeof signal.key === 'string' && signal.key.length > 0,
      ),
    ).toBe(true);
    expect(
      pageTemplate?.detectedSignals?.some((signal) =>
        signal.representativeUrls.includes('https://example.com/page-1.html'),
      ),
    ).toBe(true);
  });

  it('explains why selected Template Deep Audit representatives were not checked', async () => {
    const urls = ['https://example.com/', 'https://example.com/article-2'];
    const sitemap = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', templateDeepAudit: true },
      async (url) => {
        if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml')
          return response(url, 200, sitemap, 'application/xml');
        if (url === 'https://example.com/article-2') {
          const unavailable = response(url, 503, 'Unavailable', 'text/plain');
          return { ...unavailable, headers: { ...unavailable.headers, 'retry-after': '0' } };
        }
        return response(
          url,
          200,
          '<html><head><title>Article</title></head><body><main><h1>Article</h1></main></body></html>',
        );
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-template-fetch-details',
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
    const representatives = result.report.audit.templateAudit?.templates.flatMap(
      (template) => template.representativeResults ?? [],
    );
    expect(result.report.audit.crawlRetryDiagnostics).toEqual([
      expect.objectContaining({
        url: 'https://example.com/article-2',
        attempts: expect.arrayContaining([
          expect.objectContaining({ status: 503, attempt: 1, exhausted: false }),
          expect.objectContaining({
            status: 503,
            attempt: 3,
            exhausted: true,
            reason: 'retry_budget_exhausted',
          }),
        ]),
      }),
    ]);
    expect(
      representatives?.find((item) => item.url === 'https://example.com/article-2'),
    ).toMatchObject({
      outcome: 'http_error',
      httpStatus: 503,
      reason: 'HTTP 503',
    });
    expect(representatives?.find((item) => item.url === 'https://example.com/')).toMatchObject({
      outcome: 'checked',
      httpStatus: 200,
    });
  });

  it('distinguishes redirects and successful non-HTML responses in representative diagnostics', async () => {
    const urls = [
      'https://example.com/',
      'https://example.com/document.pdf',
      'https://example.com/redirect',
    ];
    const sitemap = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', templateDeepAudit: true },
      async (url) => {
        if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml')
          return response(url, 200, sitemap, 'application/xml');
        if (url === 'https://example.com/document.pdf')
          return response(url, 200, '%PDF-1.7', 'application/pdf');
        if (url === 'https://example.com/redirect') return response(url, 302, '', 'text/html');
        return response(
          url,
          200,
          '<html><head><title>Home</title></head><body><h1>Home</h1></body></html>',
        );
      },
    );
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-template-response-types',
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
    const representatives = result.report.audit.templateAudit?.templates.flatMap(
      (template) => template.representativeResults ?? [],
    );
    expect(
      representatives?.find((item) => item.url === 'https://example.com/document.pdf'),
    ).toMatchObject({
      outcome: 'non_html',
      httpStatus: 200,
      contentType: 'application/pdf',
      reason: 'Unsupported document content type: application/pdf',
    });
    expect(
      representatives?.find((item) => item.url === 'https://example.com/redirect'),
    ).toMatchObject({
      outcome: 'redirect',
      httpStatus: 302,
      reason: 'HTTP 302: redirect response was not followed',
    });
  });

  it('reports hreflang counterparts that are discovered but absent from the sitemap', async () => {
    const sitemapUrls = ['https://example.com/', 'https://example.com/page'];
    const sitemap = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${sitemapUrls.map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;
    const hreflangUrls = ['https://example.com/uk/', 'https://example.com/ru/'];
    const crawl = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', templateDeepAudit: true },
      async (url) => {
        if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml')
          return response(url, 200, sitemap, 'application/xml');
        if (url === 'https://example.com/') {
          return response(
            url,
            200,
            '<html><head><title>Home</title><link rel="alternate" hreflang="uk" href="/uk/"><link rel="alternate" hreflang="ru" href="/ru/"></head><body><h1>Home</h1></body></html>',
          );
        }
        return response(
          url,
          200,
          `<html><head><title>${url}</title></head><body><main><h1>Page</h1></main></body></html>`,
        );
      },
    );

    expect(crawl.templateAudit?.phase).toBe('completed');
    const result = analyzeCrawlResult({
      audit: {
        id: 'audit-template-hreflang-outside-sitemap',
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

    expect(result.report.audit.templateAudit).toMatchObject({
      inventoryUrlCount: 2,
      selectedUrlCount: 4,
      checkedUrlCount: 4,
    });
    const homepageTemplate = result.report.audit.templateAudit?.templates.find(
      (template) => template.key === '/',
    );
    expect(homepageTemplate?.hreflangGroups).toEqual(
      expect.arrayContaining([expect.arrayContaining(['https://example.com/', ...hreflangUrls])]),
    );
    expect(homepageTemplate?.hreflangOnlyUrls).toEqual(expect.arrayContaining(hreflangUrls));
    expect(homepageTemplate?.checkedUrls).toEqual(expect.arrayContaining(hreflangUrls));
    expect(homepageTemplate?.representativeGroups).toEqual([
      expect.arrayContaining(['https://example.com/', ...hreflangUrls]),
    ]);
  });
});
