import { describe, expect, it, vi } from 'vitest';
import type { CrawlSessionState } from '@seo-inspector/crawler';
import type { CrawlPersistenceOutput } from './crawl-persistence.js';
import type { AuditJobRunOutcome } from './job-types.js';
import type { AuditJobRunner } from './job-runner.js';
import type { PostgresAuditFinalizer } from './postgres-audit-finalizer.js';
import { runPostgresAuditWorkerOnce } from './postgres-audit-worker.js';

describe('runPostgresAuditWorkerOnce', () => {
  it('processes exactly one batch and then finalizes ready audits', async () => {
    const outcome: AuditJobRunOutcome<CrawlSessionState> = { status: 'idle' };
    const calls: string[] = [];
    const runner = {
      runNextBatch: vi.fn(async () => {
        calls.push('batch');
        return outcome;
      }),
    } as unknown as AuditJobRunner<CrawlSessionState, CrawlPersistenceOutput>;
    const finalizer = {
      finalizeReadyAudits: vi.fn(async (timestamp: string, limit: number) => {
        calls.push(`finalize:${timestamp}:${limit}`);
        return [];
      }),
    } as unknown as PostgresAuditFinalizer;

    const result = await runPostgresAuditWorkerOnce({
      runner,
      finalizer,
      now: () => new Date('2026-12-19T10:15:00.000Z'),
    });

    expect(result).toBe(outcome);
    expect(runner.runNextBatch).toHaveBeenCalledOnce();
    expect(finalizer.finalizeReadyAudits).toHaveBeenCalledOnce();
    expect(finalizer.finalizeReadyAudits).toHaveBeenCalledWith(
      '2026-12-19T10:15:00.000Z',
      10,
    );
    expect(calls).toEqual(['batch', 'finalize:2026-12-19T10:15:00.000Z:10']);
  });

  it('uses the configured finalization limit', async () => {
    const runner = {
      runNextBatch: vi.fn(async () => ({ status: 'idle' as const })),
    } as unknown as AuditJobRunner<CrawlSessionState, CrawlPersistenceOutput>;
    const finalizer = {
      finalizeReadyAudits: vi.fn(async () => []),
    } as unknown as PostgresAuditFinalizer;

    await runPostgresAuditWorkerOnce({
      runner,
      finalizer,
      finalizationLimit: 4,
      now: () => new Date('2026-12-19T10:30:00.000Z'),
    });

    expect(finalizer.finalizeReadyAudits).toHaveBeenCalledWith(
      '2026-12-19T10:30:00.000Z',
      4,
    );
  });

  it('does not finalize when batch execution throws', async () => {
    const runner = {
      runNextBatch: vi.fn(async () => { throw new Error('batch failed'); }),
    } as unknown as AuditJobRunner<CrawlSessionState, CrawlPersistenceOutput>;
    const finalizer = {
      finalizeReadyAudits: vi.fn(async () => []),
    } as unknown as PostgresAuditFinalizer;

    await expect(runPostgresAuditWorkerOnce({ runner, finalizer })).rejects.toThrow('batch failed');
    expect(finalizer.finalizeReadyAudits).not.toHaveBeenCalled();
  });
});
