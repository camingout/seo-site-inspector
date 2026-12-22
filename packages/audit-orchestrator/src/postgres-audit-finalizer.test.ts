import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPostgresClient } from '@seo-inspector/database';
import type { Sql } from 'postgres';
import { PostgresAuditFinalizer } from './postgres-audit-finalizer.js';

const databaseUrl = process.env.DATABASE_URL;
const sql = databaseUrl ? createPostgresClient(databaseUrl) : null;
const finalizer = sql ? new PostgresAuditFinalizer(sql, async ({ generatedAt }) => ({
  generatedAt,
  signals: [
    { kind: 'google_presence', status: 'inconclusive', checkedAt: generatedAt, source: 'test', note: null, checkedUrlCount: null, indexedUrlCount: null, evidenceUrls: [], inspections: [] },
    { kind: 'domain_registration', status: 'inconclusive', checkedAt: generatedAt, source: 'test', note: null, registered: null, registrationAt: null, expirationAt: null, registrar: null },
    { kind: 'sitemap_freshness', status: 'inconclusive', checkedAt: generatedAt, source: 'test', note: null, documentCount: null, totalUrlCount: null, validLastmodCount: null, newestLastmodAt: null, oldestLastmodAt: null, fetchedAt: null },
  ],
  insights: [],
})) : null;
const projectId = '11000000-0000-4000-8000-000000000001';
const auditId = '21000000-0000-4000-8000-000000000001';
const jobId = '31000000-0000-4000-8000-000000000001';
const startedAt = '2026-12-19T00:00:00.000Z';
const generatedAt = '2026-12-19T00:05:00.000Z';

const state = {
  version: 1,
  options: {
    startUrl: 'https://finalizer.example/', mode: 'combined', includeSubdomains: false,
    maxPages: 100, concurrency: 2, timeoutMs: 15_000, maxHtmlBytes: 1024 * 1024,
    maxDepth: 5, maxRedirects: 3, userAgent: 'SEO-Site-Inspector',
  },
  robots: { status: 'not_found' },
  sitemap: null,
  pages: [],
  queueSnapshot: {
    version: 1,
    items: [{
      url: 'https://finalizer.example/', depth: 0, status: 'skipped',
      skipReason: 'Blocked by robots policy', sources: ['start_url'],
      discoveredAt: 1, updatedAt: 1, attempts: 0,
    }],
  },
  crawlBlockedReason: null,
};

describe('PostgresAuditFinalizer', () => {
  beforeAll(async () => {
    if (!sql) return;
    await sql.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    await sql.unsafe('INSERT INTO projects (id,name,domain) VALUES ($1::uuid,$2,$3)', [
      projectId, 'Finalizer integration', 'finalizer.example',
    ]);
  });

  beforeEach(async () => {
    if (!sql) return;
    await sql.unsafe('DELETE FROM audits WHERE id=$1::uuid', [auditId]);
    await sql.unsafe(
      `INSERT INTO audits (id,project_id,start_url,status,started_at)
       VALUES ($1::uuid,$2::uuid,$3,'running',$4::timestamptz)`,
      [auditId, projectId, 'https://finalizer.example/', startedAt],
    );
    await sql.unsafe(
      `INSERT INTO crawl_jobs
       (id,audit_id,batch_number,status,payload,output,available_at,created_at,updated_at,completed_at)
       VALUES ($1::uuid,$2::uuid,1,'completed','{}'::jsonb,$3::jsonb,$4::timestamptz,$4::timestamptz,$4::timestamptz,$4::timestamptz)`,
      [jobId, auditId, JSON.stringify([{ kind: 'initialization', state }]), startedAt],
    );
  });

  afterAll(async () => {
    if (!sql) return;
    await sql.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    await sql.end();
  });

  it.skipIf(!finalizer)('persists a complete report atomically and returns it on repeated finalization', async () => {
    const report = await finalizer!.finalize(auditId, generatedAt);
    const replay = await finalizer!.finalize(auditId, '2026-12-19T00:06:00.000Z');
    expect(replay).toEqual(report);
    expect(report.siteDiagnostics).toMatchObject({
      generatedAt,
      signals: expect.arrayContaining([
        expect.objectContaining({ kind: 'google_presence', status: 'inconclusive' }),
        expect.objectContaining({ kind: 'domain_registration', status: 'inconclusive' }),
        expect.objectContaining({ kind: 'sitemap_freshness', status: 'inconclusive' }),
      ]),
    });
    expect(report.audit).toMatchObject({
      id: auditId, siteUrl: 'https://finalizer.example/', totalPages: 1, skippedUrls: 1,
    });
    const rows = await sql!.unsafe(
      `SELECT a.status,
        (SELECT count(*)::int FROM check_runs WHERE audit_id=a.id) AS check_runs,
        (SELECT count(*)::int FROM health_scores WHERE audit_id=a.id) AS health_scores,
        (SELECT count(*)::int FROM module_scores m JOIN health_scores h ON h.id=m.health_score_id WHERE h.audit_id=a.id) AS module_scores,
        (SELECT count(*)::int FROM audit_reports WHERE audit_id=a.id) AS reports
       FROM audits a WHERE a.id=$1::uuid`,
      [auditId],
    );
    expect(rows[0]).toEqual({
      status: 'completed', check_runs: 1, health_scores: 1, module_scores: 11, reports: 1,
    });
    const siteChecks = await sql!.unsafe<Array<{ url_id: string | null }>>(
      "SELECT url_id FROM check_results WHERE audit_id=$1::uuid AND scope='site'",
      [auditId],
    );
    expect(siteChecks.length).toBeGreaterThan(0);
    expect(siteChecks.every((check) => check.url_id === null)).toBe(true);
  });

  it.skipIf(!finalizer)('finalizes ready audits discovered by a later worker invocation', async () => {
    const reports = await finalizer!.finalizeReadyAudits(generatedAt);
    expect(reports).toHaveLength(1);
    expect(reports[0]?.audit.id).toBe(auditId);
  });

  it.skipIf(!finalizer)('rejects finalization while any crawl job remains incomplete', async () => {
    await sql!.unsafe("UPDATE crawl_jobs SET status='queued',completed_at=NULL WHERE id=$1::uuid", [jobId]);
    await expect(finalizer!.finalize(auditId, generatedAt)).rejects.toThrow(
      'every crawl job is completed',
    );
    expect(await finalizer!.finalizeReadyAudits(generatedAt)).toEqual([]);
    const rows = await sql!.unsafe('SELECT status FROM audits WHERE id=$1::uuid', [auditId]);
    expect(rows[0]?.status).toBe('running');
  });

  it.skipIf(!finalizer)('serializes concurrent finalizers and creates only one report', async () => {
    const reports = await Promise.all([
      finalizer!.finalize(auditId, generatedAt),
      finalizer!.finalize(auditId, generatedAt),
    ]);
    expect(reports[0]).toEqual(reports[1]);
    const rows = await sql!.unsafe('SELECT count(*)::int AS count FROM audit_reports WHERE audit_id=$1::uuid', [auditId]);
    expect(rows[0]?.count).toBe(1);
  });
});


describe('PostgresAuditFinalizer recovery isolation', () => {
  it('continues finalizing later audits when an earlier audit fails', async () => {
    const firstAuditId = '41000000-0000-4000-8000-000000000001';
    const secondAuditId = '41000000-0000-4000-8000-000000000002';
    const unsafe = vi.fn(async () => [{ id: firstAuditId }, { id: secondAuditId }]);
    const client = { unsafe } as unknown as Sql;
    const instance = new PostgresAuditFinalizer(client);
    const secondReport = { schemaVersion: 1 } as unknown as Awaited<ReturnType<PostgresAuditFinalizer['finalize']>>;
    const finalize = vi.spyOn(instance, 'finalize')
      .mockRejectedValueOnce(new Error('corrupt crawl history'))
      .mockResolvedValueOnce(secondReport);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      await expect(instance.finalizeReadyAudits(generatedAt)).resolves.toEqual([secondReport]);
      expect(finalize).toHaveBeenNthCalledWith(1, firstAuditId, generatedAt);
      expect(finalize).toHaveBeenNthCalledWith(2, secondAuditId, generatedAt);
      expect(unsafe).toHaveBeenCalledTimes(2);
      expect(unsafe).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('UPDATE audits SET finalization_attempted_at=now()'),
        [firstAuditId],
      );
      expect(log).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });
});
