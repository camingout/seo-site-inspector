import { describe, expect, it, vi } from 'vitest';
import type { CrawlBatchResult, CrawlSessionState } from '@seo-inspector/crawler';
import { InMemoryAuditJobRepository } from './in-memory-audit-job-repository.js';
import { createCrawlBatchHandler, enqueueCrawlSession } from './crawl-job-handler.js';
import type { AuditJob, AuditJobRepository } from './job-types.js';
import type { CrawlPersistenceOutput } from './crawl-persistence.js';

const state = {
  version: 1,
  options: {
    startUrl: 'https://example.com/', mode: 'combined', includeSubdomains: false,
    maxPages: 10, concurrency: 2, timeoutMs: 15_000, maxHtmlBytes: 1024,
    maxDepth: 2, maxRedirects: 5, userAgent: 'SEO-Site-Inspector',
  },
  robots: { status: 'not_found', url: 'https://example.com/robots.txt', statusCode: 404, body: '', parsed: null, sitemapUrls: [], warnings: [] },
  sitemap: null,
  pages: [],
  queueSnapshot: { version: 1, items: [] },
  crawlBlockedReason: null,
} as unknown as CrawlSessionState;

describe('crawl job handler', () => {
  it('initializes once and persists the initialization envelope with batch 1', async () => {
    const repository = new InMemoryAuditJobRepository<CrawlSessionState, CrawlPersistenceOutput>();
    const initialize = vi.fn(async () => state);
    const result = await enqueueCrawlSession(repository, {
      auditId: 'audit-crawl',
      jobId: 'crawl-job-1',
      crawlOptions: { startUrl: 'https://example.com/' },
      initialize,
      createdAt: '2026-12-19T00:00:00.000Z',
    });

    expect(initialize).toHaveBeenCalledOnce();
    expect(result.job).toMatchObject({
      id: 'crawl-job-1', auditId: 'audit-crawl', batchNumber: 1,
      status: 'queued', payload: state,
    });
    expect(await repository.getOutputs('crawl-job-1')).toEqual([
      { kind: 'initialization', state },
    ]);
  });

  it('does not enqueue batch 1 when cancellation races with initialization completion', async () => {
    const repository = new InMemoryAuditJobRepository<CrawlSessionState, CrawlPersistenceOutput>();
    const enqueue = vi.spyOn(repository, 'enqueue');
    const controller = new AbortController();
    const reason = new Error('Cancelled before crawl job enqueue');
    const initialize = vi.fn(async () => {
      controller.abort(reason);
      return state;
    });

    await expect(enqueueCrawlSession(repository, {
      auditId: 'audit-cancelled',
      crawlOptions: { startUrl: 'https://example.com/', signal: controller.signal },
      initialize,
    })).rejects.toBe(reason);

    expect(initialize).toHaveBeenCalledOnce();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('returns the persisted initialization state when enqueue is idempotently reused', async () => {
    const persistedState = { ...state, crawlBlockedReason: 'persisted-state' } as CrawlSessionState;
    const existingJob: AuditJob<CrawlSessionState> = {
      id: 'existing-crawl-job', auditId: 'audit-idempotent', batchNumber: 1,
      status: 'queued', payload: persistedState, attempts: 0, maxAttempts: 3,
      availableAt: '2026-12-19T00:00:00.000Z', leaseToken: null, leaseOwner: null,
      leaseExpiresAt: null, lastError: null, createdAt: '2026-12-19T00:00:00.000Z',
      updatedAt: '2026-12-19T00:00:00.000Z', completedAt: null,
    };
    const repository = {
      enqueue: vi.fn(async () => existingJob),
    } as unknown as AuditJobRepository<CrawlSessionState, CrawlPersistenceOutput>;
    const initialize = vi.fn(async () => state);

    const result = await enqueueCrawlSession(repository, {
      auditId: 'audit-idempotent',
      crawlOptions: { startUrl: 'https://example.com/' },
      initialize,
    });

    expect(initialize).toHaveBeenCalledOnce();
    expect(result.job).toBe(existingJob);
    expect(result.state).toBe(persistedState);
    expect(result.state.crawlBlockedReason).toBe('persisted-state');
  });

  it('maps a non-final crawler batch to a continuation payload and delta output', async () => {
    const repository = new InMemoryAuditJobRepository<CrawlSessionState, CrawlPersistenceOutput>();
    await repository.enqueue({ id: 'crawl-job-2', auditId: 'audit-crawl-2', payload: state, createdAt: '2026-12-19T00:00:00.000Z' });
    const nextState = { ...state, pages: [{ requestedUrl: 'https://example.com/', finalUrl: 'https://example.com/', depth: 0, status: 200, contentType: 'text/html', redirectChain: [], parsed: null, error: null, skipReason: null }] } as CrawlSessionState;
    const processedPage = nextState.pages[0]!;
    const batch: CrawlBatchResult = {
      state: nextState,
      processedPages: [processedPage],
      changedQueueItems: [],
      newDiscoverySources: [],
      processed: 1,
      hasMore: true,
    };
    const processBatch = vi.fn(async () => batch);
    const renewLease = vi.fn(async () => undefined);
    const handler = createCrawlBatchHandler({ batchSize: 7, processBatch });
    const claimed = await repository.claimNext({
      workerId: 'worker-crawl', now: '2026-12-19T00:00:00.000Z', leaseMs: 10_000,
    });
    expect(claimed).not.toBeNull();

    const result = await handler({ job: claimed!, workerId: 'worker-crawl', renewLease, signal: new AbortController().signal });

    expect(renewLease).toHaveBeenCalledOnce();
    expect(processBatch).toHaveBeenCalledWith(state, 7, undefined, expect.any(AbortSignal));
    expect(result).toEqual({
      done: false,
      output: {
        kind: 'batch',
        processedPages: [processedPage],
        changedQueueItems: [],
        newDiscoverySources: [],
        robots: state.robots,
        userAgent: state.options.userAgent,
      },
      nextPayload: nextState,
    });
  });

  it('does not include a continuation payload for the final batch', async () => {
    const handler = createCrawlBatchHandler({
      processBatch: async (currentState) => ({
        state: currentState,
        processedPages: [],
        changedQueueItems: [],
        newDiscoverySources: [],
        processed: 0,
        hasMore: false,
      }),
    });
    const result = await handler({
      job: { id: 'job', auditId: 'audit', batchNumber: 1, status: 'processing', payload: state, attempts: 1, maxAttempts: 3, availableAt: '', leaseToken: 'token', leaseOwner: 'worker', leaseExpiresAt: '', lastError: null, createdAt: '', updatedAt: '', completedAt: null },
      workerId: 'worker',
      renewLease: async () => undefined,
    });
    expect(result.done).toBe(true);
    expect(result).not.toHaveProperty('nextPayload');
    expect(result.output).toMatchObject({ kind: 'batch', processedPages: [] });
  });

  it('rejects invalid batch sizes before a worker claims work', () => {
    expect(() => createCrawlBatchHandler({ batchSize: 0 })).toThrow('batchSize');
    expect(() => createCrawlBatchHandler({ batchSize: 1_001 })).toThrow('batchSize');
  });
});
