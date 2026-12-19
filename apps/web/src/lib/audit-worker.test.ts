import { describe, expect, it, vi } from 'vitest';
import type { createPostgresClient } from '@seo-inspector/database';
import { recoverUninitializedAudits } from './audit-worker.js';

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
