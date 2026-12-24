import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { PostgresCrawlSessionRepository } from './crawl-session-repository.js';

const sql = process.env.DATABASE_URL ? postgres(process.env.DATABASE_URL, { max: 8 }) : null;
const repository = sql ? new PostgresCrawlSessionRepository(sql) : null;

async function createAudit() {
  if (!sql) throw new Error('DATABASE_URL is required');
  const projectId = randomUUID();
  const auditId = randomUUID();
  await sql.unsafe('INSERT INTO projects (id,name,domain) VALUES ($1::uuid,$2,$3)', [
    projectId, 'crawl-session-test', projectId + '.example',
  ]);
  await sql.unsafe('INSERT INTO audits (id,project_id,start_url) VALUES ($1::uuid,$2::uuid,$3)', [
    auditId, projectId, 'https://' + projectId + '.example/',
  ]);
  return { projectId, auditId };
}

describe.skipIf(!repository)('PostgresCrawlSessionRepository', () => {
  afterAll(async () => { if (sql) await sql.end(); });

  it('keeps Express and Full sessions and batch sequences independent', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const express = await repository!.createOrGetSession({ auditId, kind: 'express' });
      const full = await repository!.createOrGetSession({ auditId, kind: 'full' });
      expect(await repository!.createOrGetSession({ auditId, kind: 'express' })).toMatchObject({
        id: express.id, kind: 'express',
      });
      const expressJob = await repository!.enqueueJob({
        id: randomUUID(), sessionId: express.id, payload: { pageLimit: 25 },
      });
      const fullJob = await repository!.enqueueJob({
        id: randomUUID(), sessionId: full.id, payload: { pageLimit: 500 },
        initialOutput: { kind: 'initialization', marker: 'full-session' },
      });
      expect(expressJob.batchNumber).toBe(1);
      expect(fullJob.batchNumber).toBe(1);
      expect(expressJob.sessionId).not.toBe(fullJob.sessionId);
      expect(await repository!.getOutputHistory(full.id)).toEqual([
        { kind: 'initialization', marker: 'full-session' },
      ]);
      const now = Date.now();
      const waitingFull = await repository!.claimNextJob({
        sessionId: full.id,
        workerId: 'full-only-worker', now: new Date(now + 1_000).toISOString(),
        leaseMs: 10_000, kind: 'full',
      });
      expect(waitingFull).toBeNull();

      const claimedExpress = await repository!.claimNextJob({
        sessionId: express.id,
        workerId: 'express-only-worker', now: new Date(now + 2_000).toISOString(),
        leaseMs: 10_000, kind: 'express',
      });
      expect(claimedExpress).toMatchObject({ id: expressJob.id, sessionId: express.id });
      await repository!.completeJob({
        jobId: expressJob.id,
        leaseToken: claimedExpress!.leaseToken!,
        now: new Date(now + 3_000).toISOString(),
        done: true,
      });
      const waitingForProvisionalReport = await repository!.claimNextJob({
        sessionId: full.id,
        workerId: 'full-only-worker',
        now: new Date(now + 3_500).toISOString(),
        leaseMs: 10_000,
        kind: 'full',
      });
      expect(waitingForProvisionalReport).toBeNull();
      await sql!.unsafe(
        `INSERT INTO audit_provisional_reports (audit_id,session_id,schema_version,report,generated_at)
         VALUES ($1::uuid,$2::uuid,'1.0',$3::jsonb,$4::timestamptz)`,
        [auditId, express.id, JSON.stringify({ schemaVersion: '1.0' }), new Date(now + 3_000).toISOString()],
      );

      const claimedFull = await repository!.claimNextJob({
        sessionId: full.id,
        workerId: 'full-only-worker', now: new Date(now + 4_000).toISOString(),
        leaseMs: 10_000, kind: 'full',
      });
      expect(claimedFull).toMatchObject({ id: fullJob.id, sessionId: full.id });
      expect(await repository!.getJob(fullJob.id)).toMatchObject({
        id: fullJob.id, createdAt: expect.any(String), startedAt: expect.any(String),
      });
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });

  it('lets Full work for another audit proceed while one audit is still running Express', async () => {
    const first = await createAudit();
    const second = await createAudit();
    try {
      const express = await repository!.createOrGetSession({ auditId: first.auditId, kind: 'express' });
      const blockedFull = await repository!.createOrGetSession({ auditId: first.auditId, kind: 'full' });
      const availableFull = await repository!.createOrGetSession({ auditId: second.auditId, kind: 'full' });

      const expressJob = await repository!.enqueueJob({
        id: randomUUID(), sessionId: express.id, payload: { cursor: 0 },
      });
      const blockedFullJob = await repository!.enqueueJob({
        id: randomUUID(), sessionId: blockedFull.id, payload: { cursor: 0 },
      });
      const availableFullJob = await repository!.enqueueJob({
        id: randomUUID(), sessionId: availableFull.id, payload: { cursor: 0 },
      });
      const now = Date.now();

      const claimedOtherAudit = await repository!.claimNextJob({
        workerId: 'full-worker', now: new Date(now + 1_000).toISOString(),
        leaseMs: 10_000, kind: 'full',
      });
      expect(claimedOtherAudit).toMatchObject({
        id: availableFullJob.id,
        sessionId: availableFull.id,
      });

      const claimedExpress = await repository!.claimNextJob({
        sessionId: express.id, workerId: 'express-worker',
        now: new Date(now + 2_000).toISOString(), leaseMs: 10_000, kind: 'express',
      });
      expect(claimedExpress).toMatchObject({ id: expressJob.id });
      await repository!.completeJob({
        jobId: expressJob.id,
        leaseToken: claimedExpress!.leaseToken!,
        now: new Date(now + 3_000).toISOString(),
        done: true,
      });
      const waitingForProvisionalReport = await repository!.claimNextJob({
        sessionId: blockedFull.id,
        workerId: 'full-worker',
        now: new Date(now + 3_500).toISOString(),
        leaseMs: 10_000,
        kind: 'full',
      });
      expect(waitingForProvisionalReport).toBeNull();

      await sql!.unsafe(
        `INSERT INTO audit_provisional_reports (audit_id,session_id,schema_version,report,generated_at)
         VALUES ($1::uuid,$2::uuid,'1.0',$3::jsonb,$4::timestamptz)`,
        [first.auditId, express.id, JSON.stringify({ schemaVersion: '1.0' }), new Date(now + 3_500).toISOString()],
      );

      const claimedMatchingFull = await repository!.claimNextJob({
        sessionId: blockedFull.id,
        workerId: 'full-worker', now: new Date(now + 4_000).toISOString(),
        leaseMs: 10_000, kind: 'full',
      });
      expect(claimedMatchingFull).toMatchObject({
        id: blockedFullJob.id,
        sessionId: blockedFull.id,
      });
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id IN ($1::uuid,$2::uuid)', [
        first.projectId, second.projectId,
      ]);
    }
  });

  it('claims, completes, and fences session jobs by lease token', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const session = await repository!.createOrGetSession({ auditId, kind: 'express' });
      const job = await repository!.enqueueJob({
        id: randomUUID(), sessionId: session.id, payload: { cursor: 0 },
        createdAt: '2001-01-01T00:00:00.000Z', availableAt: '2001-01-01T00:00:00.000Z',
      });
      const claimed = await repository!.claimNextJob({
        sessionId: session.id,
        workerId: 'session-worker', now: '2001-01-01T00:00:01.000Z', leaseMs: 10_000,
      });
      expect(claimed).toMatchObject({ id: job.id, status: 'processing', attempts: 1 });
      await expect(repository!.completeJob({
        jobId: job.id, leaseToken: randomUUID(), now: '2001-01-01T00:00:02.000Z', done: true,
      })).rejects.toThrow('lease is no longer valid');
      await repository!.completeJob({
        jobId: job.id, leaseToken: claimed!.leaseToken!, now: '2001-01-01T00:00:02.000Z',
        done: false, output: { visited: 1 }, nextJob: { id: randomUUID(), payload: { cursor: 1 } },
      });
      const next = await sql!.unsafe(
        'SELECT batch_number,status,output FROM crawl_session_jobs WHERE session_id=$1::uuid ORDER BY batch_number',
        [session.id],
      );
      expect(next).toHaveLength(2);
      expect(next.map((row) => row.batch_number)).toEqual([1, 2]);
      expect(next[0]).toMatchObject({ status: 'completed', output: [{ visited: 1 }] });
      expect(next[1]).toMatchObject({ status: 'queued' });
      expect(await repository!.getOutputHistory(session.id)).toEqual([{ visited: 1 }]);
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });


  it('fences active session workers after their session is cancelled', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const session = await repository!.createOrGetSession({ auditId, kind: 'express' });
      const job = await repository!.enqueueJob({
        id: randomUUID(), sessionId: session.id, payload: { cursor: 0 },
        createdAt: '2100-01-01T00:00:00.000Z', availableAt: '2100-01-01T00:00:00.000Z',
      });
      const claimed = await repository!.claimNextJob({
        sessionId: session.id, workerId: 'cancelled-session-worker',
        now: '2100-01-01T00:00:01.000Z', leaseMs: 10_000, kind: 'express',
      });
      expect(claimed).toMatchObject({ id: job.id, status: 'processing' });

      expect(await repository!.isJobLeaseActive({
        jobId: job.id, leaseToken: claimed!.leaseToken!, workerId: 'cancelled-session-worker',
        now: '2100-01-01T00:00:01.500Z',
      })).toBe(true);

      await sql!.unsafe(
        "UPDATE audit_crawl_sessions SET status='cancelled',completed_at=$1::timestamptz WHERE id=$2::uuid",
        ['2100-01-01T00:00:02.000Z', session.id],
      );
      await sql!.unsafe(
        "UPDATE audits SET status='cancelled',completed_at=$1::timestamptz WHERE id=$2::uuid",
        ['2100-01-01T00:00:02.000Z', auditId],
      );

      expect(await repository!.isJobLeaseActive({
        jobId: job.id, leaseToken: claimed!.leaseToken!, workerId: 'cancelled-session-worker',
        now: '2100-01-01T00:00:03.000Z',
      })).toBe(false);
      await expect(repository!.renewJobLease({
        jobId: job.id, leaseToken: claimed!.leaseToken!, workerId: 'cancelled-session-worker',
        now: '2100-01-01T00:00:03.000Z', leaseMs: 10_000,
      })).rejects.toThrow('Crawl session job lease is no longer valid');
      await expect(repository!.completeJob({
        jobId: job.id, leaseToken: claimed!.leaseToken!, now: '2100-01-01T00:00:03.000Z',
        done: true, output: { cancelledWorkerMustNotCommit: true },
      })).rejects.toThrow('Crawl session no longer accepts job completion');
      await expect(repository!.failJob({
        jobId: job.id, leaseToken: claimed!.leaseToken!, now: '2100-01-01T00:00:03.000Z',
        error: 'Cancelled by user', retryAt: '2100-01-01T00:00:04.000Z',
      })).rejects.toThrow('Crawl session no longer accepts job failure');

      expect(await repository!.getJob(job.id)).toMatchObject({
        status: 'processing', leaseToken: claimed!.leaseToken, leaseOwner: 'cancelled-session-worker',
      });
      expect(await repository!.getOutputHistory(session.id)).toEqual([]);
      expect(await repository!.getSession(session.id)).toMatchObject({ status: 'cancelled' });
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });


  it('reclaims an expired lease and fences the stale worker token', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const session = await repository!.createOrGetSession({ auditId, kind: 'full' });
      const job = await repository!.enqueueJob({
        id: randomUUID(), sessionId: session.id, payload: { cursor: 0 },
      });
      const first = await repository!.claimNextJob({
        sessionId: session.id,
        workerId: 'first-worker',
        now: '2100-01-01T00:00:01.000Z',
        leaseMs: 10_000,
        kind: 'full',
      });
      expect(first).toMatchObject({ id: job.id, status: 'processing', attempts: 1 });
      const second = await repository!.claimNextJob({
        sessionId: session.id,
        workerId: 'recovery-worker',
        now: '2100-01-01T00:00:12.000Z',
        leaseMs: 10_000,
        kind: 'full',
      });
      expect(second).toMatchObject({
        id: job.id, status: 'processing', attempts: 2, leaseOwner: 'recovery-worker',
      });
      expect(second!.leaseToken).not.toBe(first!.leaseToken);

      await expect(repository!.completeJob({
        jobId: job.id,
        leaseToken: first!.leaseToken!,
        now: '2100-01-01T00:00:13.000Z',
        done: true,
        output: { worker: 'stale' },
      })).rejects.toThrow('lease is no longer valid');

      await repository!.completeJob({
        jobId: job.id,
        leaseToken: second!.leaseToken!,
        now: '2100-01-01T00:00:13.000Z',
        done: true,
        output: { worker: 'recovery' },
      });
      expect(await repository!.getJob(job.id)).toMatchObject({
        status: 'completed', attempts: 2, output: [{ worker: 'recovery' }],
      });
      expect(await repository!.getSession(session.id)).toMatchObject({ status: 'completed' });
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });

  it('fails a session when the final worker lease expires after maximum attempts', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const session = await repository!.createOrGetSession({ auditId, kind: 'full' });
      const job = await repository!.enqueueJob({
        id: randomUUID(), sessionId: session.id, payload: { cursor: 0 }, maxAttempts: 2,
      });

      const first = await repository!.claimNextJob({
        sessionId: session.id,
        workerId: 'first-worker',
        now: '2100-01-01T00:00:01.000Z',
        leaseMs: 10_000,
        kind: 'full',
      });
      expect(first).toMatchObject({ id: job.id, status: 'processing', attempts: 1 });

      const second = await repository!.claimNextJob({
        sessionId: session.id,
        workerId: 'recovery-worker',
        now: '2100-01-01T00:00:12.000Z',
        leaseMs: 10_000,
        kind: 'full',
      });
      expect(second).toMatchObject({ id: job.id, status: 'processing', attempts: 2 });

      const noMoreJobs = await repository!.claimNextJob({
        sessionId: session.id,
        workerId: 'final-worker',
        now: '2100-01-01T00:00:23.000Z',
        leaseMs: 10_000,
        kind: 'full',
      });
      expect(noMoreJobs).toBeNull();
      expect(await repository!.getJob(job.id)).toMatchObject({
        status: 'failed',
        attempts: 2,
        lastError: 'Worker lease expired after maximum attempts',
        leaseToken: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        completedAt: '2100-01-01T00:00:23.000Z',
      });
      expect(await repository!.getSession(session.id)).toMatchObject({
        status: 'failed',
        errorMessage: 'Crawl worker lease expired after maximum attempts',
        completedAt: '2100-01-01T00:00:23.000Z',
      });
      const parent = await sql!.unsafe<Array<{ status: string; completed_at: Date | string | null }>>(
        'SELECT status,completed_at FROM audits WHERE id=$1::uuid', [auditId],
      );
      expect(parent[0]?.status).toBe('failed');
      expect(parent[0]?.completed_at).not.toBeNull();
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });

  it('keeps a session running while other batches remain after lease exhaustion', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const session = await repository!.createOrGetSession({ auditId, kind: 'full' });
      const firstJob = await repository!.enqueueJob({
        id: randomUUID(), sessionId: session.id, payload: { cursor: 0 }, maxAttempts: 1,
        createdAt: '2100-01-01T00:00:00.000Z',
      });
      const secondJob = await repository!.enqueueJob({
        id: randomUUID(), sessionId: session.id, payload: { cursor: 1 },
        createdAt: '2100-01-01T00:00:00.001Z',
      });

      const first = await repository!.claimNextJob({
        sessionId: session.id,
        workerId: 'first-worker', now: '2100-01-01T00:00:01.000Z',
        leaseMs: 10_000, kind: 'full',
      });
      expect(first).toMatchObject({ id: firstJob.id, status: 'processing', attempts: 1 });

      const second = await repository!.claimNextJob({
        sessionId: session.id,
        workerId: 'second-worker', now: '2100-01-01T00:00:12.000Z',
        leaseMs: 10_000, kind: 'full',
      });
      expect(second).toMatchObject({ id: secondJob.id, status: 'processing', attempts: 1 });
      expect(await repository!.getJob(firstJob.id)).toMatchObject({
        status: 'failed', completedAt: '2100-01-01T00:00:12.000Z',
      });
      expect(await repository!.getSession(session.id)).toMatchObject({ status: 'running', completedAt: null });

      await repository!.completeJob({
        jobId: secondJob.id, leaseToken: second!.leaseToken!,
        now: '2100-01-01T00:00:13.000Z', done: true,
      });
      expect(await repository!.getSession(session.id)).toMatchObject({
        status: 'failed',
        errorMessage: 'One or more crawl batches failed',
        completedAt: '2100-01-01T00:00:13.000Z',
      });
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });

  it('upserts session page provenance and refuses cross-audit observations', async () => {
    const { projectId, auditId } = await createAudit();
    const other = await createAudit();
    try {
      const session = await repository!.createOrGetSession({ auditId, kind: 'full' });
      await repository!.upsertPage({
        auditId, sessionId: session.id, normalizedUrl: 'https://same.example/',
        requestedUrl: 'https://same.example/', depth: 2, queueStatus: 'queued',
        discoverySources: ['sitemap'],
      });
      await repository!.upsertPage({
        auditId, sessionId: session.id, normalizedUrl: 'https://same.example/',
        requestedUrl: 'https://same.example/', depth: 1, queueStatus: 'completed',
        discoverySources: ['internal_link'],
      });
      const rows = await sql!.unsafe(
        'SELECT depth,queue_status,discovery_sources FROM crawl_session_pages WHERE session_id=$1::uuid',
        [session.id],
      );
      expect(rows[0]).toMatchObject({ depth: 1, queue_status: 'completed' });
      expect(rows[0]?.discovery_sources).toHaveLength(2);
      expect(rows[0]?.discovery_sources).toEqual(expect.arrayContaining(['sitemap', 'internal_link']));
      const observationKey = 'other-audit-observation-' + randomUUID();
      await sql!.unsafe(
        `INSERT INTO page_observations
          (cache_key,audit_id,requested_url,fetch_policy,status,lease_token,lease_expires_at)
         VALUES ($1,$2::uuid,$3,'{}'::jsonb,'leased',$4::uuid,now()+interval '1 minute')`,
        [observationKey, other.auditId, 'https://foreign.example/', randomUUID()],
      );
      await expect(repository!.upsertPage({
        auditId, sessionId: session.id, normalizedUrl: 'https://same.example/foreign',
        requestedUrl: 'https://same.example/foreign', depth: 1, queueStatus: 'queued',
        observationCacheKey: observationKey,
      })).rejects.toThrow();
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id IN ($1::uuid,$2::uuid)', [projectId, other.projectId]);
    }
  });

  it('reuses batch 1 when initial session enqueue is retried with a new job ID', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const session = await repository!.createOrGetSession({ auditId, kind: 'full' });
      const first = await repository!.enqueueJob({
        id: randomUUID(), sessionId: session.id, payload: { cursor: 0 },
        initialOutput: { kind: 'initialization', marker: 'same' }, idempotentInitial: true,
      });
      const retry = await repository!.enqueueJob({
        id: randomUUID(), sessionId: session.id, payload: { cursor: 0 },
        initialOutput: { kind: 'initialization', marker: 'same' }, idempotentInitial: true,
      });
      expect(retry.id).toBe(first.id);
      expect(retry.batchNumber).toBe(1);
      const rows = await sql!.unsafe(
        'SELECT id,batch_number FROM crawl_session_jobs WHERE session_id=$1::uuid ORDER BY batch_number',
        [session.id],
      );
      expect(rows).toHaveLength(1);
      await expect(repository!.enqueueJob({
        id: randomUUID(), sessionId: session.id, payload: { cursor: 1 },
        initialOutput: { kind: 'initialization', marker: 'different' }, idempotentInitial: true,
      })).rejects.toThrow('already initialized with different input');
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });


  it('rolls back initial job creation when the transactional output projector fails', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const session = await repository!.createOrGetSession({ auditId, kind: 'express' });
      const failingRepository = new PostgresCrawlSessionRepository(sql!, async () => {
        throw new Error('projection failed');
      });
      await expect(failingRepository.enqueueJob({
        id: randomUUID(), sessionId: session.id, payload: { cursor: 0 },
        initialOutput: { kind: 'initialization' },
      })).rejects.toThrow('projection failed');

      const jobs = await sql!.unsafe(
        'SELECT id FROM crawl_session_jobs WHERE session_id=$1::uuid',
        [session.id],
      );
      const sessions = await sql!.unsafe(
        'SELECT status FROM audit_crawl_sessions WHERE id=$1::uuid',
        [session.id],
      );
      expect(jobs).toHaveLength(0);
      expect(sessions[0]?.status).toBe('queued');
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });


  it('lets Express and Full reference one audit-scoped HTTP observation', async () => {
    const { projectId, auditId } = await createAudit();
    const cacheKey = 'shared-observation-' + randomUUID();
    try {
      const express = await repository!.createOrGetSession({ auditId, kind: 'express' });
      const full = await repository!.createOrGetSession({ auditId, kind: 'full' });
      await sql!.unsafe(
        `INSERT INTO page_observations
          (cache_key,audit_id,requested_url,fetch_policy,status,response,completed_at)
         VALUES ($1,$2::uuid,$3,'{}'::jsonb,'ready','{"status":200,"html":"<title>Shared</title>"}'::jsonb,now())`,
        [cacheKey, auditId, 'https://shared.example/'],
      );

      for (const session of [express, full]) {
        await repository!.upsertPage({
          auditId, sessionId: session.id,
          normalizedUrl: 'https://shared.example/',
          requestedUrl: 'https://shared.example/',
          depth: 0, queueStatus: 'completed',
          discoverySources: ['start_url'],
          observationCacheKey: cacheKey,
        });
      }

      const references = await sql!.unsafe(
        `SELECT session_id,observation_cache_key
         FROM crawl_session_pages
         WHERE audit_id=$1::uuid AND normalized_url='https://shared.example/'
         ORDER BY session_id`,
        [auditId],
      );
      const observations = await sql!.unsafe(
        'SELECT cache_key FROM page_observations WHERE audit_id=$1::uuid AND cache_key=$2',
        [auditId, cacheKey],
      );
      expect(references).toHaveLength(2);
      expect(references.map((row) => row.observation_cache_key)).toEqual([cacheKey, cacheKey]);
      expect(observations).toHaveLength(1);
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });


  it('rolls back batch completion and continuation when output projection fails', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const session = await repository!.createOrGetSession({ auditId, kind: 'full' });
      const job = await repository!.enqueueJob({
        id: randomUUID(), sessionId: session.id, payload: { cursor: 0 },
        initialOutput: { kind: 'initialization', marker: 'persisted' },
      });
      const claimed = await repository!.claimNextJob({
        sessionId: session.id,
        workerId: 'projection-failure-worker',
        now: '2100-01-01T00:00:01.000Z',
        leaseMs: 60_000,
        kind: 'full',
      });
      expect(claimed).toMatchObject({ id: job.id, status: 'processing' });

      const failingRepository = new PostgresCrawlSessionRepository(sql!, async () => {
        throw new Error('batch projection failed');
      });
      await expect(failingRepository.completeJob({
        jobId: job.id,
        leaseToken: claimed!.leaseToken!,
        now: '2100-01-01T00:00:02.000Z',
        done: false,
        output: { kind: 'batch', marker: 'must-not-commit' },
        nextJob: { id: randomUUID(), payload: { cursor: 1 } },
      })).rejects.toThrow('batch projection failed');

      const persistedJob = await repository!.getJob(job.id);
      const rows = await sql!.unsafe(
        'SELECT batch_number,status FROM crawl_session_jobs WHERE session_id=$1::uuid ORDER BY batch_number',
        [session.id],
      );
      expect(persistedJob).toMatchObject({ status: 'processing', output: [{ kind: 'initialization', marker: 'persisted' }] });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ batch_number: 1, status: 'processing' });
      expect(await repository!.getOutputHistory(session.id)).toEqual([
        { kind: 'initialization', marker: 'persisted' },
      ]);
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });


  it('keeps Express failure provisional and completes the parent only after the Full report exists', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const express = await repository!.createOrGetSession({ auditId, kind: 'express' });
      const full = await repository!.createOrGetSession({ auditId, kind: 'full' });
      const now = '2026-12-21T12:00:00.000Z';

      await sql!.unsafe(
        "UPDATE audit_crawl_sessions SET status='failed',completed_at=$1::timestamptz WHERE id=$2::uuid",
        [now, express.id],
      );
      await repository!.reconcileAuditLifecycle(auditId, now);
      let audit = await sql!.unsafe<Array<{ status: string; completed_at: Date | string | null }>>(
        'SELECT status::text AS status,completed_at FROM audits WHERE id=$1::uuid', [auditId],
      );
      expect(audit[0]?.status).toBe('running');

      await sql!.unsafe(
        "UPDATE audit_crawl_sessions SET status='completed',completed_at=$1::timestamptz WHERE id=$2::uuid",
        [now, full.id],
      );
      await repository!.reconcileAuditLifecycle(auditId, now);
      audit = await sql!.unsafe<Array<{ status: string; completed_at: Date | string | null }>>(
        'SELECT status::text AS status,completed_at FROM audits WHERE id=$1::uuid', [auditId],
      );
      expect(audit[0]?.status).toBe('running');

      await sql!.unsafe(
        `INSERT INTO audit_reports (audit_id,schema_version,report,generated_at)
         VALUES ($1::uuid,'1','{}'::jsonb,$2::timestamptz)`,
        [auditId, now],
      );
      await repository!.reconcileAuditLifecycle(auditId, now);
      audit = await sql!.unsafe<Array<{ status: string; completed_at: Date | string | null }>>(
        'SELECT status::text AS status,completed_at FROM audits WHERE id=$1::uuid', [auditId],
      );
      expect(audit[0]?.status).toBe('completed');
      expect(audit[0]?.completed_at).not.toBeNull();
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });

});
