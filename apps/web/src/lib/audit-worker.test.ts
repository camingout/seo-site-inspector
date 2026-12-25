import { describe, expect, it, vi } from 'vitest';
import type { createPostgresClient } from '@seo-inspector/database';
import { initializeCrawl, validateSitemapPageLimit, SitemapPageLimitError, type CrawlSessionState } from '@seo-inspector/crawler';
import { initializeRecoveredCrawl, recoverUninitializedAudits } from './audit-worker.js';
import { resolveSafeCrawlBatchSize } from './crawl-batch-config.js';

vi.mock('@seo-inspector/crawler', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@seo-inspector/crawler')>();
  return {
    ...actual,
    initializeCrawl: vi.fn(),
    validateSitemapPageLimit: vi.fn(),
  };
});

describe('recoverUninitializedAudits', () => {
  it('filters legacy stringified session-audit configurations before recovery', async () => {
    const unsafe = vi.fn().mockResolvedValueOnce([]);
    const client = { unsafe } as unknown as ReturnType<typeof createPostgresClient>;

    await expect(recoverUninitializedAudits(client)).resolves.toBe(0);

    expect(unsafe).toHaveBeenCalledTimes(1);
    expect(unsafe.mock.calls[0]?.[0]).toContain("jsonb_typeof(a.configuration) = 'string'");
    expect(unsafe.mock.calls[0]?.[0]).toContain('"auditType"[[:space:]]*:');
    expect(unsafe.mock.calls[0]?.[0]).toContain("a.configuration ? 'auditType'");
  });

  it('skips an audit when another worker wins the atomic recovery claim', async () => {
    const unsafe = vi.fn()
      .mockResolvedValueOnce([{
        id: '21000000-0000-4000-8000-000000000001',
        start_url: 'https://recovery.example/',
        mode: 'combined',
        configuration: JSON.stringify({ mode: 'combined', includeSubdomains: false }),
        created_at: '2026-12-19T00:00:00.000Z',
      }])
      .mockResolvedValueOnce([]);
    const client = { unsafe } as unknown as ReturnType<typeof createPostgresClient>;

    await expect(recoverUninitializedAudits(client)).resolves.toBe(0);

    expect(unsafe).toHaveBeenCalledTimes(2);
    expect(unsafe.mock.calls[0]?.[1]).toEqual([1]);
    expect(unsafe.mock.calls[0]?.[0]).toContain("jsonb_typeof(a.configuration) = 'string'");
    expect(unsafe.mock.calls[0]?.[0]).toContain(`(a.configuration #>> '{}') ~ '\"auditType\"[[:space:]]*:'`);
    expect(unsafe.mock.calls[0]?.[0]).toContain('audit_crawl_sessions');
    expect(unsafe.mock.calls[1]?.[0]).toContain('RETURNING id');
    expect(unsafe.mock.calls[1]?.[0]).toContain("initialization_attempted_at < now() - interval '15 minutes'");
    expect(unsafe.mock.calls[1]?.[0]).toContain("jsonb_typeof(configuration) = 'string'");
    expect(unsafe.mock.calls[1]?.[0]).toContain(`(configuration #>> '{}') ~ '\"auditType\"[[:space:]]*:'`);
  });
});

describe('initializeRecoveredCrawl', () => {
  it('validates the recovered sitemap against the product page limit', async () => {
    const sitemap = { entries: [] };
    const state = { sitemap } as unknown as CrawlSessionState;
    vi.mocked(initializeCrawl).mockResolvedValue(state);

    await expect(initializeRecoveredCrawl({ startUrl: 'https://example.com/' })).resolves.toBe(state);

    expect(initializeCrawl).toHaveBeenCalledWith({ startUrl: 'https://example.com/' });
    expect(validateSitemapPageLimit).toHaveBeenCalledWith(sitemap, undefined, 'https://example.com/');
  });

  it('propagates sitemap validation failures instead of enqueueing an oversized audit', async () => {
    const state = { sitemap: { entries: [] } } as unknown as CrawlSessionState;
    vi.mocked(initializeCrawl).mockResolvedValue(state);
    vi.mocked(validateSitemapPageLimit).mockImplementation(() => {
      throw new Error('sitemap exceeds 500 pages');
    });

    await expect(initializeRecoveredCrawl({ startUrl: 'https://example.com/' }))
      .rejects.toThrow('sitemap exceeds 500 pages');
  });

  it('fails a recovered audit permanently when its sitemap exceeds the product page limit', async () => {
    const unsafe = vi.fn()
      .mockResolvedValueOnce([{
        id: '21000000-0000-4000-8000-000000000002',
        start_url: 'https://recovery.example/',
        mode: 'combined',
        configuration: {},
        created_at: '2026-12-19T00:00:00.000Z',
      }])
      .mockResolvedValueOnce([{ id: '21000000-0000-4000-8000-000000000002' }])
      .mockResolvedValueOnce([]);
    const client = { unsafe } as unknown as ReturnType<typeof createPostgresClient>;
    const state = { sitemap: { entries: [] } } as unknown as CrawlSessionState;
    vi.mocked(initializeCrawl).mockResolvedValue(state);
    vi.mocked(validateSitemapPageLimit).mockImplementation(() => {
      throw new SitemapPageLimitError(501);
    });

    await expect(recoverUninitializedAudits(client)).resolves.toBe(0);

    expect(unsafe).toHaveBeenCalledTimes(3);
    expect(unsafe.mock.calls[2]?.[0]).toContain("status='failed'");
    expect(unsafe.mock.calls[2]?.[0]).toContain('completed_at=now()');
    expect(unsafe.mock.calls[2]?.[1]?.[0]).toContain('501');
  });
});

describe('resolveSafeCrawlBatchSize', () => {
  it('caps each queue batch to roughly 45 seconds of concurrent page fetches', () => {
    expect(resolveSafeCrawlBatchSize(25, 3, 15_000)).toBe(9);
  });

  it('keeps a slow-page batch to one concurrency wave', () => {
    expect(resolveSafeCrawlBatchSize(25, 1, 60_000)).toBe(1);
    expect(resolveSafeCrawlBatchSize(25, 2, 30_000)).toBe(2);
  });

  it('never exceeds the configured batch size', () => {
    expect(resolveSafeCrawlBatchSize(10, 10, 1_000)).toBe(10);
  });

  it('clamps invalid persisted concurrency and timeout values safely', () => {
    expect(resolveSafeCrawlBatchSize(25, Number.NaN, Number.NaN)).toBe(3);
    expect(resolveSafeCrawlBatchSize(25, 100, 1)).toBe(25);
  });
});
