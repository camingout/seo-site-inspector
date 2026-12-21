import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPostgresClient } from '@seo-inspector/database';
import type { Sql } from 'postgres';
import { PostgresCrawlSessionFinalizer } from './postgres-crawl-session-finalizer.js';
import { PostgresAuditFinalizer } from './postgres-audit-finalizer.js';

const databaseUrl = process.env.DATABASE_URL;
const sql = databaseUrl ? createPostgresClient(databaseUrl) : null;
const finalizer = sql ? new PostgresCrawlSessionFinalizer(sql) : null;
const projectId = '12000000-0000-4000-8000-000000000001';
const auditId = '22000000-0000-4000-8000-000000000001';
const sessionId = '32000000-0000-4000-8000-000000000001';
const jobId = '42000000-0000-4000-8000-000000000001';
const fullSessionId = '32000000-0000-4000-8000-000000000002';
const fullJobId = '42000000-0000-4000-8000-000000000002';
const startedAt = '2026-12-21T00:00:00.000Z';
const generatedAt = '2026-12-21T00:05:00.000Z';

const state = {
  version: 1,
  options: {
    startUrl: 'https://express-finalizer.example/', mode: 'combined', includeSubdomains: false,
    maxPages: 25, concurrency: 2, timeoutMs: 15_000, maxHtmlBytes: 1024 * 1024,
    maxDepth: 1, maxRedirects: 3, userAgent: 'SEO-Site-Inspector',
  },
  robots: { status: 'not_found' },
  sitemap: null,
  pages: [],
  queueSnapshot: {
    version: 1,
    items: [{
      url: 'https://express-finalizer.example/', depth: 0, status: 'skipped',
      skipReason: 'Blocked by robots policy', sources: ['start_url'],
      discoveredAt: 1, updatedAt: 1, attempts: 0,
    }],
  },
  crawlBlockedReason: null,
  auditScope: {
    kind: 'express', reason: 'robots_missing_and_sitemap_missing',
    maxPages: 25, maxDepth: 1,
    selectionStrategy: 'homepage_then_first_unique_in_scope_links_in_document_order',
    message: 'Express audit scope fixture',
  },
};

describe('PostgresCrawlSessionFinalizer', () => {
  beforeAll(async () => {
    if (!sql) return;
    await sql.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    await sql.unsafe('INSERT INTO projects (id,name,domain) VALUES ($1::uuid,$2,$3)', [
      projectId, 'Express finalizer integration', 'express-finalizer.example',
    ]);
  });

  beforeEach(async () => {
    if (!sql) return;
    await sql.unsafe('DELETE FROM audits WHERE id=$1::uuid', [auditId]);
    await sql.unsafe(
      `INSERT INTO audits (id,project_id,start_url,status,started_at)
       VALUES ($1::uuid,$2::uuid,$3,'running',$4::timestamptz)`,
      [auditId, projectId, 'https://express-finalizer.example/', startedAt],
    );
    await sql.unsafe(
      `INSERT INTO audit_crawl_sessions
       (id,audit_id,kind,status,configuration,started_at,completed_at)
       VALUES ($1::uuid,$2::uuid,'express','completed','{}'::jsonb,$3::timestamptz,$4::timestamptz)`,
      [sessionId, auditId, startedAt, generatedAt],
    );
    await sql.unsafe(
      `INSERT INTO crawl_session_jobs
       (id,session_id,batch_number,status,payload,output,available_at,created_at,updated_at,completed_at)
       VALUES ($1::uuid,$2::uuid,1,'completed','{}'::jsonb,$3::jsonb,$4::timestamptz,$4::timestamptz,$4::timestamptz,$4::timestamptz)`,
      [jobId, sessionId, JSON.stringify([{ kind: 'initialization', state }]), startedAt],
    );
  });

  afterAll(async () => {
    if (!sql) return;
    await sql.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    await sql.end();
  });

  it.skipIf(!finalizer)('persists one provisional report without creating Full Audit checks or score', async () => {
    const report = await finalizer!.finalizeExpress(auditId, generatedAt);
    const replay = await finalizer!.finalizeExpress(auditId, '2026-12-21T00:06:00.000Z');
    expect(replay).toEqual(report);
    expect(report.audit).toMatchObject({
      id: auditId, siteUrl: 'https://express-finalizer.example/', totalPages: 1, skippedUrls: 1,
    });
    const rows = await sql!.unsafe(
      `SELECT a.status,
        (SELECT count(*)::int FROM audit_provisional_reports WHERE audit_id=a.id) AS provisional_reports,
        (SELECT count(*)::int FROM audit_reports WHERE audit_id=a.id) AS final_reports,
        (SELECT count(*)::int FROM check_runs WHERE audit_id=a.id) AS check_runs,
        (SELECT count(*)::int FROM health_scores WHERE audit_id=a.id) AS health_scores
       FROM audits a WHERE a.id=$1::uuid`,
      [auditId],
    );
    expect(rows[0]).toEqual({
      status: 'running', provisional_reports: 1, final_reports: 0, check_runs: 0, health_scores: 0,
    });
  });

  it.skipIf(!sql)('finalizes Full Audit from its independent session history and persists checks and score', async () => {
    const fullFinalizer = new PostgresAuditFinalizer(sql!);
    const fullState = {
      ...state,
      options: { ...state.options, maxPages: 500, maxDepth: 5 },
      auditScope: undefined,
    };
    await sql!.unsafe(
      `INSERT INTO audit_crawl_sessions
       (id,audit_id,kind,status,configuration,started_at,completed_at)
       VALUES ($1::uuid,$2::uuid,'full','completed','{}'::jsonb,$3::timestamptz,$4::timestamptz)`,
      [fullSessionId, auditId, startedAt, generatedAt],
    );
    await sql!.unsafe(
      `INSERT INTO crawl_session_jobs
       (id,session_id,batch_number,status,payload,output,available_at,created_at,updated_at,completed_at)
       VALUES ($1::uuid,$2::uuid,1,'completed','{}'::jsonb,$3::jsonb,$4::timestamptz,$4::timestamptz,$4::timestamptz,$4::timestamptz)`,
      [fullJobId, fullSessionId, JSON.stringify([{ kind: 'initialization', state: fullState }]), startedAt],
    );

    const report = await fullFinalizer.finalizeFullSession(auditId, fullSessionId, generatedAt);
    const replay = await fullFinalizer.finalizeFullSession(auditId, fullSessionId, generatedAt);
    expect(replay).toEqual(report);
    expect(report.audit).toMatchObject({
      id: auditId, siteUrl: 'https://express-finalizer.example/', totalPages: 1, skippedUrls: 1,
    });
    const rows = await sql!.unsafe(
      `SELECT a.status,
        (SELECT count(*)::int FROM audit_reports WHERE audit_id=a.id) AS final_reports,
        (SELECT count(*)::int FROM check_runs WHERE audit_id=a.id) AS check_runs,
        (SELECT count(*)::int FROM health_scores WHERE audit_id=a.id) AS health_scores
       FROM audits a WHERE a.id=$1::uuid`,
      [auditId],
    );
    expect(rows[0]).toEqual({
      status: 'completed', final_reports: 1, check_runs: 1, health_scores: 1,
    });
  });


  it.skipIf(!sql)('keeps the final Full report authoritative when Express finalization is replayed late', async () => {
    const fullFinalizer = new PostgresAuditFinalizer(sql!);
    const fullState = {
      ...state,
      options: { ...state.options, maxPages: 500, maxDepth: 5 },
      auditScope: undefined,
    };
    await sql!.unsafe(
      `INSERT INTO audit_crawl_sessions
       (id,audit_id,kind,status,configuration,started_at,completed_at)
       VALUES ($1::uuid,$2::uuid,'full','completed','{}'::jsonb,$3::timestamptz,$4::timestamptz)`,
      [fullSessionId, auditId, startedAt, generatedAt],
    );
    await sql!.unsafe(
      `INSERT INTO crawl_session_jobs
       (id,session_id,batch_number,status,payload,output,available_at,created_at,updated_at,completed_at)
       VALUES ($1::uuid,$2::uuid,1,'completed','{}'::jsonb,$3::jsonb,$4::timestamptz,$4::timestamptz,$4::timestamptz,$4::timestamptz)`,
      [fullJobId, fullSessionId, JSON.stringify([{ kind: 'initialization', state: fullState }]), startedAt],
    );

    const provisional = await finalizer!.finalizeExpress(auditId, generatedAt);
    const running = await sql!.unsafe('SELECT status FROM audits WHERE id=$1::uuid', [auditId]);
    expect(running[0]?.status).toBe('running');

    const fullReport = await fullFinalizer.finalizeFullSession(auditId, fullSessionId, generatedAt);
    expect(fullReport).not.toEqual(provisional);

    // Simulate an Express finalization retry arriving after Full has committed.
    const lateProvisional = await finalizer!.finalizeExpress(auditId, '2026-12-21T00:07:00.000Z');
    expect(lateProvisional).toEqual(provisional);

    const rows = await sql!.unsafe(
      `SELECT a.status,
        (SELECT count(*)::int FROM audit_provisional_reports WHERE audit_id=a.id) AS provisional_reports,
        (SELECT count(*)::int FROM audit_reports WHERE audit_id=a.id) AS final_reports,
        (SELECT report FROM audit_reports WHERE audit_id=a.id) AS final_report,
        (SELECT report FROM audit_provisional_reports WHERE audit_id=a.id) AS provisional_report
       FROM audits a WHERE a.id=$1::uuid`,
      [auditId],
    );
    expect(rows[0]?.status).toBe('completed');
    expect(rows[0]?.provisional_reports).toBe(1);
    expect(rows[0]?.final_reports).toBe(1);
    const persistedFinalReport = typeof rows[0]?.final_report === 'string'
      ? JSON.parse(rows[0].final_report)
      : rows[0]?.final_report;
    const persistedProvisionalReport = typeof rows[0]?.provisional_report === 'string'
      ? JSON.parse(rows[0].provisional_report)
      : rows[0]?.provisional_report;
    expect(persistedFinalReport).toEqual(fullReport);
    expect(persistedProvisionalReport).toEqual(provisional);
  });

  it.skipIf(!finalizer)('refuses to finalize an Express session before all jobs complete', async () => {
    await sql!.unsafe("UPDATE crawl_session_jobs SET status='queued',completed_at=NULL WHERE id=$1::uuid", [jobId]);
    await expect(finalizer!.finalizeExpress(auditId, generatedAt)).rejects.toThrow(
      'contiguous completed batches',
    );
    const rows = await sql!.unsafe(
      'SELECT count(*)::int AS count FROM audit_provisional_reports WHERE audit_id=$1::uuid',
      [auditId],
    );
    expect(rows[0]?.count).toBe(0);
  });
});
