import { describe, expect, it } from 'vitest';
import type { CrawlBatchResult, CrawlSessionState } from '@seo-inspector/crawler';
import {
  restoreCrawlSessionState,
  toCrawlRunnerResult,
  toCrawlBatchPersistenceOutput,
  toCrawlInitializationPersistenceOutput,
} from './crawl-persistence.js';
import type { CrawlPersistenceOutput } from './crawl-persistence.js';

const validOptions = {
  startUrl: 'https://example.com/',
  mode: 'combined' as const,
  includeSubdomains: false,
  maxPages: 500,
  concurrency: 3,
  timeoutMs: 15_000,
  maxHtmlBytes: 5 * 1024 * 1024,
  maxDepth: 10,
  maxRedirects: 5,
  userAgent: 'SEO-Site-Inspector',
};

describe('crawl persistence envelopes', () => {
  it('keeps robots, sitemap, and seed queue state together for initial enqueue', () => {
    const state = {
      version: 1,
      options: validOptions,
      robots: { status: 'available' },
      sitemap: { entries: [{ loc: 'https://example.com/page' }] },
      pages: [],
      queueSnapshot: {
        items: [{
          url: 'https://example.com/',
          depth: 0,
          status: 'queued',
          sources: ['start_url', 'sitemap'],
        }],
      },
      crawlBlockedReason: null,
    } as unknown as CrawlSessionState;

    expect(toCrawlInitializationPersistenceOutput(state)).toEqual({
      kind: 'initialization',
      state,
    });
  });

  it.each([
    'robots_missing_and_sitemap_missing',
    'sitemap_inventory_incomplete',
    'site_exceeds_express_threshold',
  ] as const)('restores Express scope reason %s', (reason) => {
    const state = {
      version: 1,
      options: { ...validOptions, maxPages: 25, maxDepth: 1 },
      robots: { status: 'not_found' },
      sitemap: null,
      pages: [],
      queueSnapshot: { version: 1, items: [] },
      crawlBlockedReason: null,
      auditScope: {
        kind: 'express',
        reason,
        maxPages: 25,
        maxDepth: 1,
        selectionStrategy: 'homepage_then_first_unique_in_scope_links_in_document_order',
        message: 'Bounded Express test scope',
      },
    } as unknown as CrawlSessionState;

    const restored = restoreCrawlSessionState([toCrawlInitializationPersistenceOutput(state)]);
    expect(restored.auditScope?.reason).toBe(reason);
  });

  it('persists only the current batch delta and retains page link evidence', () => {
    const batch = {
      state: { options: validOptions, robots: { status: 'not_found', parsed: null }, robotsByOrigin: { 'https://shop.example.com': { status: 'forbidden' } } } as unknown as CrawlSessionState,
      processedPages: [{
        requestedUrl: 'https://example.com/',
        parsed: { links: [{ resolvedUrl: 'https://example.com/about' }] },
      }],
      changedQueueItems: [{
        url: 'https://example.com/about',
        depth: 1,
        status: 'queued',
        sources: ['internal_link'],
      }],
      newDiscoverySources: [{
        url: 'https://example.com/about',
        source: 'internal_link',
      }, {
        url: 'https://example.com/about',
        source: 'structured_data_relationship',
      }],
      processed: 1,
      hasMore: true,
    } as unknown as CrawlBatchResult;

    expect(toCrawlBatchPersistenceOutput(batch)).toEqual({
      kind: 'batch',
      processedPages: batch.processedPages,
      changedQueueItems: batch.changedQueueItems,
      newDiscoverySources: batch.newDiscoverySources,
      robots: batch.state.robots,
      robotsByOrigin: batch.state.robotsByOrigin,
      userAgent: batch.state.options.userAgent,
    });
    expect(toCrawlBatchPersistenceOutput(batch)).not.toHaveProperty('state');
  });
  it('persists per-origin cooldowns and retry diagnostics across worker batch recovery', () => {
    const initial = {
      kind: 'initialization',
      state: {
        version: 1,
        options: validOptions,
        robots: { status: 'not_found' },
        sitemap: null,
        pages: [],
        queueSnapshot: {
          version: 1,
          items: [{
            url: 'https://example.com/', depth: 0, status: 'queued', sources: ['start_url'],
            discoveredAt: 1, updatedAt: 1, attempts: 0,
          }],
        },
        crawlBlockedReason: null,
      },
    } as unknown as CrawlPersistenceOutput;
    const retryDiagnostic = {
      status: 429 as const, attempt: 1, retryAfter: '30', cooldownMs: 30_000,
      reason: 'retry_after' as const, exhausted: false,
    };
    const cooldowns = { 'https://example.com': Date.now() + 30_000 };
    const batch = {
      kind: 'batch', processedPages: [],
      changedQueueItems: [{
        url: 'https://example.com/', depth: 0, status: 'queued', sources: ['start_url'],
        discoveredAt: 1, updatedAt: 2, attempts: 1, retryDiagnostics: [retryDiagnostic],
      }],
      newDiscoverySources: [], robots: { status: 'not_found' },
      userAgent: 'SEO-Site-Inspector',
      originCooldowns: cooldowns,
    } as unknown as CrawlPersistenceOutput;

    const restored = restoreCrawlSessionState([initial, batch]);
    expect(restored.originCooldowns).toEqual(cooldowns);
    expect(restored.queueSnapshot.items[0]?.retryDiagnostics).toEqual([retryDiagnostic]);
  });

  it('restores the latest session by replaying initialization and idempotent batch deltas', () => {
    const initial = {
      kind: 'initialization',
      state: {
        version: 1,
        options: validOptions,
        robots: { status: 'available' },
        robotsByOrigin: { 'https://example.com': { status: 'available' }, 'https://shop.example.com': { status: 'forbidden' } },
        sitemap: null,
        pages: [],
        queueSnapshot: {
          version: 1,
          items: [{
            url: 'https://example.com/',
            depth: 0,
            status: 'queued',
            sources: ['start_url'],
            discoveredAt: 1,
            updatedAt: 1,
            attempts: 0,
          }],
        },
        crawlBlockedReason: null,
      },
    } as unknown as CrawlPersistenceOutput;
    const firstBatch = {
      kind: 'batch',
      processedPages: [{
        requestedUrl: 'https://example.com/',
        depth: 0,
        finalUrl: 'https://example.com/',
        status: 200,
        contentType: 'text/html', redirectChain: [], parsed: null, error: null, skipReason: null,
      }],
      changedQueueItems: [
        {
          url: 'https://example.com/',
          depth: 0,
          status: 'completed',
          sources: ['start_url'],
          discoveredAt: 1,
          updatedAt: 2,
          attempts: 1,
        },
        {
          url: 'https://example.com/about',
          depth: 1,
          status: 'queued',
          sources: ['internal_link', 'structured_data_relationship'],
          discoveredAt: 2,
          updatedAt: 2,
          attempts: 0,
        },
      ],
      newDiscoverySources: [
        { url: 'https://example.com/about', source: 'internal_link' },
        { url: 'https://example.com/about', source: 'structured_data_relationship' },
      ],
      overflowInternalLinkCount: 3,
      overflowInternalLinkSamples: [{ url: 'https://example.com/overflow', depth: 1, reason: 'Maximum page count reached' }],
      robots: { status: 'not_found' }, robotsByOrigin: { 'https://blog.example.com': { status: 'unavailable' } }, userAgent: 'SEO-Site-Inspector',
    } as unknown as CrawlPersistenceOutput;
    const secondBatch = {
      kind: 'batch',
      processedPages: [{
        requestedUrl: 'https://example.com/about',
        depth: 1,
        finalUrl: 'https://example.com/about',
        status: 200,
        contentType: 'text/html', redirectChain: [], parsed: null, error: null, skipReason: null,
      }],
      changedQueueItems: [{
        url: 'https://example.com/about',
        depth: 1,
        status: 'completed',
        sources: ['internal_link', 'structured_data_relationship'],
        discoveredAt: 2,
        updatedAt: 3,
        attempts: 1,
      }],
      newDiscoverySources: [], robots: { status: 'not_found' }, userAgent: 'SEO-Site-Inspector',
    } as unknown as CrawlPersistenceOutput;

    const restored = restoreCrawlSessionState([initial, firstBatch, secondBatch, secondBatch]);
    expect(restored.robotsByOrigin).toMatchObject({
      'https://example.com': { status: 'available' },
      'https://shop.example.com': { status: 'forbidden' },
      'https://blog.example.com': { status: 'unavailable' },
    });
    expect(restored.pages.map((page) => page.requestedUrl)).toEqual([
      'https://example.com/',
      'https://example.com/about',
    ]);
    expect(restored.queueSnapshot).toMatchObject({
      overflowInternalLinkCount: 3,
      overflowInternalLinkSamples: [{ url: 'https://example.com/overflow', reason: 'Maximum page count reached' }],
    });
    expect(restored.queueSnapshot.items).toMatchObject([
      { url: 'https://example.com/', status: 'completed', sources: ['start_url'] },
      { url: 'https://example.com/about', status: 'completed', sources: ['internal_link', 'structured_data_relationship'] },
    ]);
  });

  it('restores hreflang-only representatives across persisted discovery batches', () => {
    const urls = [
      'https://example.com/',
      'https://example.com/uk/',
      'https://example.com/ru/',
    ];
    const plan = {
      version: 1 as const,
      inventoryUrlCount: 1,
      selectedUrlCount: 3,
      templates: [{
        key: '/',
        label: 'Головна сторінка',
        urlCount: 1,
        candidateUrls: [urls[0]!],
        candidateGroups: [[urls[0]!]],
        selectedUrls: urls,
        hreflangGroups: [urls],
        selectionReason: 'Повна мовна група',
      }],
    };
    const initialState = {
      version: 1 as const,
      options: validOptions,
      robots: { status: 'not_found', parsed: null },
      sitemap: null,
      pages: [],
      queueSnapshot: {
        version: 1 as const,
        items: urls.map((url, index) => ({
          url,
          depth: index === 0 ? 0 : 1,
          status: 'queued' as const,
          sources: index === 0 ? ['start_url', 'sitemap'] : ['internal_link'],
          discoveredAt: index + 1,
          updatedAt: index + 1,
          attempts: 0,
        })),
      },
      crawlBlockedReason: null,
      templateAudit: {
        phase: 'discovery' as const,
        plan,
        discoveryMaxPages: 25 as const,
        fullAuditMaxPages: 500,
      },
    } as unknown as CrawlSessionState;
    const page = {
      requestedUrl: urls[0]!,
      finalUrl: urls[0]!,
      depth: 0,
      status: 200,
      contentType: 'text/html',
      xRobotsTag: null,
      redirectChain: [],
      parsed: null,
      error: null,
      skipReason: null,
    };
    const batch = {
      kind: 'batch' as const,
      processedPages: [page],
      changedQueueItems: [{
        url: urls[0]!,
        depth: 0,
        status: 'completed' as const,
        sources: ['start_url', 'sitemap'],
        discoveredAt: 1,
        updatedAt: 2,
        attempts: 1,
      }],
      newDiscoverySources: [],
      robots: initialState.robots,
      userAgent: validOptions.userAgent,
      templateAudit: initialState.templateAudit,
    } as unknown as CrawlPersistenceOutput;

    const restored = restoreCrawlSessionState([
      toCrawlInitializationPersistenceOutput(initialState),
      batch,
    ]);

    expect(restored.templateAudit?.plan.selectedUrlCount).toBe(3);
    expect(restored.templateAudit?.plan.templates[0]?.selectedUrls).toEqual(urls);
    expect(restored.templateAudit?.plan.templates[0]?.hreflangGroups).toEqual([urls]);
    expect(restored.queueSnapshot.items.map((item) => item.status)).toEqual(['completed', 'queued', 'queued']);
  });

  it('persists and restores the completed standalone Template Deep Audit phase', () => {
    const url = 'https://example.com/';
    const plan = {
      version: 1 as const,
      inventoryUrlCount: 1,
      selectedUrlCount: 1,
      templates: [{
        key: '/',
        label: 'Головна сторінка',
        urlCount: 1,
        selectedUrls: [url],
        candidateUrls: [url],
        selectionReason: 'Перевірено всі URL цієї групи',
      }],
    };
    const initialState = {
      version: 1 as const,
      options: validOptions,
      robots: { status: 'not_found', parsed: null },
      sitemap: null,
      pages: [],
      queueSnapshot: {
        version: 1 as const,
        items: [{
          url,
          depth: 0,
          status: 'queued' as const,
          sources: ['start_url', 'sitemap'],
          discoveredAt: 1,
          updatedAt: 1,
          attempts: 0,
        }],
      },
      crawlBlockedReason: null,
      templateAudit: {
        phase: 'discovery' as const,
        plan,
        discoveryMaxPages: 25 as const,
        fullAuditMaxPages: 500,
      },
    } as unknown as CrawlSessionState;
    const nextTemplateAudit = {
      ...initialState.templateAudit!,
      phase: 'completed' as const,
    };
    const batch = {
      kind: 'batch' as const,
      processedPages: [],
      changedQueueItems: [],
      newDiscoverySources: [],
      robots: initialState.robots,
      userAgent: validOptions.userAgent,
      templateAudit: nextTemplateAudit,
    } as unknown as CrawlPersistenceOutput;

    const restored = restoreCrawlSessionState([
      toCrawlInitializationPersistenceOutput(initialState),
      batch,
    ]);
    expect(restored.templateAudit).toEqual(nextTemplateAudit);
    expect(toCrawlBatchPersistenceOutput({
      state: { ...initialState, templateAudit: nextTemplateAudit },
      processedPages: [],
      changedQueueItems: [],
      newDiscoverySources: [],
      processed: 0,
      hasMore: false,
    } as unknown as CrawlBatchResult).templateAudit).toEqual(nextTemplateAudit);
  });

  it('rejects persisted crawl options above the product page cap', () => {
    const oversizedOptions = { ...validOptions, maxPages: 501 };
    expect(() => restoreCrawlSessionState([{
      kind: 'initialization',
      state: {
        version: 1,
        options: oversizedOptions,
        robots: { status: 'not_found' },
        sitemap: null,
        pages: [],
        queueSnapshot: { version: 1, items: [] },
        crawlBlockedReason: null,
      },
    } as unknown as CrawlPersistenceOutput])).toThrow('Invalid or unsupported crawl initialization state');
  });

  it('rejects malformed initialization and batch envelopes before replay', () => {
    expect(() => restoreCrawlSessionState([
      { kind: 'initialization', state: { version: 1 } } as unknown as CrawlPersistenceOutput,
    ])).toThrow('Invalid or unsupported crawl initialization state');

    expect(() => restoreCrawlSessionState([
      { kind: 'initialization', state: {
        version: 1, options: validOptions, robots: {}, sitemap: null,
        pages: [{ requestedUrl: 'https://example.com/' }],
        queueSnapshot: { version: 1, items: [] }, crawlBlockedReason: null,
      } } as unknown as CrawlPersistenceOutput,
    ])).toThrow('Invalid or unsupported crawl initialization state');

    expect(() => restoreCrawlSessionState([
      { kind: 'initialization', state: {
        version: 1, options: validOptions, robots: {}, sitemap: null,
        pages: [],
        queueSnapshot: { version: 1, items: [{
          url: 'https://example.com/', depth: 0, status: 'queued', sources: [],
          discoveredAt: 1, updatedAt: 1, attempts: 0,
        }] },
        crawlBlockedReason: null,
      } } as unknown as CrawlPersistenceOutput,
    ])).toThrow('Invalid crawl initialization queue snapshot');

    const initial = {
      kind: 'initialization',
      state: {
        version: 1,
        options: validOptions,
        robots: {},
        sitemap: null,
        pages: [],
        queueSnapshot: { version: 1, items: [] },
        crawlBlockedReason: null,
      },
    } as unknown as CrawlPersistenceOutput;
    expect(() => restoreCrawlSessionState([
      initial,
      { kind: 'batch', processedPages: [], changedQueueItems: [] } as unknown as CrawlPersistenceOutput,
    ])).toThrow('Invalid crawl batch persistence envelope');
    expect(() => restoreCrawlSessionState([
      initial,
      initial,
    ])).toThrow('initialization may appear only once');
  });

  it('rejects batch page results that are orphaned, duplicated, or inconsistent with the queue', () => {
    const initial = {
      kind: 'initialization',
      state: {
        version: 1,
        options: validOptions,
        robots: { status: 'not_found' },
        sitemap: null,
        pages: [],
        queueSnapshot: { version: 1, items: [{
          url: 'https://example.com/',
          depth: 0,
          status: 'queued',
          sources: ['start_url'],
          discoveredAt: 1,
          updatedAt: 1,
          attempts: 0,
        }] },
        crawlBlockedReason: null,
      },
    } as unknown as CrawlPersistenceOutput;
    const page = {
      requestedUrl: 'https://example.com/',
      finalUrl: 'https://example.com/',
      depth: 0,
      status: 200,
      contentType: 'text/html',
      redirectChain: [],
      parsed: null,
      error: null,
      skipReason: null,
    };
    const completedItem = {
      url: 'https://example.com/',
      depth: 0,
      status: 'completed',
      sources: ['start_url'],
      discoveredAt: 1,
      updatedAt: 2,
      attempts: 1,
    };
    const batch = (processedPages: unknown[], changedQueueItems: unknown[]) => ({
      kind: 'batch',
      processedPages,
      changedQueueItems,
      newDiscoverySources: [],
      robots: { status: 'not_found' },
      userAgent: validOptions.userAgent,
    }) as unknown as CrawlPersistenceOutput;

    expect(() => restoreCrawlSessionState([
      initial,
      batch([page], [{ ...completedItem, url: 'https://example.com/other' }]),
    ])).toThrow('does not match a completed or failed queue item');
    expect(() => restoreCrawlSessionState([
      initial,
      batch([{ ...page, depth: 1 }], [completedItem]),
    ])).toThrow('does not match a completed or failed queue item');
    expect(() => restoreCrawlSessionState([
      initial,
      batch([page, page], [completedItem]),
    ])).toThrow('duplicate page results');
  });

  it('rejects terminal queue items without page results and invalid merged queue deltas', () => {
    const initial = {
      kind: 'initialization',
      state: {
        version: 1,
        options: validOptions,
        robots: { status: 'not_found' },
        sitemap: null,
        pages: [],
        queueSnapshot: { version: 1, items: [{
          url: 'https://example.com/',
          depth: 0,
          status: 'queued',
          sources: ['start_url'],
          discoveredAt: 1,
          updatedAt: 1,
          attempts: 0,
        }] },
        crawlBlockedReason: null,
      },
    } as unknown as CrawlPersistenceOutput;
    const page = {
      requestedUrl: 'https://example.com/',
      finalUrl: 'https://example.com/',
      depth: 0,
      status: 200,
      contentType: 'text/html',
      redirectChain: [],
      parsed: null,
      error: null,
      skipReason: null,
    };
    const terminalItem = {
      url: 'https://example.com/',
      depth: 0,
      status: 'completed',
      sources: ['start_url'],
      discoveredAt: 1,
      updatedAt: 2,
      attempts: 1,
    };
    const batch = (processedPages: unknown[], changedQueueItems: unknown[]) => ({
      kind: 'batch',
      processedPages,
      changedQueueItems,
      newDiscoverySources: [],
      robots: { status: 'not_found' },
      userAgent: validOptions.userAgent,
    }) as unknown as CrawlPersistenceOutput;

    expect(() => restoreCrawlSessionState([
      initial,
      batch([], [terminalItem]),
    ])).toThrow('missing its persisted page result');
    expect(() => restoreCrawlSessionState([
      initial,
      batch([page], [terminalItem, terminalItem]),
    ])).toThrow('duplicate queue item updates');
    expect(() => restoreCrawlSessionState([
      initial,
      batch([page], [
        terminalItem,
        {
          url: 'https://example.com/another',
          depth: 11,
          status: 'queued',
          sources: ['internal_link'],
          discoveredAt: 2,
          updatedAt: 2,
          attempts: 0,
        },
      ]),
    ])).toThrow('invalid or over-limit queue snapshot');
  });

  it('rejects a persistence history without an initialization envelope at its start', () => {
    expect(() => restoreCrawlSessionState([])).toThrow('must begin with initialization');
    expect(() => restoreCrawlSessionState([
      { kind: 'batch' } as unknown as CrawlPersistenceOutput,
    ])).toThrow('must begin with initialization');
  });


  it('converts a fully processed restored session into a CrawlRunnerResult', () => {
    const state = {
      version: 1,
      options: validOptions,
      robots: { status: 'not_found' },
      sitemap: null,
      pages: [{
        requestedUrl: 'https://example.com/',
        finalUrl: 'https://example.com/',
        depth: 0,
        status: 200,
        contentType: 'text/html',
        redirectChain: [],
        parsed: null,
        error: null,
        skipReason: null,
      }],
      queueSnapshot: {
        version: 1,
        items: [{
          url: 'https://example.com/',
          depth: 0,
          status: 'completed',
          sources: ['start_url'],
          discoveredAt: 1,
          updatedAt: 2,
          attempts: 1,
        }],
      },
      crawlBlockedReason: null,
    } as unknown as CrawlSessionState;

    const result = toCrawlRunnerResult(state);
    expect(result).toMatchObject({
      startUrl: 'https://example.com/',
      mode: 'combined',
      pages: state.pages,
      counts: { completed: 1, queued: 0, processing: 0, failed: 0, skipped: 0, discovered: 0 },
      queue: [{ url: 'https://example.com/', status: 'completed' }],
    });
    expect(result.queueSnapshot).toEqual(state.queueSnapshot);
  });

  it('refuses to create a completed crawl result while work remains', () => {
    const state = {
      version: 1,
      options: validOptions,
      robots: { status: 'not_found' },
      sitemap: null,
      pages: [],
      queueSnapshot: {
        version: 1,
        items: [{
          url: 'https://example.com/',
          depth: 0,
          status: 'queued',
          sources: ['start_url'],
          discoveredAt: 1,
          updatedAt: 1,
          attempts: 0,
        }],
      },
      crawlBlockedReason: null,
    } as unknown as CrawlSessionState;

    expect(() => toCrawlRunnerResult(state)).toThrow(
      'Cannot finalize a crawl session while URLs remain unprocessed',
    );
  });


  it('preserves transport failure details when restoring a failed page', () => {
    const initial = {
      kind: 'initialization',
      state: {
        version: 1,
        options: validOptions,
        robots: { status: 'not_found' },
        sitemap: null,
        pages: [],
        queueSnapshot: {
          version: 1,
          items: [{
            url: 'https://example.com/',
            depth: 0,
            status: 'queued',
            sources: ['start_url'],
            discoveredAt: 1,
            updatedAt: 1,
            attempts: 0,
          }],
        },
        crawlBlockedReason: null,
      },
    } as unknown as CrawlPersistenceOutput;

    const failedPage = {
      requestedUrl: 'https://example.com/',
      finalUrl: null,
      depth: 0,
      status: null,
      contentType: null,
      redirectChain: [],
      parsed: null,
      error: 'socket reset',
      skipReason: null,
    };
    const failedQueueItem = {
      url: 'https://example.com/',
      depth: 0,
      status: 'failed',
      sources: ['start_url'],
      discoveredAt: 1,
      updatedAt: 2,
      attempts: 1,
      failureReason: 'socket reset',
    };
    const batch = {
      kind: 'batch',
      processedPages: [failedPage],
      changedQueueItems: [failedQueueItem],
      newDiscoverySources: [],
      robots: { status: 'not_found' },
      userAgent: validOptions.userAgent,
    } as unknown as CrawlPersistenceOutput;

    const restored = restoreCrawlSessionState([initial, batch]);

    expect(restored.pages).toEqual([failedPage]);
    expect(restored.queueSnapshot.items).toContainEqual(failedQueueItem);
    expect(toCrawlRunnerResult(restored).pages[0]).toMatchObject({
      requestedUrl: 'https://example.com/',
      status: null,
      error: 'socket reset',
    });
    expect(toCrawlRunnerResult(restored).counts.failed).toBe(1);
  });

});
