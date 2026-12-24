import { describe, expect, it } from 'vitest';
import { AuditJobRunner } from './job-runner.js';
import { InMemoryAuditJobRepository } from './in-memory-audit-job-repository.js';

describe('AuditJobRunner', () => {
  it('processes one bounded batch and requeues the continuation', async () => {
    const repository = new InMemoryAuditJobRepository<number, { robots: string } | { processed: number }>();
    await repository.enqueue({ id: 'job-1', auditId: 'audit-1', payload: 0, createdAt: '2026-12-18T00:00:00.000Z', initialOutput: { robots: 'available' } });
    let nextId = 0;
    const runner = new AuditJobRunner({
      repository,
      workerId: 'worker-1',
      now: () => new Date('2026-12-18T00:00:00.000Z'),
      createJobId: () => `job-next-${++nextId}`,
      processBatch: async ({ job }) => ({
        done: job.payload >= 1,
        output: { processed: job.payload + 1 },
        ...(job.payload < 1 ? { nextPayload: job.payload + 1 } : {}),
      }),
    });

    const first = await runner.runNextBatch();
    expect(first.status).toBe('queued');
    if (first.status === 'idle') throw new Error('Expected a claimed job');
    expect(first.job).toMatchObject({ batchNumber: 2, payload: 1, status: 'queued' });
    expect(await repository.get('job-1')).toMatchObject({ batchNumber: 1, status: 'completed', payload: 0 });
    expect(await repository.getOutputs('job-1')).toEqual([
      { robots: 'available' }, { processed: 1 },
    ]);

    const second = await runner.runNextBatch();
    expect(second.status).toBe('completed');
    if (second.status === 'idle') throw new Error('Expected a claimed job');
    expect(second.job).toMatchObject({ batchNumber: 2, status: 'completed' });
    expect(await repository.get(first.job.id)).toMatchObject({ batchNumber: 2, status: 'completed' });
    expect(await repository.getOutputs(first.job.id)).toEqual([{ processed: 2 }]);
    expect(await repository.getOutputs('job-1')).toEqual([
      { robots: 'available' }, { processed: 1 },
    ]);
  });


  it('aborts the active batch when lease renewal fails', async () => {
    const repository = new InMemoryAuditJobRepository<number>();
    await repository.enqueue({ id: 'job-abort', auditId: 'audit-abort', payload: 1 });
    repository.renewLease = async () => { throw new Error('lease revoked'); };
    let observedSignal: AbortSignal | undefined;
    const runner = new AuditJobRunner({
      repository,
      workerId: 'worker-abort',
      leaseMs: 1_000,
      heartbeatIntervalMs: 5,
      processBatch: async ({ signal }) => {
        observedSignal = signal;
        return new Promise((_, reject) => {
          if (signal?.aborted) reject(signal.reason);
          else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
    });

    const outcome = await runner.runNextBatch();
    expect(observedSignal?.aborted).toBe(true);
    expect(outcome.status).toBe('queued');
    expect(await repository.get('job-abort')).toMatchObject({ status: 'queued', lastError: 'lease revoked' });
  });

  it('aborts a running batch promptly when the read-only cancellation poll sees a terminal audit', async () => {
    const repository = new InMemoryAuditJobRepository<number>();
    await repository.enqueue({ id: 'job-cancel-poll', auditId: 'audit-cancel-poll', payload: 1 });
    repository.isWorkActive = async () => false;
    let observedSignal: AbortSignal | undefined;
    const runner = new AuditJobRunner({
      repository,
      workerId: 'worker-cancel-poll',
      leaseMs: 1_000,
      heartbeatIntervalMs: 500,
      cancellationPollIntervalMs: 5,
      processBatch: async ({ signal }) => {
        observedSignal = signal;
        return new Promise((_, reject) => {
          if (signal?.aborted) reject(signal.reason);
          else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
    });

    const outcome = await runner.runNextBatch();
    expect(observedSignal?.aborted).toBe(true);
    expect(outcome.status).toBe('cancelled');
    expect(await repository.get('job-cancel-poll')).toMatchObject({ status: 'processing' });
  });

  it('checks cancellation again before committing a batch shorter than the poll interval', async () => {
    const repository = new InMemoryAuditJobRepository<number>();
    await repository.enqueue({ id: 'job-cancel-fast', auditId: 'audit-cancel-fast', payload: 1 });
    repository.isWorkActive = async () => false;
    const runner = new AuditJobRunner({
      repository,
      workerId: 'worker-cancel-fast',
      leaseMs: 1_000,
      heartbeatIntervalMs: 500,
      cancellationPollIntervalMs: 5_000,
      processBatch: async () => ({ done: true }),
    });

    const outcome = await runner.runNextBatch();
    expect(outcome.status).toBe('cancelled');
    expect(await repository.get('job-cancel-fast')).toMatchObject({ status: 'processing' });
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

  it('backs off failed batches exponentially and eventually marks them failed', async () => {
    const repository = new InMemoryAuditJobRepository();
    await repository.enqueue({ id: 'job-2', auditId: 'audit-2', payload: {}, maxAttempts: 3, createdAt: '2026-12-18T00:00:00.000Z' });
    let now = Date.parse('2026-12-18T00:00:00.000Z');
    const runner = new AuditJobRunner({
      repository,
      workerId: 'worker-1',
      now: () => new Date(now),
      processBatch: async () => { throw new Error('temporary failure'); },
    });

    const first = await runner.runNextBatch();
    expect(first.status).toBe('queued');
    if (first.status === 'idle') throw new Error('Expected a claimed job');
    expect(first.job.availableAt).toBe('2026-12-18T00:00:01.000Z');
    expect((await runner.runNextBatch()).status).toBe('idle');

    now += 1_000;
    const second = await runner.runNextBatch();
    expect(second.status).toBe('queued');
    if (second.status === 'idle') throw new Error('Expected a claimed job');
    expect(second.job.availableAt).toBe('2026-12-18T00:00:03.000Z');
    now += 1_999;
    expect((await runner.runNextBatch()).status).toBe('idle');

    now += 1;
    expect((await runner.runNextBatch()).status).toBe('failed');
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

  it('marks an expired lease failed after the maximum number of attempts', async () => {
    const repository = new InMemoryAuditJobRepository();
    await repository.enqueue({
      id: 'job-max-attempt-expired', auditId: 'audit-max-attempt-expired', payload: {},
      maxAttempts: 1, createdAt: '2026-12-18T00:00:00.000Z',
    });
    const claimed = await repository.claimNext({
      workerId: 'worker-a', now: '2026-12-18T00:00:00.000Z', leaseMs: 1_000,
    });
    if (!claimed?.leaseToken) throw new Error('Expected claimed job');

    const next = await repository.claimNext({
      workerId: 'worker-b', now: '2026-12-18T00:00:02.000Z', leaseMs: 1_000,
    });

    expect(next).toBeNull();
    expect(await repository.get(claimed.id)).toMatchObject({
      status: 'failed',
      attempts: 1,
      leaseToken: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      lastError: 'Worker lease expired after maximum attempts',
    });
  });

  it('does not let a worker complete or fail a job after its lease is reclaimed', async () => {
    const repository = new InMemoryAuditJobRepository<unknown, { stale: boolean }>();
    await repository.enqueue({
      id: 'job-stale-worker', auditId: 'audit-stale-worker', payload: {},
      createdAt: '2026-12-18T00:00:00.000Z',
    });
    let now = Date.parse('2026-12-18T00:00:00.000Z');
    let markStarted!: () => void;
    let releaseBatch!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const gate = new Promise<void>((resolve) => { releaseBatch = resolve; });
    const runner = new AuditJobRunner({
      repository,
      workerId: 'worker-a',
      leaseMs: 1_000,
      now: () => new Date(now),
      processBatch: async () => {
        markStarted();
        await gate;
        return { done: true, output: { stale: true } };
      },
    });

    const staleRun = runner.runNextBatch();
    await started;
    now = Date.parse('2026-12-18T00:00:02.000Z');
    const reclaimed = await repository.claimNext({
      workerId: 'worker-b',
      now: new Date(now).toISOString(),
      leaseMs: 1_000,
    });
    if (!reclaimed?.leaseToken) throw new Error('Expected the second worker to reclaim the job');

    releaseBatch();
    await expect(staleRun).rejects.toThrow('Audit job lease is no longer valid');
    expect(await repository.getOutputs('job-stale-worker')).toEqual([]);
    expect(await repository.get('job-stale-worker')).toMatchObject({
      status: 'processing',
      attempts: 2,
      leaseToken: reclaimed.leaseToken,
      leaseOwner: 'worker-b',
    });
  });

  it('does not expire a max-attempt lease when a new lease expiry overflows', async () => {
    const repository = new InMemoryAuditJobRepository();
    await repository.enqueue({
      id: 'job-expired-overflow', auditId: 'audit-expired-overflow', payload: {},
      maxAttempts: 1, createdAt: '2026-12-18T00:00:00.000Z',
    });
    const claimed = await repository.claimNext({
      workerId: 'worker-a', now: '2026-12-18T00:00:00.000Z', leaseMs: 1_000,
    });
    if (!claimed?.leaseToken) throw new Error('Expected claimed job');

    const maxDate = new Date(8_640_000_000_000_000).toISOString();
    await expect(repository.claimNext({
      workerId: 'worker-b', now: maxDate, leaseMs: 1_000,
    })).rejects.toThrow('Lease expiry is outside the supported timestamp range');

    expect(await repository.get(claimed.id)).toMatchObject({
      status: 'processing', attempts: 1, leaseToken: claimed.leaseToken,
      leaseOwner: 'worker-a', leaseExpiresAt: '2026-12-18T00:00:01.000Z',
    });
  });

  it('does not partially claim a job when lease expiry overflows the Date range', async () => {
    const repository = new InMemoryAuditJobRepository();
    await repository.enqueue({
      id: 'job-date-overflow', auditId: 'audit-date-overflow', payload: {},
      createdAt: '2026-12-18T00:00:00.000Z',
    });
    const maxDate = new Date(8_640_000_000_000_000).toISOString();
    await expect(repository.claimNext({
      workerId: 'worker-a', now: maxDate, leaseMs: 1_000,
    })).rejects.toThrow('Lease expiry is outside the supported timestamp range');
    expect(await repository.get('job-date-overflow')).toMatchObject({
      status: 'queued', attempts: 0, leaseToken: null, leaseOwner: null, leaseExpiresAt: null,
    });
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


  it('automatically renews the lease while a batch runs longer than its lease', async () => {
    const repository = new InMemoryAuditJobRepository();
    await repository.enqueue({ id: 'job-heartbeat', auditId: 'audit-heartbeat', payload: {} });
    const runner = new AuditJobRunner({
      repository,
      workerId: 'worker-heartbeat',
      leaseMs: 1_000,
      heartbeatIntervalMs: 150,
      processBatch: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_300));
        return { done: true, output: { completedAfterLease: true } };
      },
    });

    const running = runner.runNextBatch();
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    const competingClaim = await repository.claimNext({
      workerId: 'worker-competing',
      now: new Date().toISOString(),
      leaseMs: 1_000,
    });
    expect(competingClaim).toBeNull();
    expect((await running).status).toBe('completed');
    expect(await repository.getOutputs('job-heartbeat')).toEqual([{ completedAfterLease: true }]);
  });

  it('does not commit a batch after an automatic heartbeat fails', async () => {
    const repository = new InMemoryAuditJobRepository<unknown, { completed: boolean }>();
    await repository.enqueue({ id: 'job-heartbeat-failure', auditId: 'audit-heartbeat-failure', payload: {} });
    repository.renewLease = async () => { throw new Error('heartbeat lost'); };
    const runner = new AuditJobRunner({
      repository,
      workerId: 'worker-heartbeat-failure',
      leaseMs: 1_000,
      heartbeatIntervalMs: 20,
      processBatch: async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return { done: true, output: { completed: true } };
      },
    });

    const result = await runner.runNextBatch();
    expect(result.status).toBe('queued');
    if (result.status === 'idle') throw new Error('Expected claimed job');
    expect(result.job.lastError).toBe('heartbeat lost');
    expect(await repository.getOutputs('job-heartbeat-failure')).toEqual([]);
  });

  it('does not commit a batch when heartbeat rejects with an undefined reason', async () => {
    const repository = new InMemoryAuditJobRepository<unknown, { completed: boolean }>();
    await repository.enqueue({ id: 'job-heartbeat-undefined', auditId: 'audit-heartbeat-undefined', payload: {} });
    repository.renewLease = async () => { throw undefined; };
    const runner = new AuditJobRunner({
      repository,
      workerId: 'worker-heartbeat-undefined',
      leaseMs: 1_000,
      heartbeatIntervalMs: 20,
      processBatch: async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return { done: true, output: { completed: true } };
      },
    });

    const result = await runner.runNextBatch();
    expect(result.status).toBe('queued');
    if (result.status === 'idle') throw new Error('Expected claimed job');
    expect(result.job.lastError).toBe('Unknown batch processing error');
    expect(await repository.getOutputs('job-heartbeat-undefined')).toEqual([]);
  });

  it('validates the automatic heartbeat cadence', () => {
    const repository = new InMemoryAuditJobRepository();
    expect(() => new AuditJobRunner({
      repository, workerId: 'worker-invalid-heartbeat', processBatch: async () => ({ done: true }),
      leaseMs: 1_000, heartbeatIntervalMs: 1_000,
    })).toThrow('heartbeatIntervalMs');
  });

  it('enforces one initial batch per audit in the in-memory adapter', async () => {
    const repository = new InMemoryAuditJobRepository<number>();
    await repository.enqueue({ id: 'job-a', auditId: 'audit-unique', payload: 0 });
    await expect(repository.enqueue({
      id: 'job-b',
      auditId: 'audit-unique',
      payload: 1,
    })).rejects.toThrow('Audit batch already exists: audit-unique/1');
  });

  it('does not enqueue batch one when the initialization envelope cannot be cloned', async () => {
    const repository = new InMemoryAuditJobRepository();
    await expect(repository.enqueue({
      id: 'job-invalid-output',
      auditId: 'audit-invalid-output',
      payload: {},
      initialOutput: () => 'not cloneable',
    })).rejects.toThrow();
    expect(await repository.get('job-invalid-output')).toBeNull();
    expect(await repository.getOutputs('job-invalid-output')).toEqual([]);
  });

  it('rejects invalid enqueue timestamps without creating a job', async () => {
    const repository = new InMemoryAuditJobRepository();
    await expect(repository.enqueue({
      id: 'job-invalid-time', auditId: 'audit-invalid-time', payload: {}, createdAt: 'not-a-date',
    })).rejects.toThrow('createdAt and availableAt');
    expect(await repository.get('job-invalid-time')).toBeNull();
  });

  it('rejects an invalid retry timestamp without releasing the active lease', async () => {
    const repository = new InMemoryAuditJobRepository();
    await repository.enqueue({
      id: 'job-invalid-retry', auditId: 'audit-invalid-retry', payload: {},
      createdAt: '2026-12-18T00:00:00.000Z',
    });
    const claimed = await repository.claimNext({
      workerId: 'worker-a', now: '2026-12-18T00:00:00.000Z', leaseMs: 10_000,
    });
    if (!claimed?.leaseToken) throw new Error('Expected claimed job');
    await expect(repository.fail({
      jobId: claimed.id, leaseToken: claimed.leaseToken,
      now: '2026-12-18T00:00:01.000Z', error: 'temporary', retryAt: 'not-a-date',
    })).rejects.toThrow('retryAt must be a valid timestamp');
    expect(await repository.get(claimed.id)).toMatchObject({
      status: 'processing', leaseToken: claimed.leaseToken,
    });
  });

  it('does not partially complete a batch when continuation payload cloning fails', async () => {
    const repository = new InMemoryAuditJobRepository<unknown>();
    await repository.enqueue({ id: 'job-clone', auditId: 'audit-clone', payload: { step: 1 }, createdAt: '2026-12-18T00:00:00.000Z' });
    const claimed = await repository.claimNext({
      workerId: 'worker-a',
      now: '2026-12-18T00:00:00.000Z',
      leaseMs: 10_000,
    });
    if (!claimed?.leaseToken) throw new Error('Expected claimed job');

    await expect(repository.completeBatch({
      jobId: claimed.id,
      leaseToken: claimed.leaseToken,
      now: '2026-12-18T00:00:01.000Z',
      done: false,
      nextPayload: () => 'not cloneable',
      nextJobId: 'job-clone-next',
      output: () => 'not cloneable',
    })).rejects.toThrow();

    expect(await repository.get('job-clone')).toMatchObject({
      status: 'processing',
      leaseToken: claimed.leaseToken,
      completedAt: null,
    });
    expect(await repository.get('job-clone-next')).toBeNull();
    expect(await repository.getOutputs('job-clone')).toEqual([]);

    const continuation = await repository.completeBatch({
      jobId: claimed.id,
      leaseToken: claimed.leaseToken,
      now: '2026-12-18T00:00:02.000Z',
      done: false,
      nextPayload: { step: 2 },
      nextJobId: 'job-clone-next',
      output: { pages: ['https://example.com/'] },
    });
    expect(continuation).toMatchObject({ status: 'queued', payload: { step: 2 } });
    expect(await repository.getOutputs('job-clone')).toEqual([{ pages: ['https://example.com/'] }]);
  });

  it('keeps continuation batch numbers sequential and preserves history', async () => {
    const repository = new InMemoryAuditJobRepository<number>();
    await repository.enqueue({
      id: 'job-base',
      auditId: 'audit-continuation',
      payload: 0,
      createdAt: '2026-12-18T00:00:00.000Z',
    });
    const firstClaim = await repository.claimNext({
      workerId: 'worker-a',
      now: '2026-12-18T00:00:00.000Z',
      leaseMs: 10_000,
    });
    if (!firstClaim?.leaseToken) throw new Error('Expected first claimed job');
    const secondBatch = await repository.completeBatch({
      jobId: firstClaim.id,
      leaseToken: firstClaim.leaseToken,
      now: '2026-12-18T00:00:01.000Z',
      done: false,
      nextPayload: 1,
      nextJobId: 'job-next',
    });
    expect(secondBatch).toMatchObject({ auditId: 'audit-continuation', batchNumber: 2, status: 'queued' });

    const secondClaim = await repository.claimNext({
      workerId: 'worker-a',
      now: '2026-12-18T00:00:02.000Z',
      leaseMs: 10_000,
    });
    if (!secondClaim?.leaseToken) throw new Error('Expected second claimed job');
    const thirdBatch = await repository.completeBatch({
      jobId: secondClaim.id,
      leaseToken: secondClaim.leaseToken,
      now: '2026-12-18T00:00:03.000Z',
      done: false,
      nextPayload: 2,
      nextJobId: 'job-third',
    });
    expect(thirdBatch).toMatchObject({ auditId: 'audit-continuation', batchNumber: 3, status: 'queued' });
    expect(await repository.get('job-base')).toMatchObject({ batchNumber: 1, status: 'completed' });
    expect(await repository.get('job-next')).toMatchObject({ batchNumber: 2, status: 'completed' });
  });

});
