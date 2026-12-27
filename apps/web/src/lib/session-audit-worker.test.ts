import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createPostgresCrawlSessionRepository: vi.fn(),
  createPostgresCrawlSessionJobRepositories: vi.fn(),
  runExpress: vi.fn(),
  runFull: vi.fn(),
  unsafe: vi.fn(),
}));

vi.mock('@seo-inspector/database', () => ({
  PostgresPageObservationRepository: vi.fn(),
}));

vi.mock('@seo-inspector/audit-orchestrator', () => ({
  AuditJobRunner: class {
    runNextBatch: () => Promise<unknown>;

    constructor({ repository }: { repository: { kind: string } }) {
      this.runNextBatch = repository.kind === 'express' ? mocks.runExpress : mocks.runFull;
    }
  },
  createCrawlBatchHandler: vi.fn(() => vi.fn()),
  createPostgresCrawlSessionJobRepositories: mocks.createPostgresCrawlSessionJobRepositories,
  createPostgresCrawlSessionRepository: mocks.createPostgresCrawlSessionRepository,
  createAuditScopedPageFetcher: vi.fn(() => vi.fn()),
  collectSiteDiagnostics: vi.fn(),
  PostgresAuditFinalizer: class {
    finalizeFullSession = vi.fn();
  },
  PostgresCrawlSessionFinalizer: class {
    finalizeExpress = vi.fn();
  },
}));

vi.mock('@seo-inspector/crawler', () => ({
  processCrawlBatch: vi.fn(),
}));

vi.mock('node:crypto', () => ({
  randomUUID: vi.fn(() => 'test-worker-id'),
}));

import { executeCrawlSessionWorkersOnce } from './session-audit-worker.js';

function setupClient() {
  return { unsafe: mocks.unsafe } as unknown as Parameters<typeof executeCrawlSessionWorkersOnce>[0];
}

describe('executeCrawlSessionWorkersOnce queue isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createPostgresCrawlSessionRepository.mockReturnValue({});
    mocks.createPostgresCrawlSessionJobRepositories.mockReturnValue({
      express: { kind: 'express' },
      full: { kind: 'full' },
    });
    mocks.unsafe.mockResolvedValue([]);
    mocks.runExpress.mockResolvedValue({ status: 'completed' });
    mocks.runFull.mockResolvedValue({ status: 'completed' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not let an unrelated pending Express queue block Full work', async () => {
    mocks.runExpress.mockResolvedValueOnce({ status: 'queued' });
    mocks.runFull.mockResolvedValueOnce({ status: 'completed' });

    const result = await executeCrawlSessionWorkersOnce(setupClient());

    expect(mocks.runExpress).toHaveBeenCalledTimes(1);
    expect(mocks.runFull).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ express: 'queued', full: 'completed' });
    expect(result.timingsMs).toEqual(expect.objectContaining({
      expressQueue: expect.any(Number),
      expressFinalization: expect.any(Number),
      fullQueue: expect.any(Number),
      fullFinalization: expect.any(Number),
      total: expect.any(Number),
    }));
    expect(mocks.unsafe).toHaveBeenCalledTimes(2);
    const finalizationQueries = mocks.unsafe.mock.calls.map(([query]) => String(query));
    expect(finalizationQueries.some((query) => query.includes("s.kind='express'"))).toBe(true);
    expect(finalizationQueries.some((query) => query.includes("s.kind='full'"))).toBe(true);
  });

  it('continues the Full queue when the Express runner throws unexpectedly', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.runExpress.mockRejectedValueOnce(new Error('Express repository unavailable'));

    const result = await executeCrawlSessionWorkersOnce(setupClient());

    expect(mocks.runExpress).toHaveBeenCalledTimes(1);
    expect(mocks.runFull).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ express: 'deferred', full: 'completed' });
    expect(log).toHaveBeenCalledWith(
      'Unable to process express crawl session queue.',
      expect.any(Error),
    );
  });

  it('keeps Express progress when the Full runner throws unexpectedly', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.runFull.mockRejectedValueOnce(new Error('Full repository unavailable'));

    const result = await executeCrawlSessionWorkersOnce(setupClient());

    expect(mocks.runExpress).toHaveBeenCalledTimes(1);
    expect(mocks.runFull).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ express: 'completed', full: 'deferred' });
    expect(log).toHaveBeenCalledWith(
      'Unable to process full crawl session queue.',
      expect.any(Error),
    );
  });
});
