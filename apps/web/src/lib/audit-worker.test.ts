import { describe, expect, it, vi } from 'vitest';
import type { createPostgresClient } from '@seo-inspector/database';
import { recoverUninitializedAudits, resolveSafeCrawlBatchSize } from './audit-worker.js';

describe('recoverUninitializedAudits', () => {
  it('skips an audit when another worker wins the atomic recovery claim', async () => {
    const unsafe = vi.fn()
      .mockResolvedValueOnce([{
        id: '21000000-0000-4000-8000-000000000001',
        start_url: 'https://recovery.example/',
        mode: 'combined',
        configuration: {},
        created_at: '2026-12-19T00:00:00.000Z',
      }])
      .mockResolvedValueOnce([]);
    const client = { unsafe } as unknown as ReturnType<typeof createPostgresClient>;

    await expect(recoverUninitializedAudits(client)).resolves.toBe(0);

    expect(unsafe).toHaveBeenCalledTimes(2);
    expect(unsafe.mock.calls[1]?.[0]).toContain('RETURNING id');
    expect(unsafe.mock.calls[1]?.[0]).toContain("initialization_attempted_at < now() - interval '15 minutes'");
  });
});

describe('resolveSafeCrawlBatchSize', () => {
  it('preserves the configured default batch when the timeout budget allows it', () => {
    expect(resolveSafeCrawlBatchSize(25, 3, 15_000)).toBe(25);
  });

  it('reduces batches for slow pages and low concurrency', () => {
    expect(resolveSafeCrawlBatchSize(25, 1, 60_000)).toBe(3);
    expect(resolveSafeCrawlBatchSize(25, 2, 30_000)).toBe(12);
  });

  it('never exceeds the configured batch size', () => {
    expect(resolveSafeCrawlBatchSize(10, 10, 1_000)).toBe(10);
  });

  it('clamps invalid persisted concurrency and timeout values safely', () => {
    expect(resolveSafeCrawlBatchSize(25, Number.NaN, Number.NaN)).toBe(12);
    expect(resolveSafeCrawlBatchSize(25, 100, 1)).toBe(25);
  });
});
