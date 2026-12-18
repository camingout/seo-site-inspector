import { describe, expect, it } from 'vitest';
import { AuditJobRunner } from './job-runner.js';
import { InMemoryAuditJobRepository } from './in-memory-audit-job-repository.js';

describe('AuditJobRunner', () => {
  it('processes one bounded batch and requeues the continuation', async () => {
    const repository = new InMemoryAuditJobRepository<number>();
    await repository.enqueue({ id: 'job-1', auditId: 'audit-1', payload: 0, createdAt: '2026-12-18T00:00:00.000Z' });
    let nextId = 0;
    const runner = new AuditJobRunner({
      repository,
      workerId: 'worker-1',
      now: () => new Date('2026-12-18T00:00:00.000Z'),
      createJobId: () => `job-next-${++nextId}`,
      processBatch: async ({ job }) => ({
        done: job.payload >= 1,
        ...(job.payload < 1 ? { nextPayload: job.payload + 1 } : {}),
      }),
    });

    const first = await runner.runNextBatch();
    expect(first.status).toBe('queued');
    if (first.status === 'idle') throw new Error('Expected a claimed job');
    expect(first.job).toMatchObject({ batchNumber: 2, payload: 1, status: 'queued' });
    expect(await repository.get('job-1')).toMatchObject({ batchNumber: 1, status: 'completed', payload: 0 });

    const second = await runner.runNextBatch();
    expect(second.status).toBe('completed');
    if (second.status === 'idle') throw new Error('Expected a claimed job');
    expect(second.job).toMatchObject({ batchNumber: 2, status: 'completed' });
    expect(await repository.get(first.job.id)).toMatchObject({ batchNumber: 2, status: 'completed' });
  });

  it('tracks retry attempts per batch rather than across the entire job', async () => {
    const repository = new InMemoryAuditJobRepository<number>();
    await repository.enqueue({ id: 'job-many', auditId: 'audit-many', payload: 0, maxAttempts: 1 });
    const runner = new AuditJobRunner({
      repository,
      workerId: 'worker-1',
      processBatch: async ({ job }) => ({
        done: job.batchNumber === 4,
        ...(job.batchNumber < 4 ? { nextPayload: job.payload + 1 } : {}),
      }),
    });
    for (let batch = 1; batch < 4; batch += 1) {
      const result = await runner.runNextBatch();
      expect(result.status).toBe('queued');
      if (result.status !== 'idle') expect(result.job.attempts).toBe(0);
    }
    expect((await runner.runNextBatch()).status).toBe('completed');
  });

  it('retries a failed batch and eventually marks it failed', async () => {
    const repository = new InMemoryAuditJobRepository();
    await repository.enqueue({ id: 'job-2', auditId: 'audit-2', payload: {}, maxAttempts: 2, createdAt: '2026-12-18T00:00:00.000Z' });
    const runner = new AuditJobRunner({
      repository,
      workerId: 'worker-1',
      now: () => new Date('2026-12-18T00:00:00.000Z'),
      processBatch: async () => { throw new Error('temporary failure'); },
    });

    const first = await runner.runNextBatch();
    expect(first.status).toBe('queued');
    const second = await runner.runNextBatch();
    expect(second.status).toBe('failed');
  });

  it('does not claim a job already leased by another worker', async () => {
    const repository = new InMemoryAuditJobRepository();
    await repository.enqueue({ id: 'job-3', auditId: 'audit-3', payload: {}, createdAt: '2026-12-18T00:00:00.000Z' });
    const first = await repository.claimNext({
      workerId: 'worker-a', now: '2026-12-18T00:00:00.000Z', leaseMs: 10_000,
    });
    const second = await repository.claimNext({
      workerId: 'worker-b', now: '2026-12-18T00:00:01.000Z', leaseMs: 10_000,
    });
    expect(first?.leaseToken).toBeTruthy();
    expect(second).toBeNull();
  });

  it('reclaims expired leases with a new fencing token', async () => {
    const repository = new InMemoryAuditJobRepository();
    await repository.enqueue({ id: 'job-4', auditId: 'audit-4', payload: {}, createdAt: '2026-12-18T00:00:00.000Z' });
    const first = await repository.claimNext({
      workerId: 'worker-a', now: '2026-12-18T00:00:00.000Z', leaseMs: 1_000,
    });
    const second = await repository.claimNext({
      workerId: 'worker-b', now: '2026-12-18T00:00:02.000Z', leaseMs: 1_000,
    });
    expect(second?.leaseToken).not.toBe(first?.leaseToken);
    await expect(repository.completeBatch({
      jobId: 'job-4',
      leaseToken: first!.leaseToken!,
      now: '2026-12-18T00:00:03.000Z',
      done: true,
    })).rejects.toThrow('lease is no longer valid');
  });

  it('rejects continuation without a next payload', async () => {
    const repository = new InMemoryAuditJobRepository();
    await repository.enqueue({ id: 'job-5', auditId: 'audit-5', payload: {} });
    const runner = new AuditJobRunner({
      repository,
      workerId: 'worker-1',
      processBatch: async () => ({ done: false }),
    });
    const result = await runner.runNextBatch();
    expect(result.status).toBe('queued');
    if (result.status === 'idle') throw new Error('Expected a claimed job');
    expect(result.job.lastError).toContain('nextPayload');
  });

  it('renews an active lease before a long-running batch continues', async () => {
    const repository = new InMemoryAuditJobRepository();
    await repository.enqueue({ id: 'job-6', auditId: 'audit-6', payload: {} });
    const runner = new AuditJobRunner({
      repository,
      workerId: 'worker-1',
      processBatch: async ({ renewLease }) => {
        await renewLease();
        return { done: true };
      },
    });
    expect((await runner.runNextBatch()).status).toBe('completed');
  });
});
