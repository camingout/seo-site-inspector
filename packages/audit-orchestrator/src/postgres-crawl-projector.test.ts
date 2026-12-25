import { describe, expect, it, vi } from 'vitest';
import type { TransactionSql } from 'postgres';
import type { CrawlPersistenceOutput } from './crawl-persistence.js';
import { classifyLinkType, projectCrawlOutput } from './postgres-crawl-projector.js';

describe('classifyLinkType', () => {
  it('preserves known internal and external classifications', () => {
    expect(classifyLinkType(true)).toBe('internal');
    expect(classifyLinkType(false)).toBe('external');
  });

  it('does not treat unresolved targets as external', () => {
    expect(classifyLinkType(null)).toBe('unknown');
  });
});

describe('projectCrawlOutput', () => {
  async function projectPageResult(page: {
    requestedUrl: string;
    status: number | null;
    error: string | null;
    finalUrl?: string | null;
    contentType?: string | null;
    redirectChain?: Array<{ from: string; to: string; status: number }>;
    parsed?: unknown;
  }) {
    const statements: Array<{ query: string; parameters: unknown[] }> = [];
    const unsafe = vi.fn(async (query: string, parameters: unknown[] = []) => {
      statements.push({ query, parameters });
      return query.includes('RETURNING id')
        ? [{ id: '00000000-0000-0000-0000-000000000001' }]
        : [];
    });
    const tx = { unsafe } as unknown as TransactionSql;
    const output = {
      kind: 'batch',
      processedPages: [{
        ...page,
        finalUrl: page.finalUrl ?? null,
        depth: 0,
        contentType: page.contentType ?? null,
        redirectChain: page.redirectChain ?? [],
        parsed: page.parsed ?? null,
        skipReason: null,
      }],
      changedQueueItems: [],
      newDiscoverySources: [],
      robots: { status: 'not_found', parsed: null, content: null, error: null },
      userAgent: 'SEO-Site-Inspector/1.0',
    } as unknown as CrawlPersistenceOutput;

    await projectCrawlOutput(
      tx,
      '00000000-0000-0000-0000-000000000002',
      output,
      '2026-12-20T20:00:00.000Z',
    );
    return statements;
  }

  it('links previously inventoried sitemap entries when crawl-only discovery later queues their URL', async () => {
    const statements: Array<{ query: string; parameters: unknown[] }> = [];
    const unsafe = vi.fn(async (query: string, parameters: unknown[] = []) => {
      statements.push({ query, parameters });
      return query.includes('INSERT INTO urls') ? [{ id: '00000000-0000-0000-0000-000000000001' }] : [];
    });
    const tx = { unsafe } as unknown as TransactionSql;
    const output = {
      kind: 'batch',
      processedPages: [],
      changedQueueItems: [{
        url: 'https://example.com/listed-page',
        depth: 1,
        status: 'queued',
        sources: ['internal_link'],
      }],
      newDiscoverySources: [],
      robots: { status: 'not_found', parsed: null, content: null, error: null },
      userAgent: 'SEO-Site-Inspector/1.0',
    } as unknown as CrawlPersistenceOutput;

    await projectCrawlOutput(
      tx,
      '00000000-0000-0000-0000-000000000002',
      output,
      '2026-12-20T20:00:00.000Z',
    );

    expect(statements).toContainEqual(expect.objectContaining({
      query: expect.stringContaining('UPDATE sitemap_entries SET url_id'),
      parameters: [
        '00000000-0000-0000-0000-000000000001',
        '00000000-0000-0000-0000-000000000002',
        'https://example.com/listed-page',
      ],
    }));
  });

  it('persists transport failures as failed URLs without an HTTP status', async () => {
    const statements = await projectPageResult({
      requestedUrl: 'https://example.com/page',
      status: null,
      error: 'socket reset',
    });
    const upsert = statements.find(({ query }) => query.includes('INSERT INTO urls'));
    const httpUpdate = statements.find(({ query }) => query.includes('UPDATE urls SET http_status'));

    expect(upsert?.parameters).toContain('failed');
    expect(upsert?.parameters).toContain('socket reset');
    expect(httpUpdate?.parameters[0]).toBeNull();
  });

  it('persists the complete redirect chain with the page snapshot response metadata', async () => {
    const redirectChain = [
      { from: 'http://example.com/page', to: 'https://example.com/page', status: 301 },
      { from: 'https://example.com/page', to: 'https://www.example.com/page', status: 302 },
    ];
    const statements = await projectPageResult({
      requestedUrl: 'http://example.com/page',
      finalUrl: 'https://www.example.com/page',
      status: 200,
      contentType: 'text/html; charset=utf-8',
      error: null,
      redirectChain,
      parsed: {
        title: 'Page', metaDescription: null, canonical: null, metaRobots: null, htmlLang: 'en',
        headings: [], hreflang: [], openGraph: {}, twitterMetadata: {}, jsonLd: [],
        semanticStructure: {}, images: [], links: [],
      },
    });
    const snapshot = statements.find(({ query }) => query.includes('INSERT INTO page_snapshots'));
    expect(snapshot).toBeDefined();
    expect(JSON.parse(String(snapshot?.parameters[14]))).toEqual({
      xRobotsTag: null,
      redirectChain,
    });
  });

  it('persists an HTTP 404 as a completed fetch with its response status', async () => {
    const statements = await projectPageResult({
      requestedUrl: 'https://example.com/missing',
      status: 404,
      error: null,
    });
    const upsert = statements.find(({ query }) => query.includes('INSERT INTO urls'));
    const httpUpdate = statements.find(({ query }) => query.includes('UPDATE urls SET http_status'));

    expect(upsert?.parameters).toContain('completed');
    expect(upsert?.parameters[5]).toBeNull();
    expect(httpUpdate?.parameters[0]).toBe(404);
  });

  it('projects initialization and batch page state into the owning crawl session', async () => {
    const statements: Array<{ query: string; parameters: unknown[] }> = [];
    const unsafe = vi.fn(async (query: string, parameters: unknown[] = []) => {
      statements.push({ query, parameters });
      return query.includes('INSERT INTO urls') ? [{ id: '00000000-0000-0000-0000-000000000001', normalized_url: 'https://example.com/' }] : [];
    });
    const tx = { unsafe } as unknown as TransactionSql;
    const auditId = '00000000-0000-0000-0000-000000000002';
    const sessionId = '00000000-0000-0000-0000-000000000003';
    const robots = { status: 'not_found', parsed: null, content: null, error: null };
    const initial = {
      kind: 'initialization',
      state: {
        options: { userAgent: 'SEO-Site-Inspector/1.0' },
        robots, robotsByOrigin: {},
        queueSnapshot: { items: [{
          url: 'https://example.com/', depth: 0, status: 'queued',
          sources: ['start_url', 'sitemap', 'structured_data_relationship'],
        }] },
        sitemap: null,
      },
    } as unknown as CrawlPersistenceOutput;

    await projectCrawlOutput(tx, auditId, initial, '2026-12-21T10:00:00.000Z', sessionId);

    const initialPage = statements.find(({ query }) =>
      query.includes('INSERT INTO crawl_session_pages'));
    expect(initialPage).toBeDefined();
    expect(initialPage?.parameters[1]).toBe(sessionId);
    const initialSessionPages = JSON.parse(String(initialPage?.parameters[2]));
    expect(initialSessionPages).toHaveLength(1);
    expect(initialSessionPages[0]).toMatchObject({
      normalized_url: 'https://example.com/',
      queue_status: 'queued',
      discovery_sources: ['start_url', 'sitemap', 'structured_data_relationship'],
    });
    const initialDiscoveries = JSON.parse(String(
      statements.find(({ query }) => query.includes('INSERT INTO url_discoveries'))?.parameters[1],
    ));
    expect(initialDiscoveries.map((row: { source: string }) => row.source))
      .toContain('structured_data_relationship');

    statements.length = 0;
    const batch = {
      kind: 'batch',
      processedPages: [{
        requestedUrl: 'https://example.com/', finalUrl: 'https://example.com/',
        depth: 0, status: 200, contentType: 'text/html', redirectChain: [],
        parsed: null, error: null, skipReason: null,
        observationCacheKey: '[\"page-observation-v1\",\"audit\",\"https://example.com/\"]',
      }],
      changedQueueItems: [{
        url: 'https://example.com/', depth: 0, status: 'completed',
        sources: ['start_url', 'sitemap'],
      }],
      newDiscoverySources: [],
      robots, userAgent: 'SEO-Site-Inspector/1.0',
    } as unknown as CrawlPersistenceOutput;

    await projectCrawlOutput(tx, auditId, batch, '2026-12-21T10:01:00.000Z', sessionId);

    const sessionPageWrites = statements.filter(({ query }) =>
      query.includes('INSERT INTO crawl_session_pages'));
    expect(sessionPageWrites).toHaveLength(2);
    expect(sessionPageWrites[0]?.parameters).toContain('completed');
    expect(sessionPageWrites[1]?.parameters).toContain('completed');
    expect(sessionPageWrites.every(({ parameters }) => parameters.includes(sessionId))).toBe(true);
    expect(statements).toContainEqual(expect.objectContaining({
      query: expect.stringContaining('SET observation_cache_key=$1'),
      parameters: ['[\"page-observation-v1\",\"audit\",\"https://example.com/\"]', auditId, sessionId, 'https://example.com/'],
    }));
  });

  it('does not write session inventory when no session ID is supplied', async () => {
    const statements: string[] = [];
    const unsafe = vi.fn(async (query: string) => {
      statements.push(query);
      return [];
    });
    const tx = { unsafe } as unknown as TransactionSql;
    const output = {
      kind: 'batch', processedPages: [], changedQueueItems: [],
      newDiscoverySources: [], robots: { status: 'not_found' }, userAgent: 'SEO-Site-Inspector',
    } as unknown as CrawlPersistenceOutput;
    await projectCrawlOutput(tx, '00000000-0000-0000-0000-000000000002', output, '2026-12-21T10:00:00.000Z');
    expect(statements.some(query => query.includes('crawl_session_pages'))).toBe(false);
  });


  it('projects a large initialization inventory with a bounded number of SQL statements', async () => {
    const statements: Array<{ query: string; parameters: unknown[] }> = [];
    const auditId = '00000000-0000-0000-0000-000000000002';
    const sessionId = '00000000-0000-0000-0000-000000000003';
    const items = Array.from({ length: 394 }, (_, index) => ({
      url: `https://example.com/page-${index}`,
      depth: index === 0 ? 0 : 1,
      status: 'queued' as const,
      sources: index === 0 ? ['start_url', 'sitemap'] : ['sitemap'],
    }));
    const unsafe = vi.fn(async (query: string, parameters: unknown[] = []) => {
      statements.push({ query, parameters });
      if (query.includes('INSERT INTO urls')) {
        return JSON.parse(String(parameters[1])).map((item: { url: string }) => ({
          id: `00000000-0000-0000-0000-${String(Number(item.url.slice(item.url.lastIndexOf('-') + 1))).padStart(12, '0')}`,
          normalized_url: item.url,
        }));
      }
      return [];
    });
    const tx = { unsafe } as unknown as TransactionSql;
    const sitemapEntries = items.map(item => ({
      loc: item.url,
      sourceSitemap: 'https://example.com/sitemap.xml',
    }));
    const output = {
      kind: 'initialization',
      state: {
        options: { userAgent: 'SEO-Site-Inspector/1.0' },
        robots: { status: 'not_found', parsed: null, content: null, error: null },
        robotsByOrigin: {},
        queueSnapshot: { items },
        sitemap: {
          entries: sitemapEntries,
          failures: [],
          warnings: [],
        },
      },
    } as unknown as CrawlPersistenceOutput;

    await projectCrawlOutput(tx, auditId, output, '2026-12-25T10:00:00.000Z', sessionId);

    expect(statements.filter(({ query }) => query.includes('INSERT INTO urls'))).toHaveLength(1);
    expect(statements.filter(({ query }) => query.includes('UPDATE urls AS target'))).toHaveLength(1);
    expect(statements.filter(({ query }) => query.includes('INSERT INTO crawl_session_pages'))).toHaveLength(1);
    expect(statements.filter(({ query }) => query.includes('INSERT INTO url_discoveries'))).toHaveLength(1);
    expect(statements.filter(({ query }) => query.includes('INSERT INTO sitemap_entries'))).toHaveLength(1);
    expect(JSON.parse(String(statements.find(({ query }) => query.includes('INSERT INTO urls'))?.parameters[1]))).toHaveLength(394);
    expect(JSON.parse(String(statements.find(({ query }) => query.includes('INSERT INTO sitemap_entries'))?.parameters[1]))).toHaveLength(394);
  });

  it('deduplicates repeated raw sitemap locations before the ON CONFLICT upsert', async () => {
    const statements: Array<{ query: string; parameters: unknown[] }> = [];
    const auditId = '00000000-0000-0000-0000-000000000002';
    const unsafe = vi.fn(async (query: string, parameters: unknown[] = []) => {
      statements.push({ query, parameters });
      if (query.includes('INSERT INTO urls')) {
        return [{ id: '00000000-0000-0000-0000-000000000001', normalized_url: 'https://example.com/' }];
      }
      return [];
    });
    const tx = { unsafe } as unknown as TransactionSql;
    const output = {
      kind: 'initialization',
      state: {
        options: { userAgent: 'SEO-Site-Inspector/1.0' },
        robots: { status: 'not_found', parsed: null, content: null, error: null },
        robotsByOrigin: {},
        queueSnapshot: { items: [{
          url: 'https://example.com/', depth: 0, status: 'queued', sources: ['start_url', 'sitemap'],
        }] },
        sitemap: {
          entries: [
            { loc: 'https://example.com/', sourceSitemap: 'https://example.com/sitemap.xml' },
            { loc: 'https://example.com/', sourceSitemap: 'https://example.com/sitemap.xml' },
          ],
          failures: [], warnings: [],
        },
      },
    } as unknown as CrawlPersistenceOutput;

    await projectCrawlOutput(tx, auditId, output, '2026-12-25T10:00:00.000Z');

    const sitemapInsert = statements.find(({ query }) => query.includes('INSERT INTO sitemap_entries'));
    expect(sitemapInsert).toBeDefined();
    expect(JSON.parse(String(sitemapInsert?.parameters[1]))).toEqual([{
      sitemap_url: 'https://example.com/sitemap.xml',
      raw_url: 'https://example.com/',
      normalized_url: 'https://example.com/',
      url_id: '00000000-0000-0000-0000-000000000001',
    }]);
  });

});
