import { describe, expect, it } from 'vitest';
import { runSitemapChecks, type SitemapCheckContext } from './sitemap-checks.js';

describe('runSitemapChecks URL normalization', () => {
  it('matches sitemap, crawled URL, and canonical when query parameters have the same order', () => {
    const context: SitemapCheckContext = {
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [{ loc: 'https://example.com/products?b=2&a=1', sourceSitemap: 'https://example.com/sitemap.xml' }],
        duplicateEntries: [],
        duplicateSitemaps: [],
        failures: [],
      },
      pages: [{
        requestedUrl: 'https://example.com/products?b=2&a=1',
        finalUrl: 'https://example.com/products?b=2&a=1',
        status: 200,
        redirectCount: 0,
        error: null,
        canonical: 'https://example.com/products?b=2&a=1',
        metaRobots: null,
      }],
      skippedUrls: [],
    };

    const results = runSitemapChecks(context);
    expect(results.find((result) => result.check === 'sitemap_url_fetchability')).toBeUndefined();
    expect(results.find((result) => result.check === 'sitemap_url_http_status')?.status).toBe('passed');
    expect(results.find((result) => result.check === 'sitemap_url_canonical_mismatch')?.status).toBe('passed');
  });


  it('matches sitemap and crawled URLs after hostname, default-port, and fragment normalization', () => {
    const results = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [{ loc: 'HTTPS://EXAMPLE.COM:443/products#details', sourceSitemap: 'https://example.com/sitemap.xml' }],
        duplicateEntries: [],
        failures: [],
      },
      pages: [{
        requestedUrl: 'https://example.com/products',
        finalUrl: 'https://example.com/products',
        status: 200,
        redirectCount: 0,
        error: null,
        canonical: 'https://example.com/products',
        metaRobots: null,
      }],
      skippedUrls: [],
    });

    expect(results.find((result) => result.check === 'sitemap_url_fetchability')).toBeUndefined();
    expect(results.find((result) => result.check === 'sitemap_url_http_status')?.status).toBe('passed');
    expect(results.find((result) => result.check === 'sitemap_url_redirect')?.status).toBe('passed');
    expect(results.find((result) => result.check === 'sitemap_url_canonical_mismatch')?.status).toBe('passed');
  });

  it.each([204, 205, 206, 304])('does not pass sitemap URL HTTP %i without a complete document', (status) => {
    const results = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [{ loc: 'https://example.com/no-document', sourceSitemap: 'https://example.com/sitemap.xml' }],
        duplicateEntries: [],
        failures: [],
      },
      pages: [{
        requestedUrl: 'https://example.com/no-document',
        finalUrl: 'https://example.com/no-document',
        status,
        redirectCount: 0,
        error: null,
        canonical: null,
        metaRobots: null,
        metadataAvailable: false,
      }],
      skippedUrls: [],
    });

    expect(results.find((result) => result.check === 'sitemap_url_http_status')).toMatchObject({
      severity: 'error',
      status: 'failed',
      evidence: { status },
    });
    expect(results.find((result) => result.check === 'sitemap_url_canonical_mismatch')?.status).toBe('insufficient_data');
    expect(results.find((result) => result.check === 'sitemap_url_noindex')?.status).toBe('insufficient_data');
  });

  it('does not classify a missing HTTP status as a confirmed sitemap URL failure', () => {
    const results = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [{ loc: 'https://example.com/unreachable', sourceSitemap: 'https://example.com/sitemap.xml' }],
        duplicateEntries: [],
        failures: [],
      },
      pages: [{
        requestedUrl: 'https://example.com/unreachable',
        finalUrl: null,
        status: null,
        redirectCount: 0,
        error: 'DNS resolution failed',
        canonical: null,
        metaRobots: null,
      }],
      skippedUrls: [],
    });

    expect(results.find((result) => result.check === 'sitemap_url_http_status')).toMatchObject({
      severity: 'warning',
      status: 'insufficient_data',
      evidence: { status: null, error: 'DNS resolution failed' },
    });
  });

  it('does not treat different query parameter orders as the same URL', () => {
    const context: SitemapCheckContext = {
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [{ loc: 'https://example.com/products?b=2&a=1', sourceSitemap: 'https://example.com/sitemap.xml' }],
        duplicateEntries: [],
        duplicateSitemaps: [],
        failures: [],
      },
      pages: [{
        requestedUrl: 'https://example.com/products?a=1&b=2',
        finalUrl: 'https://example.com/products?a=1&b=2',
        status: 200,
        redirectCount: 0,
        error: null,
        canonical: null,
        metaRobots: null,
      }],
      skippedUrls: [],
    };

    const results = runSitemapChecks(context);
    expect(results.find((result) => result.check === 'sitemap_url_fetchability')).toMatchObject({
      status: 'insufficient_data',
    });
    expect(results.find((result) => result.check === 'sitemap_url_http_status')).toBeUndefined();
  });

  it('does not pass canonical or meta robots checks when HTML metadata is unavailable', () => {
    const results = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [{ loc: 'https://example.com/not-html', sourceSitemap: 'https://example.com/sitemap.xml' }],
        duplicateEntries: [],
        failures: [],
      },
      pages: [{
        requestedUrl: 'https://example.com/not-html',
        finalUrl: 'https://example.com/not-html',
        status: 404,
        redirectCount: 0,
        error: null,
        canonical: null,
        metaRobots: null,
        xRobotsTag: null,
        metadataAvailable: false,
      }],
      skippedUrls: [],
    });

    expect(results.find((result) => result.check === 'sitemap_url_canonical_mismatch')).toMatchObject({
      status: 'insufficient_data',
      evidence: { metadataAvailable: false },
    });
    expect(results.find((result) => result.check === 'sitemap_url_noindex')).toMatchObject({
      status: 'insufficient_data',
      evidence: { metadataAvailable: false },
    });
  });

  it('still detects X-Robots-Tag noindex when HTML metadata is unavailable', () => {
    const results = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [{ loc: 'https://example.com/noindex-header', sourceSitemap: 'https://example.com/sitemap.xml' }],
        duplicateEntries: [],
        failures: [],
      },
      pages: [{
        requestedUrl: 'https://example.com/noindex-header',
        finalUrl: 'https://example.com/noindex-header',
        status: 404,
        redirectCount: 0,
        error: null,
        canonical: null,
        metaRobots: null,
        xRobotsTag: 'noindex',
        metadataAvailable: false,
      }],
      skippedUrls: [],
    });

    expect(results.find((result) => result.check === 'sitemap_url_noindex')).toMatchObject({
      status: 'failed',
      evidence: { metadataAvailable: false, detectedIn: ['x_robots_tag'] },
    });
  });

  it('distinguishes robots blocks from other crawl-limit skips for sitemap URLs', () => {
    const context: SitemapCheckContext = {
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [
          { loc: 'https://example.com/robots-blocked', sourceSitemap: 'https://example.com/sitemap.xml' },
          { loc: 'https://example.com/limit-skipped', sourceSitemap: 'https://example.com/sitemap.xml' },
        ],
        duplicateEntries: [],
        duplicateSitemaps: [],
        failures: [],
      },
      pages: [],
      skippedUrls: [
        { url: 'https://example.com/robots-blocked', reason: 'Blocked by robots.txt rule: Disallow: /robots-blocked' },
        { url: 'https://example.com/limit-skipped', reason: 'Maximum page count reached' },
      ],
    };

    const results = runSitemapChecks(context);
    expect(results.find((result) => result.check === 'sitemap_url_fetchability' && result.url.endsWith('/robots-blocked'))).toMatchObject({
      status: 'failed',
      message: 'URL із sitemap не проскановано через правило robots.txt',
      recommendation: expect.stringContaining('Перевірте правило robots.txt'),
    });
    expect(results.find((result) => result.check === 'sitemap_url_fetchability' && result.url.endsWith('/limit-skipped'))).toMatchObject({
      status: 'insufficient_data',
      message: 'URL із sitemap не перевірено через обмеження аудиту',
      recommendation: expect.stringContaining('500 сторінок'),
      evidence: { skipReason: 'Maximum page count reached' },
    });
    expect(results.find((result) => result.check === 'sitemap_url_fetchability' && result.url.endsWith('/limit-skipped'))?.recommendation).not.toContain('Збільште ліміти');
  });

  it('distinguishes robots disallow, forbidden and unreachable policies from audit limits', () => {
    const reasons = [
      {
        url: 'https://example.com/disallowed',
        reason: 'Blocked by robots.txt rule: Disallow: /disallowed',
        status: 'failed',
        classification: 'robots_disallow',
      },
      {
        url: 'https://example.com/forbidden',
        reason: 'robots.txt returned HTTP 401/403; page crawling is blocked.',
        status: 'failed',
        classification: 'robots_forbidden',
      },
      {
        url: 'https://example.com/unreachable',
        reason: 'robots.txt could not be verified; page crawling is paused.',
        status: 'insufficient_data',
        classification: 'robots_unreachable',
      },
      {
        url: 'https://example.com/limit',
        reason: 'Maximum page count reached',
        status: 'insufficient_data',
        classification: 'audit_limit_or_policy',
      },
    ] as const;
    const results = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: reasons.map(({ url }) => ({ loc: url, sourceSitemap: 'https://example.com/sitemap.xml' })),
        duplicateEntries: [],
        failures: [],
      },
      pages: [],
      skippedUrls: reasons.map(({ url, reason }) => ({ url, reason })),
    });
    for (const expected of reasons) {
      expect(results.find((result) => result.check === 'sitemap_url_fetchability' && result.url === expected.url))
        .toMatchObject({
          status: expected.status,
          evidence: { skipClassification: expected.classification, skipReason: expected.reason },
        });
    }
    expect(results.find((result) => result.url.endsWith('/forbidden'))?.message)
      .toContain('HTTP 401/403');
    expect(results.find((result) => result.url.endsWith('/unreachable'))?.recommendation)
      .toContain('не можна ні підтвердити, ні спростувати');
  });

  it('classifies sitemap decoding and content failures as errors', () => {
    const seriousCodes = ['unsupported_content', 'decompression_failed', 'decompressed_too_large'];
    for (const code of seriousCodes) {
      const results = runSitemapChecks({
        siteUrl: 'https://example.com/',
        sitemap: {
          entries: [],
          duplicateEntries: [],
          failures: [{ url: 'https://example.com/sitemap.xml', reason: 'Sitemap could not be decoded', code }],
        },
        pages: [],
        skippedUrls: [],
      });
      expect(results.find((result) => result.check === 'sitemap_fetch_errors')).toMatchObject({
        severity: 'error',
        status: 'failed',
      });
    }
  });

  it('reports invalid lastmod values collected by the sitemap fetcher', () => {
    const results = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [],
        duplicateEntries: [],
        failures: [],
        warnings: [
          { url: 'https://example.com/old-date', reason: 'Invalid sitemap lastmod value: 2026-02-30', code: 'invalid_lastmod' },
          { url: 'https://example.com/bad-format', reason: 'Invalid sitemap lastmod value: yesterday', code: 'invalid_lastmod' },
        ],
      },
      pages: [],
      skippedUrls: [],
    });

    expect(results.find((result) => result.check === 'sitemap_invalid_lastmod')).toMatchObject({
      scope: 'site',
      severity: 'warning',
      status: 'failed',
      evidence: { warningCount: 2 },
      recommendation: expect.stringContaining('W3C Datetime'),
    });
  });

  it('respects enabled and disabled filters for invalid lastmod checks', () => {
    const context: SitemapCheckContext = {
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [],
        duplicateEntries: [],
        failures: [],
        warnings: [{ url: 'https://example.com/a', reason: 'Invalid lastmod', code: 'invalid_lastmod' }],
      },
      pages: [],
      skippedUrls: [],
    };

    expect(runSitemapChecks(context, { enabledChecks: ['sitemap_invalid_lastmod'] }))
      .toHaveLength(1);
    expect(runSitemapChecks(context, { disabledChecks: ['sitemap_invalid_lastmod'] })
      .find((result) => result.check === 'sitemap_invalid_lastmod')).toBeUndefined();
  });

  it('reports sitemap documents that redirect and accepts direct final URLs', () => {
    const context: SitemapCheckContext = {
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [],
        duplicateEntries: [],
        duplicateSitemaps: [],
        failures: [],
        documents: [
          { url: 'https://example.com/sitemap.xml', finalUrl: 'https://example.com/sitemaps/main.xml', redirectCount: 1 },
          { url: 'https://example.com/sitemaps/child.xml', finalUrl: 'https://example.com/sitemaps/child.xml', redirectCount: 0 },
        ],
      },
      pages: [],
      skippedUrls: [],
    };

    const results = runSitemapChecks(context);
    expect(results.filter((result) => result.check === 'sitemap_document_redirect')).toMatchObject([
      { url: 'https://example.com/sitemap.xml', status: 'failed', severity: 'warning' },
      { url: 'https://example.com/sitemaps/child.xml', status: 'passed', severity: 'warning' },
    ]);
  });

  it('reports repeated sitemap references across discovery sources separately from index duplicates', () => {
    const context: SitemapCheckContext = {
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [],
        duplicateEntries: [],
        duplicateSitemaps: [],
        duplicateReferences: [{
          normalizedUrl: 'https://example.com/sitemap.xml',
          occurrenceCount: 2,
          sources: ['default', 'robots_txt'],
          sourceSitemaps: [],
        }],
        duplicateDocumentAliases: [{
          normalizedFinalUrl: 'https://example.com/current.xml',
          requestedUrls: ['https://example.com/old.xml', 'https://example.com/alias.xml'],
        }],
        failures: [],
      },
      pages: [],
      skippedUrls: [],
    };

    const results = runSitemapChecks(context);
    expect(results.find((result) => result.check === 'sitemap_duplicate_references')).toMatchObject({
      status: 'failed',
      evidence: { duplicateGroups: 1 },
    });
    expect(results.find((result) => result.check === 'sitemap_document_aliases')).toMatchObject({
      status: 'failed',
      evidence: { aliasGroups: 1 },
    });
    expect(results.find((result) => result.check === 'sitemap_duplicate_documents')?.status).toBe('passed');
  });

  it('treats the none directive as noindex in meta robots and X-Robots-Tag', () => {
    const context: SitemapCheckContext = {
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [
          { loc: 'https://example.com/meta-none', sourceSitemap: 'https://example.com/sitemap.xml' },
          { loc: 'https://example.com/header-none', sourceSitemap: 'https://example.com/sitemap.xml' },
        ],
        duplicateEntries: [],
        duplicateSitemaps: [],
        failures: [],
      },
      pages: [
        {
          requestedUrl: 'https://example.com/meta-none',
          finalUrl: 'https://example.com/meta-none',
          status: 200,
          redirectCount: 0,
          error: null,
          canonical: null,
          metaRobots: 'none',
        },
        {
          requestedUrl: 'https://example.com/header-none',
          finalUrl: 'https://example.com/header-none',
          status: 200,
          redirectCount: 0,
          error: null,
          canonical: null,
          metaRobots: null,
          xRobotsTag: 'googlebot: none nofollow',
        },
      ],
      skippedUrls: [],
    };

    const results = runSitemapChecks(context).filter((result) =>
      result.check === 'sitemap_url_noindex' && result.status === 'failed',
    );
    expect(results).toHaveLength(2);
    expect(results.find((result) => result.url.endsWith('/meta-none'))?.evidence).toMatchObject({
      detectedIn: ['meta_robots'],
    });
    expect(results.find((result) => result.url.endsWith('/header-none'))?.evidence).toMatchObject({
      detectedIn: ['x_robots_tag'],
    });
  });

  it('reports a warning when sitemap processing was truncated', () => {
    const results = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: { entries: [], duplicateEntries: [], failures: [], truncated: true },
      pages: [],
      skippedUrls: [],
    });

    expect(results.find((result) => result.check === 'sitemap_truncated')).toMatchObject({
      scope: 'site',
      severity: 'warning',
      status: 'failed',
      evidence: { truncated: true },
      recommendation: 'Скоротіть sitemap до 500 або менше сторінок, залишивши лише URL, які потрібно перевірити, і запустіть аудит повторно.',
    });
  });

  it('does not report sitemap truncation when sitemap is complete or unavailable', () => {
    const complete = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: { entries: [], duplicateEntries: [], failures: [], truncated: false },
      pages: [],
      skippedUrls: [],
    });
    const unavailable = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: null,
      pages: [],
      skippedUrls: [],
    });

    expect(complete.find((result) => result.check === 'sitemap_truncated')).toBeUndefined();
    expect(unavailable.find((result) => result.check === 'sitemap_truncated')).toBeUndefined();
  });

  it('does not pass sitemap fetch checks when processing was truncated', () => {
    const incomplete = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: { entries: [], duplicateEntries: [], failures: [], truncated: true },
      pages: [],
      skippedUrls: [],
    });
    expect(incomplete.find((result) => result.check === 'sitemap_fetch_errors')?.status).toBe('insufficient_data');

    const confirmedFailure = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [],
        duplicateEntries: [],
        failures: [{ url: 'https://example.com/sitemap.xml', reason: 'Request failed', code: 'fetch_failed' }],
        truncated: true,
      },
      pages: [],
      skippedUrls: [],
    });
    expect(confirmedFailure.find((result) => result.check === 'sitemap_fetch_errors')?.status).toBe('failed');
  });

  it('does not pass duplicate checks when sitemap processing was truncated', () => {
    const incomplete = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [],
        duplicateEntries: [],
        duplicateSitemaps: [],
        duplicateReferences: [],
        duplicateDocumentAliases: [],
        failures: [],
        truncated: true,
      },
      pages: [],
      skippedUrls: [],
    });

    for (const check of [
      'sitemap_duplicate_urls',
      'sitemap_duplicate_documents',
      'sitemap_duplicate_references',
      'sitemap_document_aliases',
    ]) {
      expect(incomplete.find((result) => result.check === check)?.status).toBe('insufficient_data');
    }

    const confirmed = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [],
        duplicateEntries: [{ normalizedUrl: 'https://example.com/a', occurrenceCount: 2, sourceSitemaps: ['https://example.com/sitemap.xml'] }],
        duplicateSitemaps: [],
        failures: [],
        truncated: true,
      },
      pages: [],
      skippedUrls: [],
    });
    expect(confirmed.find((result) => result.check === 'sitemap_duplicate_urls')?.status).toBe('failed');
  });

  it('does not pass redirect checks when the URL request failed before receiving a response', () => {
    const results = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [{ loc: 'https://example.com/offline', sourceSitemap: 'https://example.com/sitemap.xml' }],
        duplicateEntries: [],
        failures: [],
      },
      pages: [{
        requestedUrl: 'https://example.com/offline',
        finalUrl: null,
        status: null,
        redirectCount: 0,
        error: 'DNS lookup failed',
        canonical: null,
        metaRobots: null,
        metadataAvailable: false,
      }],
      skippedUrls: [],
    });

    expect(results.find((result) => result.check === 'sitemap_url_redirect')).toMatchObject({
      status: 'insufficient_data',
      evidence: { error: 'DNS lookup failed', finalUrl: null },
    });
  });


  it('does not classify deliberately out-of-scope sitemap URLs as fetch errors', () => {
    const results = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [{ loc: 'https://example.com/', sourceSitemap: 'https://example.com/sitemap.xml' }],
        duplicateEntries: [],
        failures: [{
          url: 'https://blog.example.com/foreign',
          reason: 'Sitemap page URL is outside the configured crawl scope',
          code: 'outside_scope',
        }],
        truncated: false,
      },
      pages: [],
      skippedUrls: [],
    });

    expect(results.find((result) => result.check === 'sitemap_fetch_errors')).toMatchObject({
      status: 'passed',
      evidence: { failureCount: 0, ignoredOutOfScopeCount: 1, failures: [] },
    });
  });

});


describe('runSitemapChecks partial sitemap inventory', () => {
  it('does not pass empty duplicate and lastmod checks when a child sitemap failed', () => {
    const results = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [],
        duplicateEntries: [],
        duplicateSitemaps: [],
        duplicateReferences: [],
        duplicateDocumentAliases: [],
        failures: [{
          url: 'https://example.com/sitemaps/child.xml',
          reason: 'Child sitemap returned HTTP 503',
          code: 'http_error',
        }],
        warnings: [],
      },
      pages: [],
      skippedUrls: [],
    });

    for (const check of [
      'sitemap_duplicate_urls',
      'sitemap_duplicate_documents',
      'sitemap_duplicate_references',
      'sitemap_document_aliases',
      'sitemap_invalid_lastmod',
    ]) {
      expect(results.find((result) => result.check === check)?.status).toBe('insufficient_data');
    }
    expect(results.find((result) => result.check === 'sitemap_fetch_errors')?.status).toBe('failed');
  });

  it('still passes duplicate checks when only out-of-scope sitemap references were ignored', () => {
    const results = runSitemapChecks({
      siteUrl: 'https://example.com/',
      sitemap: {
        entries: [],
        duplicateEntries: [],
        duplicateSitemaps: [],
        duplicateReferences: [],
        duplicateDocumentAliases: [],
        failures: [{
          url: 'https://other.example/sitemap.xml',
          reason: 'Outside configured host scope',
          code: 'outside_scope',
        }],
        warnings: [],
      },
      pages: [],
      skippedUrls: [],
    });

    expect(results.find((result) => result.check === 'sitemap_duplicate_urls')?.status).toBe('passed');
    expect(results.find((result) => result.check === 'sitemap_invalid_lastmod')?.status).toBe('passed');
    expect(results.find((result) => result.check === 'sitemap_fetch_errors')?.status).toBe('passed');
  });
});
