import { describe, expect, it } from 'vitest';
import { initializeCrawl, parseRetryAfter, processCrawlBatch, runCrawl, SitemapPageLimitError, validateSitemapPageLimit } from './crawl-runner.js';
import { TEMPLATE_AUDIT_UNSELECTED_REASON } from './template-audit.js';
import type { SitemapTreeResult } from './sitemap-fetcher.js';
import { HttpFetcherError, type HttpFetchResult } from './http-fetcher.js';

function response(url: string, status: number, text = '', contentType = 'text/html'): HttpFetchResult {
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

describe('Retry-After parsing', () => {
  const now = Date.UTC(2026, 11, 24, 10, 0, 0);

  it('parses delta-seconds and caps the cooldown', () => {
    expect(parseRetryAfter('30', now)).toBe(30_000);
    expect(parseRetryAfter('120', now)).toBe(60_000);
    expect(parseRetryAfter('0', now)).toBe(0);
  });

  it('parses HTTP-date and clamps past or excessively distant dates', () => {
    expect(parseRetryAfter(new Date(now + 30_000).toUTCString(), now)).toBe(30_000);
    expect(parseRetryAfter(new Date(now - 5_000).toUTCString(), now)).toBe(0);
    expect(parseRetryAfter(new Date(now + 120_000).toUTCString(), now)).toBe(60_000);
  });

  it('rejects invalid values so the crawler can use bounded fallback backoff', () => {
    expect(parseRetryAfter('later', now)).toBeNull();
    expect(parseRetryAfter('', now)).toBeNull();
  });
});

describe('sitemap page limit', () => {
  const sitemap = (urls: string[], overrides: Partial<SitemapTreeResult> = {}): SitemapTreeResult => ({
    documents: [{ url: 'https://example.com/sitemap.xml', finalUrl: 'https://example.com/sitemap.xml', status: 200, type: 'urlset', entryCount: urls.length, redirectChain: [] }],
    failures: [], warnings: [], entries: urls.map((loc) => ({ loc, sourceSitemap: 'https://example.com/sitemap.xml' })),
    duplicateEntries: [], duplicateSitemaps: [], references: [], duplicateReferences: [], duplicateDocumentAliases: [], truncated: false,
    ...overrides,
  });

  it('allows exactly 500 unique sitemap URLs', () => {
    expect(() => validateSitemapPageLimit(sitemap(Array.from({ length: 500 }, (_, i) => `https://example.com/${i}`)))).not.toThrow();
  });

  it('rejects 501 unique sitemap URLs', () => {
    expect(() => validateSitemapPageLimit(sitemap(Array.from({ length: 501 }, (_, i) => `https://example.com/${i}`)))).toThrow('501');
  });

  it('applies the sitemap page cap only to URLs inside the allowed host scope', () => {
    const urls = [
      ...Array.from({ length: 500 }, (_, i) => `https://example.com/page-${i}`),
      'https://blog.example.com/out-of-scope',
      'https://external.test/out-of-scope',
    ];
    expect(() => validateSitemapPageLimit(sitemap(urls), 500, 'https://example.com/')).not.toThrow();
    expect(() => validateSitemapPageLimit(sitemap([
      ...urls,
      'https://www.example.com/in-scope-501',
    ]), 500, 'https://example.com/')).toThrow('501');
  });
  it.each(['combined', 'crawl'] as const)(
    'rejects an oversized sitemap in %s mode before fetching robots policies for seed origins',
    async (mode) => {
      const calls: string[] = [];
      const entries = Array.from({ length: 501 }, (_, i) =>
        `<url><loc>https://example.com/page-${i}</loc></url>`,
      ).join('');
      const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</urlset>`;

      await expect(initializeCrawl(
        { startUrl: 'https://example.com/', mode, includeSubdomains: true },
        async (url) => {
          calls.push(url);
          if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
          if (url === 'https://example.com/sitemap.xml') return response(url, 200, xml, 'application/xml');
          throw new Error(`Unexpected request before sitemap limit validation: ${url}`);
        },
      )).rejects.toThrow('501');

      expect(calls).toEqual([
        'https://example.com/robots.txt',
        'https://example.com/sitemap.xml',
      ]);
    },
  );


  it('uses Express Audit when the retained sitemap sample cannot confirm the in-scope inventory', async () => {
    const entries = [
      '<url><loc>https://example.com/in-scope</loc></url>',
      ...Array.from({ length: 501 }, (_, i) =>
        `<url><loc>https://blog.example.com/out-of-scope-${i}</loc></url>`,
      ),
    ].join('');
    const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</urlset>`;

    const state = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml') return response(url, 200, xml, 'application/xml');
        throw new Error(`Unexpected request during initialization: ${url}`);
      },
    );

    expect(state.auditScope).toMatchObject({ kind: 'express', reason: 'sitemap_inventory_incomplete', maxPages: 25, maxDepth: 1 });
    expect(state.sitemap?.entries.map((entry) => entry.loc)).toContain('https://example.com/in-scope');
    expect(state.queueSnapshot.items.map((item) => item.url)).toEqual(['https://example.com/']);
    expect(state.queueSnapshot.items.some((item) => item.url.startsWith('https://blog.example.com/'))).toBe(false);
  });

  it('preserves partial sitemap evidence but uses Express Audit when a nested sitemap fails', async () => {
    const calls: string[] = [];
    const index = `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/good.xml</loc></sitemap><sitemap><loc>https://example.com/missing.xml</loc></sitemap></sitemapindex>`;
    const child = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/available-page</loc></url></urlset>`;

    const state = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        calls.push(url);
        if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml') return response(url, 200, index, 'application/xml');
        if (url === 'https://example.com/good.xml') return response(url, 200, child, 'application/xml');
        if (url === 'https://example.com/missing.xml') return response(url, 404, '', 'text/plain');
        throw new Error(`Unexpected initialization request: ${url}`);
      },
    );

    expect(state.sitemap?.entries.map((entry) => entry.loc)).toContain('https://example.com/available-page');
    expect(state.sitemap?.failures).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: 'https://example.com/missing.xml', code: 'http_error' }),
    ]));
    expect(state.auditScope).toMatchObject({ kind: 'express', reason: 'sitemap_inventory_incomplete', maxPages: 25, maxDepth: 1 });
    expect(state.queueSnapshot.items.map((item) => item.url)).toEqual(['https://example.com/']);
    expect(calls).toContain('https://example.com/missing.xml');
  });

  it('runs Express first when the sitemap confirms more than 25 pages', async () => {
    const entries = Array.from({ length: 26 }, (_, i) =>
      `<url><loc>https://example.com/page-${i}</loc></url>`,
    ).join('');
    const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</urlset>`;
    const fetchDocument = async (url: string) => {
      if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
      if (url === 'https://example.com/sitemap.xml') return response(url, 200, xml, 'application/xml');
      throw new Error(`Unexpected initialization request: ${url}`);
    };

    const expressState = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      fetchDocument,
    );
    expect(expressState.auditScope).toMatchObject({
      kind: 'express',
      reason: 'site_exceeds_express_threshold',
      maxPages: 25,
      maxDepth: 1,
    });
    expect(expressState.options).toMatchObject({ maxPages: 25, maxDepth: 1 });
    expect(expressState.queueSnapshot.items.map((item) => item.url)).toEqual(['https://example.com/']);

    const fullState = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', allowExpressFallback: false },
      fetchDocument,
    );
    expect(fullState.auditScope).toBeUndefined();
    expect(fullState.options.maxPages).toBe(500);
    expect(fullState.queueSnapshot.items.filter((item) => item.sources.includes('sitemap'))).toHaveLength(26);
  });

  it.each(['sitemap', 'crawl'] as const)(
    'uses the bounded combined Express pass before the selected %s Full Audit',
    async (mode) => {
      const entries = Array.from({ length: 26 }, (_, i) =>
        `<url><loc>https://example.com/page-${i}</loc></url>`,
      ).join('');
      const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</urlset>`;
      const fetchDocument = async (url: string) => {
        if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml') return response(url, 200, xml, 'application/xml');
        throw new Error(`Unexpected initialization request: ${url}`);
      };

      const expressState = await initializeCrawl(
        { startUrl: 'https://example.com/', mode },
        fetchDocument,
      );
      expect(expressState.auditScope?.reason).toBe('site_exceeds_express_threshold');
      expect(expressState.options).toMatchObject({ mode: 'combined', maxPages: 25, maxDepth: 1 });
      expect(expressState.queueSnapshot.items.map((item) => item.url)).toEqual(['https://example.com/']);

      const fullState = await initializeCrawl(
        { startUrl: 'https://example.com/', mode, allowExpressFallback: false },
        fetchDocument,
      );
      expect(fullState.auditScope).toBeUndefined();
      expect(fullState.options.mode).toBe(mode);
    },
  );

  it('keeps every sitemap URL inside the page cap when the start URL is not listed', async () => {
    const entries = Array.from({ length: 500 }, (_, i) =>
      `<url><loc>https://example.com/sitemap-page-${i}</loc></url>`,
    ).join('');
    const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</urlset>`;

    const state = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', maxPages: 500, allowExpressFallback: false },
      async (url) => {
        if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml') return response(url, 200, xml, 'application/xml');
        throw new Error(`Unexpected request during initialization: ${url}`);
      },
    );

    const sitemapItems = state.queueSnapshot.items.filter((item) => item.sources.includes('sitemap'));
    const queuedSitemapItems = sitemapItems.filter((item) => item.status === 'queued');
    const startItem = state.queueSnapshot.items.find((item) => item.url === 'https://example.com/');

    expect(sitemapItems).toHaveLength(500);
    expect(queuedSitemapItems).toHaveLength(500);
    expect(queuedSitemapItems.map((item) => item.url)).toContain('https://example.com/sitemap-page-0');
    expect(queuedSitemapItems.map((item) => item.url)).toContain('https://example.com/sitemap-page-499');
    expect(startItem).toMatchObject({
      status: 'skipped',
      sources: ['start_url'],
      skipReason: 'Maximum page count reached',
    });
  });

  it('counts duplicate normalized URLs only once', () => {
    expect(() => validateSitemapPageLimit(sitemap(['https://example.com/page', 'https://example.com/page#section']))).not.toThrow();
  });

  it('rejects missing or truncated sitemap trees but allows partial trees with recorded failures', () => {
    expect(() => validateSitemapPageLimit(sitemap([], { documents: [] }))).toThrow('sitemap');
    expect(() => validateSitemapPageLimit(sitemap(['https://example.com/a'], { failures: [{ url: 'https://example.com/child.xml', reason: '404', code: 'http_error' }] }))).not.toThrow();
    expect(() => validateSitemapPageLimit(sitemap(['https://example.com/a'], { truncated: true }))).toThrow('sitemap');
  });



  it('reports a confirmed page-limit breach even when the sitemap sample is truncated', () => {
    const partial = sitemap(Array.from({ length: 501 }, (_, i) => `https://example.com/page-${i}`), { truncated: true });
    expect(() => validateSitemapPageLimit(partial, 500, 'https://example.com/')).toThrow(SitemapPageLimitError);
  });

  it('does not claim a page-limit breach when a truncated sample contains at most 500 in-scope URLs', () => {
    const partial = sitemap(Array.from({ length: 500 }, (_, i) => `https://example.com/page-${i}`), { truncated: true });
    expect(() => validateSitemapPageLimit(partial, 500, 'https://example.com/')).toThrow('Не вдалося повністю перевірити sitemap');
  });

  it('uses a bounded Express Audit when a nested sitemap cannot be fetched', async () => {
    const calls: string[] = [];
    const index = `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/good.xml</loc></sitemap><sitemap><loc>https://example.com/missing.xml</loc></sitemap></sitemapindex>`;
    const child = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/from-sitemap</loc></url></urlset>`;
    const state = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        calls.push(url);
        if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml') return response(url, 200, index, 'application/xml');
        if (url === 'https://example.com/good.xml') return response(url, 200, child, 'application/xml');
        if (url === 'https://example.com/missing.xml') return response(url, 404, '', 'text/plain');
        throw new Error(`Unexpected initialization request: ${url}`);
      },
    );

    expect(state.auditScope).toMatchObject({ kind: 'express', reason: 'sitemap_inventory_incomplete', maxPages: 25, maxDepth: 1 });
    expect(state.options).toMatchObject({ maxPages: 25, maxDepth: 1 });
    expect(state.queueSnapshot.items.map((item) => item.url)).toEqual(['https://example.com/']);
    expect(state.sitemap?.entries).toContainEqual(expect.objectContaining({ loc: 'https://example.com/from-sitemap' }));
    expect(state.auditScope?.message).toContain('не означає, що сайт перевищує ліміт 500 URL');
    expect(calls).toContain('https://example.com/missing.xml');
  });

  it('does not infer more than 500 URLs from an incomplete retained sample', async () => {
    const externalDuplicates = Array.from({ length: 501 }, () => '<url><loc>https://outside.test/shared</loc></url>').join('');
    const omittedInScope = Array.from({ length: 501 }, (_, i) => `<url><loc>https://example.com/omitted-${i}</loc></url>`).join('');
    const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${externalDuplicates}${omittedInScope}</urlset>`;
    const state = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml') return response(url, 200, xml, 'application/xml');
        throw new Error(`Unexpected initialization request: ${url}`);
      },
    );

    expect(state.auditScope?.reason).toBe('sitemap_inventory_incomplete');
    expect(state.sitemap?.entries.filter((entry) => entry.loc.startsWith('https://example.com/'))).toHaveLength(0);
    expect(state.queueSnapshot.items.map((item) => item.url)).toEqual(['https://example.com/']);
  });

  it.each([
    ['HTTP 500', async (url: string) => response(url, 500, 'server error', 'text/plain')],
    ['transport failure', async (_url: string) => { throw new Error('socket timeout'); }],
    ['invalid XML', async (url: string) => response(url, 200, '<not-a-sitemap', 'application/xml')],
  ])('uses an incomplete-inventory Express Audit when sitemap discovery has a %s', async (_label, sitemapResponse) => {
    const state = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml') return sitemapResponse(url);
        throw new Error(`Unexpected request: ${url}`);
      },
    );

    expect(state.auditScope).toMatchObject({
      kind: 'express',
      reason: 'sitemap_inventory_incomplete',
      maxPages: 25,
      maxDepth: 1,
    });
    expect(state.sitemap?.documents).toHaveLength(0);
    expect(state.queueSnapshot.items.map((item) => item.url)).toEqual(['https://example.com/']);
    expect(state.auditScope?.message).toContain('не вдалося підтвердити');
  });

  it('uses a valid robots-declared sitemap when the conventional sitemap.xml path is missing', async () => {
    const state = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        if (url === 'https://example.com/robots.txt') {
          return response(url, 200, 'User-agent: *\nSitemap: https://example.com/custom-sitemap.xml', 'text/plain');
        }
        if (url === 'https://example.com/sitemap.xml') return response(url, 404, '', 'application/xml');
        if (url === 'https://example.com/custom-sitemap.xml') {
          return response(url, 200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/from-custom-sitemap</loc></url></urlset>',
            'application/xml',
          );
        }
        throw new Error(`Unexpected request during initialization: ${url}`);
      },
    );

    expect(state.auditScope).toBeUndefined();
    expect(state.sitemap?.documents.map((document) => document.url)).toContain('https://example.com/custom-sitemap.xml');
    expect(state.sitemap?.failures).toEqual([]);
    expect(state.queueSnapshot.items.map((item) => item.url)).toContain('https://example.com/from-custom-sitemap');
  });

  it('does not call sitemap unavailable when robots.txt itself is unreachable', async () => {
    const state = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        if (url === 'https://example.com/robots.txt') throw new Error('robots timeout');
        if (url === 'https://example.com/sitemap.xml') return response(url, 404, '', 'text/plain');
        throw new Error(`Unexpected request: ${url}`);
      },
    );

    expect(state.auditScope).toMatchObject({
      kind: 'express',
      reason: 'sitemap_inventory_incomplete',
    });
  });

  it('falls back to a bounded homepage-and-direct-links Express Audit when robots and sitemap are missing', async () => {
    const calls: string[] = [];
    const links = Array.from({ length: 40 }, (_, i) => `<a href="/page-${i}">Page ${i}</a>`).join('');
    const result = await runCrawl(
      { startUrl: 'https://example.com/' },
      async (url) => {
        calls.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/') {
          return response(url, 200, `<html><head><title>Home</title></head><body>${links}</body></html>`);
        }
        if (url.startsWith('https://example.com/page-')) {
          return response(url, 200, '<html><head><title>Child</title></head><body><a href="/grandchild">Grandchild</a></body></html>');
        }
        if (url.endsWith('/sitemap.xml') || url.endsWith('/sitemap_index.xml') || url.endsWith('/sitemap-index.xml')) {
          return response(url, 404, '', 'application/xml');
        }
        throw new Error(`Unexpected request: ${url}`);
      },
    );

    expect(result.auditScope).toMatchObject({
      kind: 'express',
      reason: 'robots_missing_and_sitemap_missing',
      maxPages: 25,
      maxDepth: 1,
      selectionStrategy: 'homepage_then_first_unique_in_scope_links_in_document_order',
    });
    expect(result.pages).toHaveLength(25);
    expect(result.pages[0]?.requestedUrl).toBe('https://example.com/');
    expect(result.pages.every((page) => page.depth <= 1)).toBe(true);
    expect(result.pages.map((page) => page.requestedUrl)).toContain('https://example.com/page-23');
    expect(result.pages.map((page) => page.requestedUrl)).not.toContain('https://example.com/page-24');
    expect(result.pages.map((page) => page.requestedUrl)).not.toContain('https://example.com/grandchild');
    expect(calls.filter((url) => url === 'https://example.com/')).toHaveLength(1);
  });

});

describe('runCrawl', () => {
  it('crawls start page and in-scope internal links, parsing each URL once', async () => {
    const calls: string[] = [];
    const fetcher = async (url: string) => {
      calls.push(url);
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url.endsWith('/sitemap.xml')) return response(url, 404, '', 'application/xml');
      if (url === 'https://example.com/') {
        return response(url, 200, '<html><head><title>Home</title></head><body><a href="/about">About</a><a href="/about#team">Team</a><a href="https://outside.test/">External</a></body></html>');
      }
      if (url === 'https://example.com/about') {
        return response(url, 200, '<html><head><title>About</title></head><body></body></html>');
      }
      return response(url, 404, '', 'text/plain');
    };

    const result = await runCrawl({ startUrl: 'https://example.com/', mode: 'crawl' }, fetcher);
    expect(result.pages.filter((page) => page.parsed)).toHaveLength(2);
    expect(result.counts.completed).toBe(2);
    expect(calls.filter((url) => url === 'https://example.com/about')).toHaveLength(1);
    expect(result.pages.find((page) => page.requestedUrl.endsWith('/'))?.parsed?.title).toBe('Home');
  });

  it('bounds a large parameterized internal-link frontier without losing link observations', async () => {
    const links = Array.from({ length: 1_200 }, (_, index) =>
      `<a href="/category?filter=${index}">Filter ${index}</a>`,
    ).join('');
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', maxPages: 1 },
      async (url) => url.endsWith('/robots.txt')
        ? response(url, 404, '', 'text/plain')
        : response(url, 200, `<html><body>${links}</body></html>`),
    );
    expect(result.queue).toHaveLength(1);
    expect(result.counts.skipped).toBe(0);
    expect(result.queueSnapshot.overflowInternalLinkCount).toBe(1_200);
    expect(result.queueSnapshot.overflowInternalLinkSamples).toHaveLength(100);
    expect(result.pages[0]?.parsed?.links).toHaveLength(1_200);
  });

  it('classifies www links as internal and crawls them', async () => {
    const calls: string[] = [];
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', includeSubdomains: true },
      async (url) => {
        calls.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/') {
          return response(url, 200, '<html><body><a href="https://www.example.com/article">Article</a></body></html>');
        }
        if (url === 'https://www.example.com/article') {
          return response(url, 200, '<html><body><h1>Article</h1></body></html>');
        }
        return response(url, 404, '', 'text/plain');
      },
    );

    const home = result.pages.find((page) => page.requestedUrl === 'https://example.com/');
    expect(home?.parsed?.links[0]).toMatchObject({
      resolvedUrl: 'https://www.example.com/article',
      isInternal: true,
    });
    expect(calls).toContain('https://www.example.com/article');
    expect(result.counts.completed).toBe(2);
  });

  it('propagates cancellation during the initial robots request', async () => {
    const controller = new AbortController();
    const reason = new Error('Cancelled initial robots request');

    await expect(initializeCrawl(
      { startUrl: 'https://example.com/', signal: controller.signal },
      async (url, options) => {
        expect(url).toBe('https://example.com/robots.txt');
        expect(options.signal).toBe(controller.signal);
        controller.abort(reason);
        throw new HttpFetcherError('HTTP request aborted', 'request_aborted', url);
      },
    )).rejects.toBe(reason);
  });

  it('passes cancellation to robots requests for additional seed origins', async () => {
    const controller = new AbortController();
    const reason = new Error('Cancelled additional-origin robots request');
    const sitemap = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://www.example.com/page</loc></url></urlset>';

    await expect(initializeCrawl(
      {
        startUrl: 'https://example.com/',
        mode: 'combined',
        includeSubdomains: true,
        signal: controller.signal,
      },
      async (url, options) => {
        if (url === 'https://example.com/robots.txt') return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml') return response(url, 200, sitemap, 'application/xml');
        if (url === 'https://www.example.com/robots.txt') {
          expect(options.signal).toBe(controller.signal);
          controller.abort(reason);
          throw new HttpFetcherError('HTTP request aborted', 'request_aborted', url);
        }
        throw new Error(`Unexpected request after cancellation: ${url}`);
      },
    )).rejects.toBe(reason);
  });

  it('applies a distinct robots policy to the www origin', async () => {
    const calls: string[] = [];
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', includeSubdomains: true },
      async (url) => {
        calls.push(url);
        if (url === 'https://example.com/robots.txt') {
          return response(url, 200, 'User-agent: *\nAllow: /', 'text/plain');
        }
        if (url === 'https://www.example.com/robots.txt') {
          return response(url, 200, 'User-agent: *\nDisallow: /private', 'text/plain');
        }
        if (url === 'https://example.com/') {
          return response(url, 200, '<html><body><a href="https://www.example.com/private">Private</a></body></html>');
        }
        throw new Error(`Disallowed page must not be fetched: ${url}`);
      },
    );

    expect(calls).toContain('https://www.example.com/robots.txt');
    expect(calls).not.toContain('https://www.example.com/private');
    // Robots-blocked links stay in page observations but never enter the crawl queue.
    expect(result.queue.some((item) => item.url === 'https://www.example.com/private')).toBe(false);
    expect(result.pages.find((page) => page.requestedUrl === 'https://example.com/')?.parsed?.links)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ resolvedUrl: 'https://www.example.com/private', isInternal: true }),
      ]));
    expect(result.robotsByOrigin?.['https://www.example.com']?.status).toBe('available');
  });

  it('does not enqueue link elements used for resources or SEO metadata', async () => {
    const calls: string[] = [];
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', followRelationshipTargets: false },
      async (url) => {
        calls.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/') {
          return response(url, 200, `
            <html><head>
              <link rel="stylesheet" href="/assets/site.css">
              <link rel="canonical" href="/canonical">
              <link rel="alternate" hreflang="uk" href="/uk/">
              <link rel="preload" as="script" href="/assets/app.js">
            </head><body><a href="/about">About</a></body></html>
          `);
        }
        if (url === 'https://example.com/about') {
          return response(url, 200, '<html><body>About</body></html>');
        }
        return response(url, 404, '', 'text/plain');
      },
    );

    const home = result.pages.find((page) => page.requestedUrl === 'https://example.com/');
    expect(home?.parsed?.links.filter((link) => link.linkKind === 'link')).toHaveLength(4);
    expect(home?.parsed?.canonical).toBe('https://example.com/canonical');
    expect(home?.parsed?.hreflang).toEqual([
      { lang: 'uk', href: '/uk/', resolvedUrl: 'https://example.com/uk/' },
    ]);
    expect(calls).toContain('https://example.com/about');
    expect(calls).not.toContain('https://example.com/assets/site.css');
    expect(calls).not.toContain('https://example.com/canonical');
    expect(calls).not.toContain('https://example.com/uk/');
    expect(calls).not.toContain('https://example.com/assets/app.js');
    expect(result.queue.some((item) => item.url.includes('/assets/'))).toBe(false);
  });

  it('continues crawling when robots.txt returns an unavailable 4xx status', async () => {
    const calls: string[] = [];
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) => {
        calls.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 410, '', 'text/plain');
        if (url === 'https://example.com/') {
          return response(url, 200, '<html><body><a href="/about">About</a></body></html>');
        }
        return response(url, 200, '<html><body><h1>About</h1></body></html>');
      },
    );

    expect(result.robots.status).toBe('unavailable');
    expect(result.crawlBlockedReason).toBeNull();
    expect(result.pages.map((page) => page.requestedUrl)).toEqual([
      'https://example.com/',
      'https://example.com/about',
    ]);
    expect(calls).toContain('https://example.com/about');
  });

  it('does not crawl pages when robots policy is unreachable', async () => {
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) => {
        if (url.endsWith('/robots.txt')) throw new Error('network unavailable');
        throw new Error('page must not be fetched');
      },
    );

    expect(result.pages).toHaveLength(0);
    expect(result.counts.skipped).toBe(1);
    expect(result.crawlBlockedReason).toContain('paused');
  });

  it('does not follow internal links in sitemap-only mode', async () => {
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'sitemap' },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(url, 200, '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/from-sitemap</loc></url></urlset>', 'application/xml');
        }
        if (url.endsWith('/from-sitemap')) {
          return response(url, 200, '<html><body><a href="/not-followed">Next</a></body></html>');
        }
        return response(url, 404, '', 'text/plain');
      },
    );

    expect(result.pages.map((page) => page.requestedUrl)).toEqual(['https://example.com/from-sitemap']);
    expect(result.queue.some((item) => item.url.endsWith('/not-followed'))).toBe(false);
  });

  it.each([
    ['text/html; charset=utf-8', true],
    ['TEXT/HTML', true],
    ['application/xhtml+xml; charset=UTF-8', true],
    ['text/htmlx', false],
    ['application/xhtml+xml-invalid', false],
    ['', false],
  ])('recognizes only supported HTML media types (%s)', async (contentType, shouldParse) => {
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) => url.endsWith('/robots.txt')
        ? response(url, 404, '', 'text/plain')
        : response(url, 200, '<html><body><title>Test</title></body></html>', contentType),
    );

    expect(result.pages[0]?.parsed !== null).toBe(shouldParse);
    expect(result.pages[0]?.skipReason).toBe(shouldParse ? null : 'Response is not HTML; document was not parsed.');
    expect(result.counts.completed).toBe(1);
  });

  it('records non-HTML responses without attempting HTML parsing', async () => {
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) => url.endsWith('/robots.txt')
        ? response(url, 404, '', 'text/plain')
        : response(url, 200, 'plain text', 'text/plain'),
    );

    expect(result.pages[0]).toMatchObject({
      parsed: null,
      skipReason: 'Response is not HTML; document was not parsed.',
    });
    expect(result.counts.completed).toBe(1);
  });

  it('reports when robots.txt disallows every initial crawl URL', async () => {
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) => url.endsWith('/robots.txt')
        ? response(url, 200, 'User-agent: *\nDisallow: /', 'text/plain')
        : response(url, 200, '<html><body></body></html>'),
    );

    expect(result.pages).toHaveLength(0);
    expect(result.counts.skipped).toBe(1);
    expect(result.crawlBlockedReason).toBe(
      'robots.txt disallows every discovered URL; page crawling is blocked.',
    );
  });

  it('does not report a site-wide robots block when at least one seed URL is allowed', async () => {
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        if (url.endsWith('/robots.txt')) {
          return response(url, 200, 'User-agent: *\nDisallow: /private', 'text/plain');
        }
        if (url.endsWith('/sitemap.xml')) {
          return response(url, 200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/private</loc></url></urlset>',
            'application/xml',
          );
        }
        return response(url, 200, '<html><body></body></html>');
      },
    );

    expect(result.pages.map((page) => page.requestedUrl)).toEqual(['https://example.com/']);
    expect(result.queue.find((item) => item.url.endsWith('/private'))).toMatchObject({
      status: 'skipped',
      skipReason: expect.stringContaining('Blocked by robots.txt'),
    });
    expect(result.crawlBlockedReason).toBeNull();
  });

  it('does not report a global robots block when a sitemap seed on another origin is crawlable', async () => {
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'sitemap', includeSubdomains: true },
      async (url) => {
        if (url === 'https://example.com/robots.txt') return response(url, 503, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml') {
          return response(url, 200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://www.example.com/page</loc></url></urlset>',
            'application/xml',
          );
        }
        if (url === 'https://www.example.com/robots.txt') return response(url, 404, '', 'text/plain');
        if (url === 'https://www.example.com/page') return response(url, 200, '<html><body></body></html>');
        throw new Error(`Unexpected request: ${url}`);
      },
    );

    expect(result.pages.map((page) => page.requestedUrl)).toEqual(['https://www.example.com/page']);
    expect(result.crawlBlockedReason).toBeNull();
  });

  it('checks redirect destinations against the parsed robots policy', async () => {
    let redirectReason: string | null | undefined;
    const fetcher = async (url: string, options: import('./http-fetcher.js').HttpFetcherOptions) => {
      if (url.endsWith('/robots.txt')) return response(url, 200, 'User-agent: *\nDisallow: /private', 'text/plain');
      redirectReason = await options.validateRedirect?.('https://example.com/private') ?? null;
      throw new Error('Simulated redirect blocked by robots policy');
    };

    const result = await runCrawl({ startUrl: 'https://example.com/', mode: 'crawl' }, fetcher);
    expect(redirectReason).toContain('Blocked by robots.txt rule: Disallow: /private');
    expect(result.pages[0]?.error).toContain('Simulated redirect blocked');
  });

  it('checks www redirect destinations against that origin robots policy', async () => {
    const calls: string[] = [];
    let redirectRejection: string | null = null;
    const fetcher = async (url: string, options: import('./http-fetcher.js').HttpFetcherOptions) => {
      calls.push(url);
      if (url === 'https://example.com/robots.txt') {
        return response(url, 200, 'User-agent: *\nAllow: /', 'text/plain');
      }
      if (url === 'https://www.example.com/robots.txt') {
        return response(url, 200, 'User-agent: *\nDisallow: /private', 'text/plain');
      }
      if (url === 'https://example.com/') {
        return response(url, 200, '<html><body><a href="/old">Old</a></body></html>');
      }
      if (url === 'https://example.com/old') {
        redirectRejection = await options.validateRedirect?.('https://www.example.com/private') ?? null;
        throw new Error('Simulated redirect rejected by destination robots policy');
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', includeSubdomains: true },
      fetcher,
    );

    expect(calls).toContain('https://www.example.com/robots.txt');
    expect(calls).not.toContain('https://www.example.com/private');
    expect(redirectRejection).toContain('Blocked by robots.txt rule: Disallow: /private');
    expect(result.pages.find((page) => page.requestedUrl === 'https://example.com/old')?.error)
      .toContain('Simulated redirect rejected');
  });

  it('respects robots disallow rules for discovered internal links', async () => {
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 200, 'User-agent: *\nDisallow: /private', 'text/plain');
        if (url.endsWith('/sitemap.xml')) return response(url, 404, '', 'application/xml');
        return response(url, 200, '<html><body><a href="/private">Private</a></body></html>');
      },
    );

    expect(result.pages).toHaveLength(1);
    expect(result.queue.some((item) => item.url.endsWith('/private'))).toBe(false);
    expect(result.pages[0]?.parsed?.links).toEqual([
      expect.objectContaining({ resolvedUrl: 'https://example.com/private', isInternal: true }),
    ]);
  });

  it('follows links from noindex pages unless nofollow is also specified', async () => {
    const calls: string[] = [];
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        calls.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(url, 200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/noindex</loc></url></urlset>',
            'application/xml',
          );
        }
        if (url === 'https://example.com/noindex') {
          return response(url, 200,
            '<html><head><meta name="robots" content="noindex follow"></head><body><a href="/child">Child</a></body></html>',
          );
        }
        return response(url, 200, '<html><body><h1>Child</h1></body></html>');
      },
    );

    const noindexPage = result.pages.find((page) => page.requestedUrl === 'https://example.com/noindex');
    expect(noindexPage?.parsed?.metaRobots).toContain('noindex');
    expect(calls).toContain('https://example.com/noindex');
    expect(calls).toContain('https://example.com/child');
    expect(result.queue.find((item) => item.url.endsWith('/child'))).toMatchObject({ status: 'completed' });
  });

  it('does not enqueue an individual link marked rel=nofollow', async () => {
    const calls: string[] = [];
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) => {
        calls.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        return response(url, 200,
          '<html><body><a href="/nofollow" rel="nofollow">Do not follow</a><a href="/follow">Follow</a></body></html>');
      },
    );

    expect(calls).not.toContain('https://example.com/nofollow');
    expect(calls).toContain('https://example.com/follow');
    expect(result.pages[0]?.parsed?.links).toEqual(expect.arrayContaining([
      expect.objectContaining({ resolvedUrl: 'https://example.com/nofollow', rel: ['nofollow'] }),
      expect.objectContaining({ resolvedUrl: 'https://example.com/follow', rel: [] }),
    ]));
  });

  it.each([
    ['meta robots nofollow', '<meta name="robots" content="noindex, nofollow">'],
    ['X-Robots-Tag nofollow', ''],
  ])('does not follow links when %s is present', async (_label, meta) => {
    const calls: string[] = [];
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) => {
        calls.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        const page = response(url, 200, `<html><head>${meta}</head><body><a href="/child">Child</a></body></html>`);
        if (_label === 'X-Robots-Tag nofollow') page.headers['x-robots-tag'] = 'nofollow';
        return page;
      },
    );

    expect(calls).not.toContain('https://example.com/child');
    expect(result.pages[0]?.parsed?.links).toEqual([
      expect.objectContaining({ resolvedUrl: 'https://example.com/child', isInternal: true }),
    ]);
  });
});


describe('resumable crawl batches', () => {
  it('creates a bounded template session and includes sitemap inventory in crawl-only mode', async () => {
    const urls = ['https://example.com/', 'https://example.com/service', 'https://example.com/article'];
    const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls
      .map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;
    const state = await initializeCrawl(
      {
        startUrl: 'https://example.com/',
        mode: 'crawl',
        templateDeepAudit: true,
        allowExpressFallback: false,
      },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml') return response(url, 200, xml, 'application/xml');
        throw new Error(`Unexpected request during initialization: ${url}`);
      },
    );

    expect(state.options.mode).toBe('crawl');
    expect(state.templateAudit).toMatchObject({ phase: 'discovery', discoveryMaxPages: 25, fullAuditMaxPages: 500 });
    expect(state.templateAudit?.plan.inventoryUrlCount).toBe(3);
    expect(state.templateAudit?.diagnostics).toEqual([
      expect.objectContaining({
        sequence: 1,
        type: 'initial_plan',
        details: expect.objectContaining({ inventoryUrlCount: 3, selectedUrlCount: 2, pageBudget: 25 }),
      }),
    ]);
    expect(state.queueSnapshot.items.filter((item) => item.sources.includes('sitemap'))).toHaveLength(3);
    expect(state.queueSnapshot.items.filter((item) => item.status === 'queued')).toHaveLength(2);
  });

  it('allows Template Deep Audit when the sitemap inventory exceeds the Full Audit limit', async () => {
    const urls = Array.from({ length: 682 }, (_, index) =>
      `https://example.com/page-${index}`,
    );
    const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls
      .map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;
    const state = await initializeCrawl(
      {
        startUrl: 'https://example.com/',
        mode: 'sitemap',
        templateDeepAudit: true,
        allowExpressFallback: false,
      },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml') return response(url, 200, xml, 'application/xml');
        throw new Error(`Unexpected request during initialization: ${url}`);
      },
    );

    expect(state.templateAudit?.plan.inventoryUrlCount).toBe(683);
    expect(state.templateAudit?.plan.selectedUrlCount).toBeLessThanOrEqual(25);
    expect(state.templateAudit?.plan.selectedUrlCount).toBeGreaterThan(0);
  });

  it('persists page analysis and budget snapshots in the Template Discovery diagnostic timeline', async () => {
    const urls = ['https://example.com/', 'https://example.com/service', 'https://example.com/article'];
    const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls
      .map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;
    const fetcher = async (url: string) => {
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url === 'https://example.com/sitemap.xml') return response(url, 200, xml, 'application/xml');
      return response(url, 200, '<html><head><title>Home</title></head><body><main><h1>Home</h1></main></body></html>');
    };
    const state = await initializeCrawl({
      startUrl: 'https://example.com/',
      mode: 'crawl',
      templateDeepAudit: true,
      allowExpressFallback: false,
    }, fetcher);

    const batch = await processCrawlBatch(state, 1, fetcher);

    expect(batch.state.templateAudit?.diagnostics?.at(-1)?.type).toBe('budget_snapshot');
    expect(batch.state.templateAudit?.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'initial_plan',
      }),
      expect.objectContaining({
        type: 'page_analyzed',
        urls: ['https://example.com/'],
      }),
      expect.objectContaining({
        type: 'budget_snapshot',
        details: expect.objectContaining({ budget: 25, completed: 1 }),
      }),
    ]));
  });

  it('initializes robots once and resumes from persisted state across bounded batches', async () => {
    const { initializeCrawl, processCrawlBatch } = await import('./crawl-runner.js');
    const calls: string[] = [];
    const fetcher = async (url: string) => {
      calls.push(url);
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url === 'https://example.com/') {
        return response(url, 200, '<html><body><a href="/one">One</a><a href="/two">Two</a></body></html>');
      }
      return response(url, 200, '<html><body><h1>Page</h1></body></html>');
    };

    let state = await initializeCrawl({ startUrl: 'https://example.com/', mode: 'crawl' }, fetcher);
    const first = await processCrawlBatch(state, 1, fetcher);
    state = first.state;

    expect(first.processed).toBe(1);
    expect(first.processedPages).toHaveLength(1);
    expect(first.processedPages[0]?.requestedUrl).toBe('https://example.com/');
    expect(first.changedQueueItems.map((item) => item.url)).toContain('https://example.com/');
    expect(first.newDiscoverySources).toEqual([
      { url: 'https://example.com/one', source: 'internal_link' },
      { url: 'https://example.com/two', source: 'internal_link' },
    ]);
    expect(first.hasMore).toBe(true);
    expect(state.pages).toHaveLength(1);

    // JSON round-trip models persistence between independent worker invocations.
    state = JSON.parse(JSON.stringify(state)) as typeof state;
    const second = await processCrawlBatch(state, 1, fetcher);
    state = second.state;
    expect(second.processed).toBe(1);
    expect(second.hasMore).toBe(true);

    const third = await processCrawlBatch(second.state, 1, fetcher);
    expect(third.processed).toBe(1);
    expect(third.hasMore).toBe(false);
    expect(third.state.pages).toHaveLength(3);
    expect(calls.filter((url) => url.endsWith('/robots.txt'))).toHaveLength(1);
    expect(calls.filter((url) => url === 'https://example.com/')).toHaveLength(1);
  });

  it('parses a redirected final URL only once, including across persisted batches', async () => {
    const { initializeCrawl, processCrawlBatch } = await import('./crawl-runner.js');
    const calls: string[] = [];
    const fetcher = async (url: string) => {
      calls.push(url);
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url === 'https://example.com/') {
        return response(url, 200, '<html><body><a href="/a-old-a">A</a><a href="/a-old-b">B</a></body></html>');
      }
      if (url === 'https://example.com/a-old-a' || url === 'https://example.com/a-old-b') {
        return {
          ...response(url, 200, '<html><body><a href="next">Next</a></body></html>'),
          finalUrl: 'https://example.com/folder/landing',
          redirectChain: [{ from: url, to: 'https://example.com/folder/landing', status: 301 }],
        };
      }
      if (url === 'https://example.com/folder/next') return response(url, 200, '<html><body>Next</body></html>');
      throw new Error(`Unexpected request: ${url}`);
    };

    let state = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', concurrency: 1 },
      fetcher,
    );
    state = (await processCrawlBatch(state, 1, fetcher)).state;
    const firstRedirect = await processCrawlBatch(state, 1, fetcher);
    state = JSON.parse(JSON.stringify(firstRedirect.state)) as typeof firstRedirect.state;
    const secondRedirect = await processCrawlBatch(state, 1, fetcher);

    expect(firstRedirect.processedPages[0]).toMatchObject({
      requestedUrl: 'https://example.com/a-old-a',
      finalUrl: 'https://example.com/folder/landing',
      parsed: { links: [expect.objectContaining({ resolvedUrl: 'https://example.com/folder/next' })] },
    });
    expect(secondRedirect.processedPages[0]).toMatchObject({
      requestedUrl: 'https://example.com/a-old-b',
      finalUrl: 'https://example.com/folder/landing',
      parsed: null,
      skipReason: 'Final URL was already processed from another requested URL.',
    });
    expect(calls.filter((url) => url === 'https://example.com/folder/next')).toHaveLength(0);
    expect(secondRedirect.state.pages.filter((page) => page.parsed !== null)).toHaveLength(2);
    expect(secondRedirect.state.pages.filter((page) => page.finalUrl === 'https://example.com/folder/landing' && page.parsed)).toHaveLength(1);
  });

  it('deduplicates concurrent requests that redirect to the same final URL', async () => {
    const { initializeCrawl, processCrawlBatch } = await import('./crawl-runner.js');
    const calls: string[] = [];
    let redirectRequests = 0;
    let releaseRedirects!: () => void;
    const bothRedirectsStarted = new Promise<void>((resolve) => {
      releaseRedirects = resolve;
    });
    const fetcher = async (url: string) => {
      calls.push(url);
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url === 'https://example.com/') {
        return response(url, 200, '<html><body><a href="/alias-a">A</a><a href="/alias-b">B</a></body></html>');
      }
      if (url === 'https://example.com/alias-a' || url === 'https://example.com/alias-b') {
        redirectRequests += 1;
        if (redirectRequests === 2) releaseRedirects();
        await bothRedirectsStarted;
        return {
          ...response(url, 200, '<html><body><h1>Shared destination</h1></body></html>'),
          finalUrl: 'https://example.com/shared-destination',
          redirectChain: [{ from: url, to: 'https://example.com/shared-destination', status: 301 }],
        };
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    let state = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', concurrency: 2 },
      fetcher,
    );
    state = (await processCrawlBatch(state, 1, fetcher)).state;
    const batch = await processCrawlBatch(state, 2, fetcher);

    expect(redirectRequests).toBe(2);
    expect(batch.processedPages.filter((page) => page.parsed !== null)).toHaveLength(1);
    expect(batch.processedPages.filter((page) => page.skipReason === 'Final URL was already processed from another requested URL.')).toHaveLength(1);
    expect(batch.state.pages.filter((page) => page.finalUrl === 'https://example.com/shared-destination' && page.parsed !== null)).toHaveLength(1);
  });

  it('does not fetch a URL that was already processed as a redirect destination in a prior batch', async () => {
    const { initializeCrawl, processCrawlBatch } = await import('./crawl-runner.js');
    const calls: string[] = [];
    const fetcher = async (url: string) => {
      calls.push(url);
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url === 'https://example.com/') {
        return response(url, 200, '<html><body><a href="/a-old">Old</a><a href="/z-landing">Landing</a></body></html>');
      }
      if (url === 'https://example.com/a-old') {
        return {
          ...response(url, 200, '<html><body><h1>Landing</h1></body></html>'),
          finalUrl: 'https://example.com/z-landing',
          redirectChain: [{ from: url, to: 'https://example.com/z-landing', status: 301 }],
        };
      }
      if (url === 'https://example.com/z-landing') {
        return response(url, 200, '<html><body><h1>Duplicate fetch</h1></body></html>');
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    let state = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', concurrency: 1 },
      fetcher,
    );
    state = (await processCrawlBatch(state, 1, fetcher)).state;
    state = (await processCrawlBatch(state, 1, fetcher)).state;
    const landingBatch = await processCrawlBatch(state, 1, fetcher);

    expect(landingBatch.processedPages[0]).toMatchObject({
      requestedUrl: 'https://example.com/z-landing',
      finalUrl: 'https://example.com/z-landing',
      status: 200,
      contentType: 'text/html',
      parsed: null,
      skipReason: 'URL was already processed as the final destination of another request.',
    });
    expect(calls.filter((url) => url === 'https://example.com/z-landing')).toHaveLength(0);
    expect(landingBatch.state.pages.filter((page) => page.parsed !== null)).toHaveLength(2);
  });

  it('does not refetch completed URLs after restoring a session snapshot', async () => {
    const { initializeCrawl, processCrawlBatch } = await import('./crawl-runner.js');
    const calls: string[] = [];
    const fetcher = async (url: string) => {
      calls.push(url);
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      return response(url, 200, '<html><body></body></html>');
    };

    const initialized = await initializeCrawl({ startUrl: 'https://example.com/', mode: 'crawl' }, fetcher);
    const completed = await processCrawlBatch(initialized, 1, fetcher);
    const restored = JSON.parse(JSON.stringify(completed.state)) as typeof completed.state;
    const resumed = await processCrawlBatch(restored, 1, fetcher);

    expect(resumed.processed).toBe(0);
    expect(resumed.hasMore).toBe(false);
    expect(calls.filter((url) => url === 'https://example.com/')).toHaveLength(1);
  });

  it('preserves start URL and sitemap as separate discovery sources', async () => {
    const { initializeCrawl } = await import('./crawl-runner.js');
    const state = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'combined' },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) {
          return response(url, 200, '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc></url></urlset>', 'application/xml');
        }
        throw new Error('Page fetching must not happen during initialization');
      },
    );

    expect(state.queueSnapshot.items).toHaveLength(1);
    expect(state.queueSnapshot.items[0]?.sources).toEqual(['sitemap', 'start_url']);
  });

  it('rejects invalid batch sizes', async () => {
    const { initializeCrawl, processCrawlBatch } = await import('./crawl-runner.js');
    const state = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      async (url) => response(url, 404, '', 'text/plain'),
    );

    await expect(processCrawlBatch(state, 0, async (url) => response(url, 404))).rejects.toThrow(RangeError);
    await expect(processCrawlBatch(state, 1.5, async (url) => response(url, 404))).rejects.toThrow(RangeError);
    await expect(processCrawlBatch(state, 1_001, async (url) => response(url, 404))).rejects.toThrow(RangeError);
  });

  it('enforces the page cap across the start URL and discovered links', async () => {
    const fetched: string[] = [];
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', maxPages: 2 },
      async (url) => {
        fetched.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/') {
          return response(url, 200, '<html><body><a href="/one">One</a><a href="/two">Two</a></body></html>');
        }
        return response(url, 200, '<html><body></body></html>');
      },
    );

    expect(result.counts.completed).toBe(2);
    expect(result.queue).toHaveLength(2);
    expect(result.queue.some((item) => item.url.endsWith('/two'))).toBe(false);
    expect(result.queueSnapshot.overflowInternalLinkCount).toBe(1);
    expect(result.queueSnapshot.overflowInternalLinkSamples).toEqual([
      expect.objectContaining({ url: 'https://example.com/two', reason: 'Maximum page count reached' }),
    ]);
    expect(fetched).not.toContain('https://example.com/two');
  });

  it('enforces the maximum crawl depth for discovered links', async () => {
    const fetched: string[] = [];
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', maxDepth: 0 },
      async (url) => {
        fetched.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        return response(url, 200, '<html><body><a href="/child">Child</a></body></html>');
      },
    );

    expect(result.counts.completed).toBe(1);
    expect(result.queue.some((item) => item.url.endsWith('/child'))).toBe(false);
    expect(result.queueSnapshot.overflowInternalLinkCount).toBe(1);
    expect(result.queueSnapshot.overflowInternalLinkSamples).toEqual([
      expect.objectContaining({ url: 'https://example.com/child', depth: 1, reason: 'Maximum crawl depth reached' }),
    ]);
    expect(fetched).not.toContain('https://example.com/child');
  });

});

describe('HTTP response and transport failure handling', () => {
  it.each([404, 429, 500, 503])(
    'records HTTP %i as a received response rather than a transport failure',
    async (status) => {
      const { initializeCrawl, processCrawlBatch } = await import('./crawl-runner.js');
      const fetcher = async (url: string) => {
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml')) return response(url, 404, '', 'text/plain');
        const result = response(url, status, 'upstream response', 'text/html');
        return status === 429 || status === 503
          ? { ...result, headers: { ...result.headers, 'retry-after': '0' } }
          : result;
      };

      const initialized = await initializeCrawl(
        { startUrl: 'https://example.com/', mode: 'crawl' },
        fetcher,
      );
      let batch = await processCrawlBatch(initialized, 1, fetcher);
      while (batch.hasMore) batch = await processCrawlBatch(batch.state, 1, fetcher);
      const page = batch.state.pages.find((item) => item.requestedUrl === 'https://example.com/');

      expect(page).toMatchObject({
        requestedUrl: 'https://example.com/',
        finalUrl: 'https://example.com/',
        status,
        error: null,
        parsed: null,
      });
      expect(batch.state.queueSnapshot.items.find((item) => item.url === 'https://example.com/'))
        .toMatchObject({ status: 'completed', attempts: status === 429 || status === 503 ? 3 : 1 });
      if (status === 429 || status === 503) {
        expect(page?.retryDiagnostics).toHaveLength(3);
        expect(page?.retryDiagnostics?.at(-1)).toMatchObject({ status, exhausted: true, reason: 'retry_budget_exhausted' });
      }
    },
  );

  it('retries a throttled URL, then preserves its retry history when the next attempt succeeds', async () => {
    let pageCalls = 0;
    const fetcher = async (url: string) => {
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url.endsWith('/sitemap.xml')) return response(url, 404, '', 'text/plain');
      pageCalls += 1;
      if (pageCalls === 1) {
        const throttled = response(url, 429, 'slow down');
        return { ...throttled, headers: { ...throttled.headers, 'retry-after': '0' } };
      }
      return response(url, 200, '<html><body><h1>Recovered</h1></body></html>');
    };
    const state = await initializeCrawl({ startUrl: 'https://example.com/', mode: 'crawl' }, fetcher);
    const first = await processCrawlBatch(state, 1, fetcher);
    expect(first.hasMore).toBe(true);
    expect(first.state.pages).toHaveLength(0);
    expect(first.state.queueSnapshot.items.find((item) => item.url === 'https://example.com/'))
      .toMatchObject({ status: 'queued', attempts: 1, retryDiagnostics: [{ status: 429, attempt: 1, exhausted: false }] });
    const second = await processCrawlBatch(first.state, 1, fetcher);
    const page = second.state.pages.find((item) => item.requestedUrl === 'https://example.com/');
    expect(page).toMatchObject({ status: 200, error: null });
    expect(page?.retryDiagnostics).toHaveLength(1);
    expect(second.state.queueSnapshot.items.find((item) => item.url === 'https://example.com/'))
      .toMatchObject({ status: 'completed', attempts: 2 });
  });

  it('applies a 429 cooldown only to the exact origin while another in-scope origin continues', async () => {
    const sitemap = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a</loc></url><url><loc>https://www.example.com/b</loc></url></urlset>';
    const fetchedPages: string[] = [];
    const fetcher = async (url: string) => {
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url === 'https://example.com/sitemap.xml') return response(url, 200, sitemap, 'application/xml');
      fetchedPages.push(url);
      if (url === 'https://example.com/a') {
        const throttled = response(url, 429, 'slow down');
        return { ...throttled, headers: { ...throttled.headers, 'retry-after': '30' } };
      }
      return response(url, 200, '<html><body><h1>Other origin</h1></body></html>');
    };
    const initialized = await initializeCrawl({
      startUrl: 'https://example.com/', mode: 'sitemap', includeSubdomains: true, concurrency: 1,
    }, fetcher);
    const batch = await processCrawlBatch(initialized, 2, fetcher);
    expect(fetchedPages).toEqual(['https://example.com/a', 'https://www.example.com/b']);
    expect(batch.processedPages.map((page) => page.requestedUrl)).toEqual(['https://www.example.com/b']);
    expect(batch.processedPages[0]).toMatchObject({ status: 200, error: null });
    expect(batch.state.originCooldowns?.['https://example.com']).toBeGreaterThan(Date.now());
    expect(batch.state.originCooldowns?.['https://www.example.com']).toBeUndefined();
    expect(batch.hasMore).toBe(true);
  });

  it('records a transport exception as a failed URL with its error message', async () => {
    const { initializeCrawl, processCrawlBatch } = await import('./crawl-runner.js');
    const fetcher = async (url: string) => {
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url.endsWith('/sitemap.xml')) return response(url, 404, '', 'text/plain');
      throw new Error('socket reset');
    };

    const initialized = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl' },
      fetcher,
    );
    const batch = await processCrawlBatch(initialized, 1, fetcher);
    const page = batch.processedPages.find((item) => item.requestedUrl === 'https://example.com/');

    expect(page).toMatchObject({
      requestedUrl: 'https://example.com/',
      status: null,
      error: 'socket reset',
    });
    expect(batch.state.queueSnapshot.items.find((item) => item.url === 'https://example.com/'))
      .toMatchObject({ status: 'failed', failureReason: 'socket reset', attempts: 1 });
  });
});


describe('iterative structured-data relationship discovery', () => {
  it('follows ItemList to a detail page, follows its breadcrumb to a category, and deduplicates the cycle', async () => {
    const fetched: string[] = [];
    const jsonLd = (value: unknown) => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
    const result = await runCrawl(
      {
        startUrl: 'https://example.com/',
        mode: 'crawl',
        maxPages: 5,
        maxDepth: 4,
        concurrency: 1,
      },
      async (url) => {
        fetched.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/') {
          return response(url, 200, jsonLd({
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            itemListElement: [{ '@type': 'ListItem', position: 1, item: { '@type': 'Product', name: 'Helmet', url: '/product/helmet' } }],
          }));
        }
        if (url === 'https://example.com/product/helmet') {
          return response(url, 200, jsonLd({
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: [{ '@type': 'ListItem', position: 1, item: { '@id': 'https://example.com/category/helmets', name: 'Helmets' } }],
          }));
        }
        if (url === 'https://example.com/category/helmets') {
          return response(url, 200, jsonLd({
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            itemListElement: [{ '@type': 'ListItem', url: '/product/helmet' }],
          }));
        }
        throw new Error(`Unexpected page request: ${url}`);
      },
    );

    expect(result.pages.filter((page) => page.parsed !== null).map((page) => page.requestedUrl).sort()).toEqual([
      'https://example.com/',
      'https://example.com/category/helmets',
      'https://example.com/product/helmet',
    ]);
    expect(fetched.filter((url) => url === 'https://example.com/product/helmet')).toHaveLength(1);
    expect(fetched.filter((url) => url === 'https://example.com/category/helmets')).toHaveLength(1);
    expect(result.counts.completed).toBe(3);
  });

  it('does not expand ItemList relationships from a nofollow source page', async () => {
    const fetched: string[] = [];
    const jsonLd = `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      itemListElement: [{ '@type': 'ListItem', url: '/private/product' }],
    })}</script>`;
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', maxPages: 5 },
      async (url) => {
        fetched.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url.endsWith('/sitemap.xml') || url.endsWith('/sitemap_index.xml') || url.endsWith('/sitemap-index.xml')) {
          return response(url, 404, '', 'application/xml');
        }
        if (url === 'https://example.com/') {
          return response(url, 200, `<html><head><meta name="robots" content="nofollow"><link rel="canonical" href="/canonical-target"><link rel="alternate" hreflang="uk" href="/uk-target"></head><body>${jsonLd}</body></html>`);
        }
        throw new Error(`A nofollow relationship target must not be fetched: ${url}`);
      },
    );

    expect(result.pages.filter((page) => page.parsed !== null)).toHaveLength(1);
    expect(fetched).not.toContain('https://example.com/private/product');
  });

  it('applies robots.txt policy before fetching structured-data relationship targets', async () => {
    const fetched: string[] = [];
    const jsonLd = `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      itemListElement: [{ '@type': 'ListItem', url: '/private/product' }],
    })}</script>`;
    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', maxPages: 5 },
      async (url) => {
        fetched.push(url);
        if (url === 'https://example.com/robots.txt') {
          return response(url, 200, 'User-agent: *\nDisallow: /private', 'text/plain');
        }
        if (url === 'https://example.com/') return response(url, 200, `<html><body>${jsonLd}</body></html>`);
        if (url.endsWith('/sitemap.xml') || url.endsWith('/sitemap_index.xml') || url.endsWith('/sitemap-index.xml')) {
          return response(url, 404, '', 'application/xml');
        }
        throw new Error(`A robots-disallowed relationship target must not be fetched: ${url}`);
      },
    );

    expect(result.pages.filter((page) => page.parsed !== null)).toHaveLength(1);
    expect(fetched).not.toContain('https://example.com/private/product');
    expect(result.queue.some((item) => item.url === 'https://example.com/private/product')).toBe(false);
  });

  it('includes structured-data relationship provenance in persisted discovery deltas', async () => {
    const jsonLd = `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      itemListElement: [{ '@type': 'ListItem', url: '/product/helmet' }],
    })}</script>`;
    const fetcher = async (url: string) => {
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url.endsWith('/sitemap.xml') || url.endsWith('/sitemap_index.xml') || url.endsWith('/sitemap-index.xml')) {
        return response(url, 404, '', 'application/xml');
      }
      if (url === 'https://example.com/') {
        return response(url, 200, `<html><body>${jsonLd}</body></html>`);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const state = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', maxPages: 5 },
      fetcher,
    );
    const batch = await processCrawlBatch(state, 1, fetcher);

    expect(batch.newDiscoverySources).toEqual([
      { url: 'https://example.com/product/helmet', source: 'structured_data_relationship' },
      { url: 'https://example.com/product/helmet', source: 'internal_link' },
    ]);
  });

  it('finishes Template Deep Audit after its bounded sample without expanding to the full sitemap', async () => {
    const htmlUrls = [
      'https://example.com/',
      ...Array.from({ length: 30 }, (_, index) => `https://example.com/blog/article-${String(index).padStart(2, '0')}`),
    ];
    const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${htmlUrls
      .map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;
    const htmlCalls: string[] = [];
    const fetcher = async (url: string) => {
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url === 'https://example.com/sitemap.xml') return response(url, 200, xml, 'application/xml');
      htmlCalls.push(url);
      const html = url === 'https://example.com/'
        ? '<html><head><title>Home</title></head><body><main><h1>Home</h1><a href="/linked-only">Linked only</a></main></body></html>'
        : '<html><head><title>Page</title></head><body><main><h1>Page</h1></main></body></html>';
      return response(url, 200, html);
    };

    let state = await initializeCrawl(
      {
        startUrl: 'https://example.com/',
        mode: 'combined',
        allowExpressFallback: false,
        templateDeepAudit: true,
      },
      fetcher,
    );

    expect(state.templateAudit?.phase).toBe('discovery');
    expect(state.templateAudit?.plan.selectedUrlCount).toBe(2);
    expect(state.queueSnapshot.items.filter((item) => item.status === 'queued')).toHaveLength(2);
    expect(state.queueSnapshot.items.filter((item) =>
      item.skipReason === TEMPLATE_AUDIT_UNSELECTED_REASON,
    )).toHaveLength(29);

    let discoveryBatches = 0;
    while (state.templateAudit?.phase === 'discovery' && discoveryBatches < 30) {
      const batch = await processCrawlBatch(state, 25, fetcher);
      state = JSON.parse(JSON.stringify(batch.state)) as typeof state;
      discoveryBatches += 1;
    }

    expect(state.templateAudit?.phase).toBe('completed');
    expect(htmlCalls).toHaveLength(3);
    expect(new Set(htmlCalls).size).toBe(3);

    expect(state.pages).toHaveLength(3);
    expect(state.queueSnapshot.items.filter((item) => item.status === 'queued')).toHaveLength(0);
    expect(state.queueSnapshot.items.filter((item) => item.skipReason === TEMPLATE_AUDIT_UNSELECTED_REASON)).toHaveLength(28);
    expect(state.queueSnapshot.items.find((item) => item.url === 'https://example.com/linked-only')).toBeUndefined();
    expect(htmlCalls).not.toContain('https://example.com/linked-only');
    const finalBatch = await processCrawlBatch(state, 25, fetcher);
    expect(finalBatch.hasMore).toBe(false);
    expect(finalBatch.state.pages).toHaveLength(3);
  });

  it('admits all hreflang counterparts together within the same 25-fetch budget', async () => {
    const htmlUrls = [
      'https://example.com/',
      ...Array.from({ length: 30 }, (_, index) => `https://example.com/blog/article-${String(index).padStart(2, '0')}`),
    ];
    const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${htmlUrls
      .map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;
    const targets = ['https://example.com/uk/blog/article-28', 'https://example.com/ru/blog/article-28'];
    const htmlCalls: string[] = [];
    const fetcher = async (url: string) => {
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url === 'https://example.com/sitemap.xml') return response(url, 200, xml, 'application/xml');
      htmlCalls.push(url);
      const html = url === 'https://example.com/'
        ? '<html><head><link rel="alternate" hreflang="uk" href="/uk/blog/article-28"><link rel="alternate" hreflang="ru" href="/ru/blog/article-28"></head><body><h1>Home</h1></body></html>'
        : '<html><body><h1>Page</h1></body></html>';
      return response(url, 200, html);
    };

    let state = await initializeCrawl(
      {
        startUrl: 'https://example.com/',
        mode: 'combined',
        allowExpressFallback: false,
        templateDeepAudit: true,
      },
      fetcher,
    );
    expect(state.templateAudit?.phase).toBe('discovery');
    expect(state.templateAudit?.plan.selectedUrlCount).toBe(2);
    expect(state.sitemap?.entries.map((entry) => entry.loc)).not.toEqual(expect.arrayContaining(targets));
    expect(state.templateAudit?.plan.templates.flatMap((template) => template.selectedUrls)).not.toContain(targets[0]);
    expect(state.templateAudit?.plan.templates.flatMap((template) => template.selectedUrls)).not.toContain(targets[1]);

    const first = await processCrawlBatch(state, 1, fetcher);
    state = first.state;
    expect(htmlCalls).toEqual(['https://example.com/']);
    for (const target of targets) {
      expect(state.queueSnapshot.items.find((item) => item.url === target)).toMatchObject({
        status: 'queued',
        sources: ['internal_link'],
      });
    }
    expect(state.queueSnapshot.items.filter((item) =>
      item.skipReason === TEMPLATE_AUDIT_UNSELECTED_REASON,
    ).length).toBe(29);
    const template = state.templateAudit?.plan.templates.find((item) => item.hreflangGroups?.some((group) => targets.every((target) => group.includes(target))));
    expect(template?.selectedUrls).toEqual(expect.arrayContaining(targets));
    expect(template?.hreflangGroups).toEqual(expect.arrayContaining([expect.arrayContaining(['https://example.com/', ...targets])]));

    while (state.templateAudit?.phase === 'discovery') {
      state = (await processCrawlBatch(state, 25, fetcher)).state;
    }
    expect(state.templateAudit?.phase).toBe('completed');
    expect(htmlCalls).toHaveLength(5);
    for (const target of targets) expect(htmlCalls).toContain(target);
    expect(new Set(htmlCalls).size).toBe(5);
  });



  it('preserves page-level hreflang observations when locale references are not reciprocal', async () => {
    const sitemap = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc></url></urlset>';
    const targets = ['https://example.com/uk/home/', 'https://example.com/ru/home/'];
    const fetcher = async (url: string) => {
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url === 'https://example.com/sitemap.xml') return response(url, 200, sitemap, 'application/xml');
      if (url === 'https://example.com/') {
        return response(url, 200, '<html><head><link rel="alternate" hreflang="uk" href="/uk/home/"><link rel="alternate" hreflang="ru" href="/ru/home/"></head><body><h1>Home</h1></body></html>');
      }
      if (url === targets[0]) {
        // The Ukrainian page omits the Russian alternate: the relationship is not reciprocal.
        return response(url, 200, '<html><head><link rel="alternate" hreflang="uk" href="/uk/home/"><link rel="alternate" hreflang="x-default" href="/"></head><body><h1>Українська</h1></body></html>');
      }
      if (url === targets[1]) {
        return response(url, 200, '<html><head><link rel="alternate" hreflang="ru" href="/ru/home/"><link rel="alternate" hreflang="uk" href="/uk/home/"></head><body><h1>Русский</h1></body></html>');
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    let state = await initializeCrawl(
      {
        startUrl: 'https://example.com/',
        mode: 'combined',
        allowExpressFallback: false,
        templateDeepAudit: true,
      },
      fetcher,
    );
    while (state.templateAudit?.phase === 'discovery') {
      state = (await processCrawlBatch(state, 25, fetcher)).state;
    }

    const home = state.pages.find((page) => page.requestedUrl === 'https://example.com/');
    const ukrainian = state.pages.find((page) => page.requestedUrl === targets[0]);
    expect(home?.parsed?.hreflang.map((item) => item.resolvedUrl)).toEqual(targets);
    expect(ukrainian?.parsed?.hreflang.map((item) => item.resolvedUrl)).toEqual([
      targets[0],
      'https://example.com/',
    ]);
    const localeGroup = state.templateAudit?.plan.templates
      .flatMap((template) => template.hreflangGroups ?? [])
      .find((group) => targets.every((target) => group.includes(target)));
    expect(localeGroup).toEqual(expect.arrayContaining(['https://example.com/', ...targets]));
  });

  it('rejects the entire hreflang group when any counterpart is blocked by robots.txt', async () => {
    const sitemap = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc></url></urlset>';
    const targets = ['https://example.com/uk/home/', 'https://example.com/ru/home/'];
    const htmlCalls: string[] = [];
    const fetcher = async (url: string) => {
      if (url.endsWith('/robots.txt')) {
        return response(url, 200, 'User-agent: *\nDisallow: /ru/', 'text/plain');
      }
      if (url === 'https://example.com/sitemap.xml') return response(url, 200, sitemap, 'application/xml');
      htmlCalls.push(url);
      return response(url, 200, url === 'https://example.com/'
        ? '<html><head><link rel="alternate" hreflang="uk" href="/uk/home/"><link rel="alternate" hreflang="ru" href="/ru/home/"></head><body><h1>Home</h1></body></html>'
        : '<html><body><h1>Locale page</h1></body></html>');
    };

    let state = await initializeCrawl(
      {
        startUrl: 'https://example.com/',
        mode: 'combined',
        allowExpressFallback: false,
        templateDeepAudit: true,
      },
      fetcher,
    );
    state = (await processCrawlBatch(state, 1, fetcher)).state;

    expect(htmlCalls).toEqual(['https://example.com/']);
    for (const target of targets) {
      expect(state.queueSnapshot.items.some((item) => item.url === target)).toBe(false);
      expect(state.templateAudit?.plan.templates.flatMap((template) => template.selectedUrls)).not.toContain(target);
    }
    expect(state.templateAudit?.plan.selectedUrlCount).toBe(1);
    expect(state.templateAudit?.plan.templates.flatMap((template) => template.hreflangGroups ?? [])).toHaveLength(0);
  });

  it('replaces a complete sitemap locale group when hreflang targets need the full 25-page budget', async () => {
    const localeUrls = [
      'https://example.com/uk/zz-locale/page',
      'https://example.com/ru/zz-locale/page',
    ];
    const sitemapUrls = [
      'https://example.com/',
      ...Array.from({ length: 22 }, (_, index) => `https://example.com/a${String(index).padStart(2, '0')}/page`),
      ...localeUrls,
    ];
    const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${sitemapUrls
      .map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;
    const hreflangTargets = ['https://example.com/uk/home/', 'https://example.com/ru/home/'];
    const fetcher = async (url: string) => {
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url === 'https://example.com/sitemap.xml') return response(url, 200, xml, 'application/xml');
      const html = url === 'https://example.com/'
        ? '<html><head><link rel="alternate" hreflang="uk" href="/uk/home/"><link rel="alternate" hreflang="ru" href="/ru/home/"></head><body><h1>Home</h1></body></html>'
        : '<html><body><h1>Page</h1></body></html>';
      return response(url, 200, html);
    };

    let state = await initializeCrawl(
      {
        startUrl: 'https://example.com/',
        mode: 'combined',
        allowExpressFallback: false,
        templateDeepAudit: true,
      },
      fetcher,
    );
    expect(state.templateAudit?.plan.selectedUrlCount).toBe(25);
    const localeTemplate = state.templateAudit?.plan.templates.find((template) =>
      template.candidateGroups?.some((group) => localeUrls.every((url) => group.includes(url))),
    );
    expect(localeTemplate?.selectedUrls).toEqual(expect.arrayContaining(localeUrls));

    state = (await processCrawlBatch(state, 1, fetcher)).state;
    expect(state.templateAudit?.plan.selectedUrlCount).toBe(25);
    expect(state.templateAudit?.plan.templates.flatMap((template) => template.selectedUrls))
      .toEqual(expect.arrayContaining(hreflangTargets));
    for (const url of localeUrls) {
      expect(state.queueSnapshot.items.find((item) => item.url === url)).toMatchObject({
        status: 'skipped',
        skipReason: TEMPLATE_AUDIT_UNSELECTED_REASON,
      });
      expect(state.templateAudit?.plan.templates.flatMap((template) => template.selectedUrls)).not.toContain(url);
    }
    for (const url of hreflangTargets) {
      expect(state.queueSnapshot.items.find((item) => item.url === url)).toMatchObject({ status: 'queued' });
    }
    expect(state.queueSnapshot.items.filter((item) => ['queued', 'processing', 'completed', 'failed'].includes(item.status)))
      .toHaveLength(25);
  });


  it('uses product breadcrumbs to promote category ancestors during Template Deep Audit discovery', async () => {
    const productUrls = [
      'https://example.com/accessories/cases/item-one.html',
      'https://example.com/accessories/cases/item-two.html',
    ];
    const sitemapUrls = [
      'https://example.com/',
      ...productUrls,
      ...Array.from({ length: 30 }, (_, index) => `https://example.com/z-unrelated-${String(index).padStart(2, '0')}/page`),
    ];
    const xml = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${sitemapUrls
      .map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`;
    const htmlCalls: string[] = [];
    const fetcher = async (url: string) => {
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url === 'https://example.com/sitemap.xml') return response(url, 200, xml, 'application/xml');
      htmlCalls.push(url);
      if (url === productUrls[0]) {
        return response(url, 200, `<html><head><script type="application/ld+json">${JSON.stringify({
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, item: { '@id': 'https://example.com/accessories/' } },
            { '@type': 'ListItem', position: 2, item: { '@id': 'https://example.com/accessories/cases/' } },
          ],
        })}</script></head><body><h1>Product</h1></body></html>`);
      }
      return response(url, 200, '<html><body><h1>Page</h1></body></html>');
    };

    let state = await initializeCrawl({
      startUrl: 'https://example.com/',
      mode: 'combined',
      allowExpressFallback: false,
      templateDeepAudit: true,
    }, fetcher);
    expect(state.templateAudit?.plan.selectedUrlCount).toBe(25);
    const selectedProducts = state.templateAudit?.plan.templates
      .flatMap((template) => template.selectedUrls)
      .filter((url) => url.startsWith('https://example.com/accessories/cases/item-'));
    expect(selectedProducts).toHaveLength(1);

    state = (await processCrawlBatch(state, 1, fetcher)).state;
    expect(htmlCalls).toEqual(['https://example.com/']);
    state = (await processCrawlBatch(state, 1, fetcher)).state;
    expect(htmlCalls).toContain(productUrls[0]);

    const selected = state.templateAudit?.plan.templates.flatMap((template) => template.selectedUrls) ?? [];
    const ancestors = [
      'https://example.com/accessories/',
      'https://example.com/accessories/cases/',
    ];
    expect(selected).toEqual(expect.arrayContaining(ancestors));
    for (const ancestor of ancestors) {
      expect(state.queueSnapshot.items.find((item) => item.url === ancestor)).toMatchObject({ status: 'queued' });
    }
    expect(state.templateAudit?.plan.selectedUrlCount).toBeLessThanOrEqual(25);
    expect(state.queueSnapshot.items.filter((item) =>
      ['queued', 'processing', 'completed', 'failed'].includes(item.status),
    )).toHaveLength(25);
  });

  it('aborts an active page fetch without recording a failed page result', async () => {
    const fetcher = async (url: string, options?: { signal?: AbortSignal }) => {
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url.endsWith('/sitemap.xml')) return response(url, 404, '', 'application/xml');
      return new Promise<HttpFetchResult>((_resolve, reject) => {
        const signal = options?.signal;
        const onAbort = () => reject(signal?.reason ?? new Error('aborted'));
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
      });
    };
    const state = await initializeCrawl({
      startUrl: 'https://example.com/',
      mode: 'crawl',
      allowExpressFallback: false,
    }, fetcher as never);
    const controller = new AbortController();
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const pageFetcher = async (url: string, options: { signal?: AbortSignal }) => {
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      markStarted();
      return new Promise<HttpFetchResult>((_resolve, reject) => {
        const signal = options.signal;
        const onAbort = () => reject(signal?.reason ?? new Error('aborted'));
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
      });
    };

    const batch = processCrawlBatch(state, 1, pageFetcher as never, controller.signal);
    await started;
    controller.abort(new Error('Cancelled by worker'));
    await expect(batch).rejects.toThrow('Cancelled by worker');
  });

});
