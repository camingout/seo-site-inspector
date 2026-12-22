import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { PostgresCrawlSessionRepository } from './crawl-session-repository.js';

const sql = process.env.DATABASE_URL ? postgres(process.env.DATABASE_URL, { max: 8 }) : null;

async function createAudit() {
  if (!sql) throw new Error('DATABASE_URL is required');
  const projectId = randomUUID();
  const auditId = randomUUID();
  await sql.unsafe('INSERT INTO projects (id,name,domain) VALUES ($1::uuid,$2,$3)', [
    projectId, 'crawl-session-recovery-test', projectId + '.example',
  ]);
  await sql.unsafe('INSERT INTO audits (id,project_id,start_url) VALUES ($1::uuid,$2::uuid,$3)', [
    auditId, projectId, 'https://' + projectId + '.example/',
  ]);
  return { projectId, auditId };
}

describe.skipIf(!sql)('PostgreSQL crawl session lease recovery', () => {
  afterAll(async () => { if (sql) await sql.end(); });

  it('reclaims an expired worker lease without duplicating the batch and rejects stale completion', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const repository = new PostgresCrawlSessionRepository(sql!);
      const initialOutput = { page: 'https://lease-recovery.example/' };
      const initialized = await repository.enqueueInitialSessionJob({
        auditId,
        kind: 'full',
        jobId: randomUUID(),
        payload: { cursor: 'homepage' },
        initialOutput,
        maxAttempts: 3,
        createdAt: '2026-01-01T00:00:00.000Z',
      });

      const firstClaim = await repository.claimNextJob({
        sessionId: initialized.session.id,
        workerId: 'worker-before-crash',
        now: '2026-01-01T00:00:01.000Z',
        leaseMs: 1_000,
        kind: 'full',
      });
      expect(firstClaim).toMatchObject({
        id: initialized.job.id,
        status: 'processing',
        attempts: 1,
        leaseOwner: 'worker-before-crash',
      });
      const staleLeaseToken = firstClaim!.leaseToken!;

      // Simulate a worker process disappearing after claim but before commit.
      await sql!.unsafe(
        'UPDATE crawl_session_jobs SET lease_expires_at=$1::timestamptz WHERE id=$2::uuid',
        ['2026-01-01T00:00:01.500Z', initialized.job.id],
      );

      const recoveredClaim = await repository.claimNextJob({
        sessionId: initialized.session.id,
        workerId: 'worker-after-restart',
        now: '2026-01-01T00:00:02.000Z',
        leaseMs: 1_000,
        kind: 'full',
      });
      expect(recoveredClaim).toMatchObject({
        id: initialized.job.id,
        sessionId: initialized.session.id,
        status: 'processing',
        attempts: 2,
        leaseOwner: 'worker-after-restart',
      });
      expect(recoveredClaim?.leaseToken).not.toBe(staleLeaseToken);

      await expect(repository.renewJobLease({
        jobId: initialized.job.id,
        leaseToken: staleLeaseToken,
        workerId: 'worker-before-crash',
        now: '2026-01-01T00:00:02.100Z',
        leaseMs: 1_000,
      })).rejects.toThrow('lease is no longer valid');

      await expect(repository.completeJob({
        jobId: initialized.job.id,
        leaseToken: staleLeaseToken,
        now: '2026-01-01T00:00:02.100Z',
        done: true,
        output: { staleWorker: true },
      })).rejects.toThrow('lease is no longer valid');

      const renewed = await repository.renewJobLease({
        jobId: initialized.job.id,
        leaseToken: recoveredClaim!.leaseToken!,
        workerId: 'worker-after-restart',
        now: '2026-01-01T00:00:02.100Z',
        leaseMs: 2_000,
      });
      expect(renewed.leaseExpiresAt).toBe('2026-01-01T00:00:04.100Z');

      const competingClaimAfterRenewal = await repository.claimNextJob({
        sessionId: initialized.session.id,
        workerId: 'worker-third',
        now: '2026-01-01T00:00:03.000Z',
        leaseMs: 1_000,
        kind: 'full',
      });
      expect(competingClaimAfterRenewal).toBeNull();

      const completed = await repository.completeJob({
        jobId: initialized.job.id,
        leaseToken: recoveredClaim!.leaseToken!,
        now: '2026-01-01T00:00:02.200Z',
        done: true,
        output: { recoveredWorker: true },
      });
      expect(completed).toMatchObject({
        id: initialized.job.id,
        status: 'completed',
        attempts: 2,
        leaseToken: null,
        leaseOwner: null,
        leaseExpiresAt: null,
      });
      expect(completed.output).toEqual([
        initialOutput,
        { recoveredWorker: true },
      ]);
      expect(await repository.getOutputHistory(initialized.session.id)).toEqual([
        initialOutput,
        { recoveredWorker: true },
      ]);

      const persisted = await sql!.unsafe<Array<{
        job_count: number;
        retry_count: number;
        job_status: string;
        session_status: string;
      }>>(
        `SELECT
          (SELECT count(*)::int FROM crawl_session_jobs WHERE session_id=$1::uuid) AS job_count,
          j.retry_count,
          j.status::text AS job_status,
          s.status::text AS session_status
         FROM crawl_session_jobs j
         JOIN audit_crawl_sessions s ON s.id=j.session_id
         WHERE j.id=$2::uuid`,
        [initialized.session.id, initialized.job.id],
      );
      expect(persisted[0]).toEqual({
        job_count: 1,
        retry_count: 2,
        job_status: 'completed',
        session_status: 'completed',
      });
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });

  it('lets Full work for another audit proceed while Express is still pending', async () => {
    const first = await createAudit();
    const second = await createAudit();
    try {
      const repository = new PostgresCrawlSessionRepository(sql!);
      const express = await repository.createOrGetSession({ auditId: first.auditId, kind: 'express' });
      const blockedFull = await repository.createOrGetSession({ auditId: first.auditId, kind: 'full' });
      const availableFull = await repository.createOrGetSession({ auditId: second.auditId, kind: 'full' });

      const expressJob = await repository.enqueueJob({
        id: randomUUID(), sessionId: express.id, payload: { cursor: 0 },
      });
      const blockedFullJob = await repository.enqueueJob({
        id: randomUUID(), sessionId: blockedFull.id, payload: { cursor: 0 },
      });
      const availableFullJob = await repository.enqueueJob({
        id: randomUUID(), sessionId: availableFull.id, payload: { cursor: 0 },
      });
      const now = Date.now();

      const claimedOtherAudit = await repository.claimNextJob({
        workerId: 'full-worker',
        now: new Date(now + 1_000).toISOString(),
        leaseMs: 10_000,
        kind: 'full',
      });
      expect(claimedOtherAudit).toMatchObject({
        id: availableFullJob.id,
        sessionId: availableFull.id,
      });

      const claimedExpress = await repository.claimNextJob({
        sessionId: express.id,
        workerId: 'express-worker',
        now: new Date(now + 2_000).toISOString(),
        leaseMs: 10_000,
        kind: 'express',
      });
      expect(claimedExpress).toMatchObject({ id: expressJob.id });
      await repository.completeJob({
        jobId: expressJob.id,
        leaseToken: claimedExpress!.leaseToken!,
        now: new Date(now + 3_000).toISOString(),
        done: true,
      });
      const waitingForProvisionalReport = await repository.claimNextJob({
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
        [first.auditId, express.id, JSON.stringify({ schemaVersion: '1.0' }), new Date(now + 3_000).toISOString()],
      );

      const claimedMatchingFull = await repository.claimNextJob({
        sessionId: blockedFull.id,
        workerId: 'full-worker',
        now: new Date(now + 4_000).toISOString(),
        leaseMs: 10_000,
        kind: 'full',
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

  it('does not expire leases outside a session-scoped claim', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const repository = new PostgresCrawlSessionRepository(sql!);
      const full = await repository.createOrGetSession({ auditId, kind: 'full' });
      const job = await repository.enqueueJob({
        id: randomUUID(), sessionId: full.id, payload: { cursor: 'full-only' }, maxAttempts: 1,
        createdAt: '2026-01-03T00:00:00.000Z',
      });
      const claimed = await repository.claimNextJob({
        sessionId: full.id, kind: 'full', workerId: 'full-worker',
        now: '2026-01-03T00:00:01.000Z', leaseMs: 1_000,
      });
      expect(claimed).toMatchObject({ id: job.id, status: 'processing', attempts: 1 });

      const express = await repository.createOrGetSession({ auditId, kind: 'express' });
      // An Express poll must not sweep the Full lease, even with a far-ahead test clock.
      const expressClaim = await repository.claimNextJob({
        sessionId: express.id, kind: 'express', workerId: 'express-worker',
        now: '2100-01-03T00:00:00.000Z', leaseMs: 1_000,
      });
      expect(expressClaim).toBeNull();
      expect(await repository.getJob(job.id)).toMatchObject({
        status: 'processing', leaseOwner: 'full-worker', attempts: 1,
      });
      expect(await repository.getSession(full.id)).toMatchObject({ status: 'running' });
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });

  it('honors retry availability and fails the session after the final attempt', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const repository = new PostgresCrawlSessionRepository(sql!);
      const initialized = await repository.enqueueInitialSessionJob({
        auditId,
        kind: 'full',
        jobId: randomUUID(),
        payload: { cursor: 'retry-test' },
        initialOutput: { page: 'https://retry-test.example/' },
        maxAttempts: 2,
        createdAt: '2026-01-02T00:00:00.000Z',
      });

      const firstClaim = await repository.claimNextJob({
        sessionId: initialized.session.id,
        workerId: 'worker-retry-first',
        now: '2026-01-02T00:00:01.000Z',
        leaseMs: 10_000,
        kind: 'full',
      });
      expect(firstClaim?.attempts).toBe(1);

      const requeued = await repository.failJob({
        jobId: initialized.job.id,
        leaseToken: firstClaim!.leaseToken!,
        now: '2026-01-02T00:00:01.100Z',
        error: 'Temporary upstream failure',
        retryAt: '2026-01-02T00:00:05.000Z',
      });
      expect(requeued).toMatchObject({
        status: 'queued',
        attempts: 1,
        availableAt: '2026-01-02T00:00:05.000Z',
        leaseToken: null,
      });

      const tooEarly = await repository.claimNextJob({
        sessionId: initialized.session.id,
        workerId: 'worker-retry-early',
        now: '2026-01-02T00:00:04.999Z',
        leaseMs: 10_000,
        kind: 'full',
      });
      expect(tooEarly).toBeNull();

      const secondClaim = await repository.claimNextJob({
        sessionId: initialized.session.id,
        workerId: 'worker-retry-second',
        now: '2026-01-02T00:00:05.000Z',
        leaseMs: 10_000,
        kind: 'full',
      });
      expect(secondClaim).toMatchObject({
        id: initialized.job.id,
        status: 'processing',
        attempts: 2,
        leaseOwner: 'worker-retry-second',
      });

      const persistedLease = await sql!.unsafe<Array<{
        status: string;
        lease_token: string | null;
        lease_owner: string | null;
        lease_expires_at: Date | string | null;
        retry_count: number;
        max_attempts: number;
      }>>(
        `SELECT status::text AS status,lease_token,lease_owner,lease_expires_at,retry_count,max_attempts
         FROM crawl_session_jobs WHERE id=$1::uuid`,
        [initialized.job.id],
      );
      expect(secondClaim?.leaseExpiresAt).toBe('2026-01-02T00:00:15.000Z');
      expect(persistedLease[0]).toMatchObject({
        status: 'processing',
        lease_token: secondClaim!.leaseToken,
        lease_owner: 'worker-retry-second',
        retry_count: 2,
        max_attempts: 2,
      });
      expect(new Date(persistedLease[0]!.lease_expires_at!).toISOString())
        .toBe('2026-01-02T00:00:15.000Z');

      const failed = await repository.failJob({
        jobId: initialized.job.id,
        leaseToken: secondClaim!.leaseToken!,
        now: '2026-01-02T00:00:05.100Z',
        error: 'Retry limit reached',
      });
      expect(failed).toMatchObject({
        status: 'failed',
        attempts: 2,
        leaseToken: null,
      });

      expect(await repository.getSession(initialized.session.id)).toMatchObject({
        status: 'failed',
        errorMessage: 'Retry limit reached',
      });
      const audit = await sql!.unsafe<Array<{ status: string }>>(
        'SELECT status::text AS status FROM audits WHERE id=$1::uuid',
        [auditId],
      );
      expect(audit[0]?.status).toBe('failed');
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });

});
