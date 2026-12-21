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
    projectId, 'crawl-session-initialization-test', projectId + '.example',
  ]);
  await sql.unsafe('INSERT INTO audits (id,project_id,start_url) VALUES ($1::uuid,$2::uuid,$3)', [
    auditId, projectId, 'https://' + projectId + '.example/',
  ]);
  return { projectId, auditId };
}

describe.skipIf(!sql)('atomic crawl session initialization', () => {
  afterAll(async () => { if (sql) await sql.end(); });

  it('persists the session, first job, and initial projection in one transaction', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const repository = new PostgresCrawlSessionRepository(sql!, async (tx, scopedAuditId, sessionId, output) => {
        const item = output as { url: string };
        await tx.unsafe(
          `INSERT INTO crawl_session_pages
            (audit_id,session_id,normalized_url,requested_url,depth,queue_status,discovery_sources)
           VALUES ($1::uuid,$2::uuid,$3,$3,0,'queued','["start_url"]'::jsonb)`,
          [scopedAuditId, sessionId, item.url],
        );
      });
      const initialOutput = { url: 'https://atomic.example/' };
      const result = await repository.enqueueInitialSessionJob({
        auditId, kind: 'full', jobId: randomUUID(),
        payload: { pageLimit: 500 }, initialOutput,
      });

      expect(result.session).toMatchObject({ auditId, kind: 'full', status: 'running' });
      expect(result.job).toMatchObject({
        sessionId: result.session.id, batchNumber: 1, status: 'queued',
        output: [initialOutput],
      });
      const projection = await sql!.unsafe(
        'SELECT normalized_url FROM crawl_session_pages WHERE audit_id=$1::uuid AND session_id=$2::uuid',
        [auditId, result.session.id],
      );
      expect(projection).toEqual([{ normalized_url: initialOutput.url }]);
      expect(await repository.getOutputHistory(result.session.id)).toEqual([initialOutput]);
      const parent = await sql!.unsafe(
        'SELECT status FROM audits WHERE id=$1::uuid', [auditId],
      );
      expect(parent[0]?.status).toBe('running');
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });

  it('rolls back the new session, first job, projection, and parent status if projection fails', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const repository = new PostgresCrawlSessionRepository(sql!, async () => {
        throw new Error('initial projection failed');
      });
      await expect(repository.enqueueInitialSessionJob({
        auditId, kind: 'express', jobId: randomUUID(),
        payload: { pageLimit: 25 }, initialOutput: { marker: 'must-rollback' },
      })).rejects.toThrow('initial projection failed');

      const sessions = await sql!.unsafe(
        'SELECT id FROM audit_crawl_sessions WHERE audit_id=$1::uuid', [auditId],
      );
      const jobs = await sql!.unsafe(
        `SELECT j.id FROM crawl_session_jobs j
         JOIN audit_crawl_sessions s ON s.id=j.session_id WHERE s.audit_id=$1::uuid`,
        [auditId],
      );
      const parent = await sql!.unsafe(
        'SELECT status FROM audits WHERE id=$1::uuid', [auditId],
      );
      expect(sessions).toHaveLength(0);
      expect(jobs).toHaveLength(0);
      expect(parent[0]?.status).toBe('queued');
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });

  it('reuses an identical initial enqueue and rejects a conflicting retry', async () => {
    const { projectId, auditId } = await createAudit();
    try {
      const repository = new PostgresCrawlSessionRepository(sql!, async (tx, scopedAuditId, sessionId, output) => {
        const item = output as { url: string };
        await tx.unsafe(
          `INSERT INTO crawl_session_pages
            (audit_id,session_id,normalized_url,requested_url,depth,queue_status,discovery_sources)
           VALUES ($1::uuid,$2::uuid,$3,$3,0,'queued','["start_url"]'::jsonb)`,
          [scopedAuditId, sessionId, item.url],
        );
      });
      const input = {
        auditId, kind: 'express' as const, payload: { pageLimit: 25 },
        initialOutput: { url: 'https://retry.example/' },
      };
      const first = await repository.enqueueInitialSessionJob({ ...input, jobId: randomUUID() });
      const retry = await repository.enqueueInitialSessionJob({ ...input, jobId: randomUUID() });

      expect(retry.session.id).toBe(first.session.id);
      expect(retry.job.id).toBe(first.job.id);
      expect(retry.job.batchNumber).toBe(1);
      await expect(repository.enqueueInitialSessionJob({
        ...input, jobId: randomUUID(), payload: { pageLimit: 10 },
      })).rejects.toThrow('already initialized with different input');

      const jobs = await sql!.unsafe(
        'SELECT id,batch_number FROM crawl_session_jobs WHERE session_id=$1::uuid',
        [first.session.id],
      );
      const pages = await sql!.unsafe(
        'SELECT normalized_url FROM crawl_session_pages WHERE session_id=$1::uuid',
        [first.session.id],
      );
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({ id: first.job.id, batch_number: 1 });
      expect(pages).toEqual([{ normalized_url: input.initialOutput.url }]);
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });
});
