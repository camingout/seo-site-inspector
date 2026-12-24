import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPostgresClient } from '@seo-inspector/database';
import { PostgresAuditJobRepository } from './postgres-audit-job-repository.js';
import { projectCrawlOutput } from './postgres-crawl-projector.js';

const databaseUrl = process.env.DATABASE_URL;
const sql = databaseUrl ? createPostgresClient(databaseUrl) : null;
const repository = sql ? new PostgresAuditJobRepository<Record<string, unknown>, unknown>(sql) : null;
const projectId = '10000000-0000-4000-8000-000000000001';
const auditId = '20000000-0000-4000-8000-000000000001';
const baseTime = '2026-12-19T00:00:00.000Z';

function parseJsonColumn<T>(value: T | string): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

describe('PostgresAuditJobRepository', () => {
  beforeAll(async () => {
    if (!sql) return;
    await sql.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    await sql.unsafe('INSERT INTO projects (id,name,domain) VALUES ($1::uuid,$2,$3)', [projectId, 'Repository integration', 'repo-test.example']);
    await sql.unsafe('INSERT INTO audits (id,project_id,start_url) VALUES ($1::uuid,$2::uuid,$3)', [auditId, projectId, 'https://repo-test.example/']);
  });
  beforeEach(async () => {
    if (sql) {
      await sql.unsafe('DELETE FROM crawl_jobs WHERE audit_id=$1::uuid', [auditId]);
      await sql.unsafe("UPDATE audits SET status='queued',started_at=NULL,completed_at=NULL,error_message=NULL WHERE id=$1::uuid", [auditId]);
    }
  });
  afterAll(async () => {
    if (!sql) return;
    await sql.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    await sql.end();
  });

  it.skipIf(!repository)('moves the audit to running when the durable crawl is enqueued', async () => {
    await repository!.enqueue({ id: '30000000-0000-4000-8000-000000000010', auditId, payload: {}, createdAt: baseTime });
    const rows = await sql!.unsafe('SELECT status,started_at FROM audits WHERE id=$1::uuid', [auditId]);
    expect(rows[0]?.status).toBe('running');
    expect(rows[0]?.started_at).not.toBeNull();
  });

  it.skipIf(!repository)('returns the existing first batch when initialization is replayed', async () => {
    const firstId = '30000000-0000-4000-8000-000000000020';
    const duplicateId = '30000000-0000-4000-8000-000000000021';
    const first = await repository!.enqueue({ id: firstId, auditId, payload: { cursor: 0 }, createdAt: baseTime });
    const replay = await repository!.enqueue({ id: duplicateId, auditId, payload: { cursor: 99 }, createdAt: baseTime });
    expect(replay).toMatchObject({ id: firstId, batchNumber: 1, payload: { cursor: 0 } });
    const rows = await sql!.unsafe('SELECT count(*)::int AS count FROM crawl_jobs WHERE audit_id=$1::uuid', [auditId]);
    expect(rows[0]?.count).toBe(1);
    expect(first.id).toBe(firstId);
  });

  it.skipIf(!repository)('marks the audit failed only after its final job exhausts retries', async () => {
    const jobId = '30000000-0000-4000-8000-000000000011';
    await repository!.enqueue({ id: jobId, auditId, payload: {}, createdAt: baseTime, maxAttempts: 1 });
    const claimed = await repository!.claimNext({ workerId: 'terminal-worker', now: '2026-12-19T00:00:01.000Z', leaseMs: 10_000 });
    const failed = await repository!.fail({ jobId, leaseToken: claimed!.leaseToken!, now: '2026-12-19T00:00:02.000Z', error: 'Permanent failure' });
    expect(failed.status).toBe('failed');
    const rows = await sql!.unsafe('SELECT status,error_message,completed_at FROM audits WHERE id=$1::uuid', [auditId]);
    expect(rows[0]).toMatchObject({ status: 'failed', error_message: 'Permanent failure' });
    expect(rows[0]?.completed_at).not.toBeNull();
  });

  it.skipIf(!repository)('marks the audit failed when the final active batch completes after an earlier batch failed', async () => {
    const failedJobId = '30000000-0000-4000-8000-000000000012';
    const finalJobId = '30000000-0000-4000-8000-000000000013';
    await repository!.enqueue({
      id: failedJobId, auditId, payload: {}, createdAt: baseTime, maxAttempts: 1,
    });
    await sql!.unsafe(
      `INSERT INTO crawl_jobs
       (id,audit_id,batch_number,status,payload,available_at,created_at,updated_at)
       VALUES ($1::uuid,$2::uuid,2,'queued','{}'::jsonb,$3::timestamptz,$3::timestamptz,$3::timestamptz)`,
      [finalJobId, auditId, baseTime],
    );

    const first = await repository!.claimNext({
      workerId: 'multi-batch-worker', now: '2026-12-19T00:00:01.000Z', leaseMs: 10_000,
    });
    expect(first?.id).toBe(failedJobId);
    await repository!.fail({
      jobId: failedJobId, leaseToken: first!.leaseToken!,
      now: '2026-12-19T00:00:02.000Z', error: 'First batch permanently failed',
    });
    const stillRunning = await sql!.unsafe(
      'SELECT status FROM audits WHERE id=$1::uuid', [auditId],
    );
    expect(stillRunning[0]?.status).toBe('running');

    const last = await repository!.claimNext({
      workerId: 'multi-batch-worker', now: '2026-12-19T00:00:03.000Z', leaseMs: 10_000,
    });
    expect(last?.id).toBe(finalJobId);
    await repository!.completeBatch({
      jobId: finalJobId, leaseToken: last!.leaseToken!,
      now: '2026-12-19T00:00:04.000Z', done: true,
    });

    const terminal = await sql!.unsafe(
      'SELECT status,error_message,completed_at FROM audits WHERE id=$1::uuid', [auditId],
    );
    expect(terminal[0]).toMatchObject({
      status: 'failed', error_message: 'First batch permanently failed',
    });
    expect(terminal[0]?.completed_at).not.toBeNull();
  });

  it.skipIf(!repository)('persists output history and atomically creates the next batch', async () => {
    const firstId = '30000000-0000-4000-8000-000000000001';
    const secondId = '30000000-0000-4000-8000-000000000002';
    const initialState = {
      version: 1,
      options: {
        startUrl: 'https://repo-test.example/', mode: 'combined', includeSubdomains: false,
        maxPages: 500, concurrency: 3, timeoutMs: 15_000, maxHtmlBytes: 5 * 1024 * 1024,
        maxDepth: 10, maxRedirects: 5, userAgent: 'SEO-Site-Inspector',
      },
      robots: {
        status: 'available', url: 'https://repo-test.example/robots.txt', statusCode: 200,
        body: 'User-agent: *\\nDisallow: /blocked',
        parsed: { groups: [{ userAgents: ['*'], rules: [{ type: 'disallow', path: '/blocked', line: 2 }] }], sitemaps: [] },
        sitemapUrls: [], warnings: [],
      },
      sitemap: {
        documents: [], entries: [{ loc: 'https://repo-test.example/blocked', sourceSitemap: 'https://repo-test.example/sitemap.xml' }], duplicateEntries: [], duplicateSitemaps: [], references: [],
        duplicateReferences: [], duplicateDocumentAliases: [], truncated: false,
        failures: [{ url: 'https://repo-test.example/sitemap-broken.xml', reason: 'Invalid sitemap XML', code: 'invalid_xml' }],
        warnings: [{ url: 'https://repo-test.example/page', sourceSitemap: 'https://repo-test.example/sitemap.xml', reason: 'Invalid lastmod', code: 'invalid_lastmod' }],
      },
      pages: [],
      queueSnapshot: { version: 1, items: [{
        url: 'https://repo-test.example/blocked', depth: 0, status: 'skipped',
        skipReason: 'Blocked by robots.txt rule: Disallow: /blocked',
        sources: ['start_url'], discoveredAt: 1, updatedAt: 1, attempts: 0,
      }] },
      crawlBlockedReason: null,
    };
    const firstBatchOutput = {
      kind: 'batch',
      processedPages: [],
      changedQueueItems: [],
      newDiscoverySources: [],
      robots: { status: 'available', parsed: { groups: [{ userAgents: ['*'], rules: [{ type: 'disallow', path: '/blocked', line: 2 }] }], sitemaps: [] } },
      userAgent: 'SEO-Site-Inspector',
    };
    const secondBatchOutput = {
      kind: 'batch',
      processedPages: [],
      changedQueueItems: [],
      newDiscoverySources: [],
      robots: { status: 'available', parsed: { groups: [{ userAgents: ['*'], rules: [{ type: 'disallow', path: '/blocked', line: 2 }] }], sitemaps: [] } },
      userAgent: 'SEO-Site-Inspector',
    };
    const first = await repository!.enqueue({
      id: firstId, auditId, payload: { cursor: 0 }, createdAt: baseTime,
      initialOutput: { kind: 'initialization', state: initialState },
    });
    expect(first).toMatchObject({ id: firstId, batchNumber: 1, status: 'queued', payload: { cursor: 0 } });
    // Replaying the same initialization envelope must not duplicate normalized projections.
    for (let replay = 0; replay < 2; replay += 1) {
      await sql!.begin(async (tx) => {
        await projectCrawlOutput(tx, auditId, {
          kind: 'initialization',
          state: initialState as unknown as import('@seo-inspector/crawler').CrawlSessionState,
        }, baseTime);
      });
    }
    const replayCounts = await sql!.unsafe(
      `SELECT
        (SELECT count(*)::int FROM urls WHERE audit_id=$1::uuid) AS urls,
        (SELECT count(*)::int FROM url_discoveries WHERE audit_id=$1::uuid) AS discoveries,
        (SELECT count(*)::int FROM sitemap_entries WHERE audit_id=$1::uuid) AS sitemap_entries,
        (SELECT count(*)::int FROM sitemap_diagnostics WHERE audit_id=$1::uuid) AS diagnostics`,
      [auditId],
    );
    expect(replayCounts[0]).toEqual({ urls: 1, discoveries: 1, sitemap_entries: 1, diagnostics: 2 });
    const projectedUrl = await sql!.unsafe(
      'SELECT crawl_status,robots_allowed,robots_matched_rule,robots_checked_at FROM urls WHERE audit_id=$1::uuid AND normalized_url=$2',
      [auditId, 'https://repo-test.example/blocked'],
    );
    expect(projectedUrl[0]).toMatchObject({
      crawl_status: 'skipped', robots_allowed: false, robots_matched_rule: 'Disallow: /blocked',
    });
    expect(projectedUrl[0]?.robots_checked_at).not.toBeNull();
    const diagnostics = await sql!.unsafe(
      'SELECT sitemap_url,affected_url,code,severity FROM sitemap_diagnostics WHERE audit_id=$1::uuid ORDER BY code',
      [auditId],
    );
    expect(diagnostics).toEqual([
      { sitemap_url: 'https://repo-test.example/sitemap.xml', affected_url: 'https://repo-test.example/page', code: 'invalid_lastmod', severity: 'warning' },
      { sitemap_url: 'https://repo-test.example/sitemap-broken.xml', affected_url: '', code: 'invalid_xml', severity: 'error' },
    ]);
    const claimed = await repository!.claimNext({
      workerId: 'integration-worker', now: '2026-12-19T00:00:01.000Z', leaseMs: 10_000,
    });
    expect(claimed).toMatchObject({ id: firstId, status: 'processing', attempts: 1 });
    const continued = await repository!.completeBatch({
      jobId: firstId, leaseToken: claimed!.leaseToken!, now: '2026-12-19T00:00:02.000Z',
      done: false, output: firstBatchOutput,
      nextPayload: { cursor: 5 }, nextJobId: secondId,
    });
    expect(continued).toMatchObject({ id: secondId, batchNumber: 2, status: 'queued', payload: { cursor: 5 } });
    expect(await repository!.get(firstId)).toMatchObject({ status: 'completed', batchNumber: 1 });
    const rows = await sql!.unsafe('SELECT output FROM crawl_jobs WHERE id=$1::uuid', [firstId]);
    expect(parseJsonColumn(rows[0]?.output)).toEqual([
      { kind: 'initialization', state: initialState },
      firstBatchOutput,
    ]);
    const finalClaim = await repository!.claimNext({
      workerId: 'integration-worker', now: '2026-12-19T00:00:03.000Z', leaseMs: 10_000,
    });
    expect(finalClaim).toMatchObject({ id: secondId, batchNumber: 2, status: 'processing' });
    await repository!.completeBatch({
      jobId: secondId, leaseToken: finalClaim!.leaseToken!, now: '2026-12-19T00:00:04.000Z',
      done: true, output: secondBatchOutput,
    });
    expect(await repository!.getOutputHistory(auditId)).toEqual([
      { kind: 'initialization', state: initialState },
      firstBatchOutput,
      secondBatchOutput,
    ]);
    expect(await repository!.getCrawlSessionState(auditId)).toMatchObject({
      version: 1,
      options: { startUrl: 'https://repo-test.example/' },
      pages: [],
      queueSnapshot: { version: 1, items: [{
        url: 'https://repo-test.example/blocked',
        depth: 0,
        status: 'skipped',
        skipReason: 'Blocked by robots.txt rule: Disallow: /blocked',
        sources: ['start_url'],
        discoveredAt: 1,
        updatedAt: 1,
        attempts: 0,
      }] },
    });
    expect(await repository!.getOutputHistory('20000000-0000-4000-8000-000000000099')).toEqual([]);
  });

  it.skipIf(!repository)('rejects batch completion after the audit has entered a terminal state', async () => {
    const jobId = '30000000-0000-4000-8000-000000000014';
    await repository!.enqueue({ id: jobId, auditId, payload: {}, createdAt: baseTime });
    const claimed = await repository!.claimNext({
      workerId: 'terminal-audit-worker', now: '2026-12-19T00:00:01.000Z', leaseMs: 10_000,
    });
    expect(claimed?.id).toBe(jobId);
    await sql!.unsafe(
      "UPDATE audits SET status='completed',completed_at=$1::timestamptz WHERE id=$2::uuid",
      ['2026-12-19T00:00:02.000Z', auditId],
    );
    await expect(repository!.completeBatch({
      jobId, leaseToken: claimed!.leaseToken!,
      now: '2026-12-19T00:00:03.000Z', done: false,
      output: { kind: 'batch', processedPages: [], changedQueueItems: [], newDiscoverySources: [], robots: { status: 'not_found', parsed: null }, userAgent: 'SEO-Site-Inspector' },
      nextPayload: { cursor: 1 }, nextJobId: '30000000-0000-4000-8000-000000000015',
    })).rejects.toThrow('Audit no longer accepts crawl batch completion');
    const jobs = await sql!.unsafe(
      'SELECT batch_number,status FROM crawl_jobs WHERE audit_id=$1::uuid ORDER BY batch_number',
      [auditId],
    );
    expect(jobs).toEqual([{ batch_number: 1, status: 'processing' }]);
  });

  it.skipIf(!repository)('does not claim queued jobs after the audit enters a terminal state', async () => {
    const jobId = '30000000-0000-4000-8000-000000000016';
    await repository!.enqueue({ id: jobId, auditId, payload: {}, createdAt: baseTime });
    await sql!.unsafe(
      "UPDATE audits SET status='failed',completed_at=$1::timestamptz WHERE id=$2::uuid",
      ['2026-12-19T00:00:01.000Z', auditId],
    );
    expect(await repository!.claimNext({
      workerId: 'terminal-claim-worker', now: '2026-12-19T00:00:02.000Z', leaseMs: 10_000,
    })).toBeNull();
    expect(await repository!.get(jobId)).toMatchObject({ status: 'queued', leaseToken: null });
  });

  it.skipIf(!repository)('rejects worker failure after the audit enters a terminal state', async () => {
    const jobId = '30000000-0000-4000-8000-000000000018';
    await repository!.enqueue({ id: jobId, auditId, payload: {}, createdAt: baseTime });
    const claimed = await repository!.claimNext({
      workerId: 'terminal-fail-worker', now: '2026-12-19T00:00:01.000Z', leaseMs: 10_000,
    });
    expect(claimed?.id).toBe(jobId);
    await sql!.unsafe(
      "UPDATE audits SET status='failed',completed_at=$1::timestamptz WHERE id=$2::uuid",
      ['2026-12-19T00:00:02.000Z', auditId],
    );
    await expect(repository!.fail({
      jobId, leaseToken: claimed!.leaseToken!, now: '2026-12-19T00:00:03.000Z',
      error: 'Late worker failure',
    })).rejects.toThrow('Audit no longer accepts crawl job failure');
    expect(await repository!.get(jobId)).toMatchObject({
      status: 'processing', leaseToken: claimed!.leaseToken, lastError: null,
    });
  });

  it.skipIf(!repository)('does not expire processing jobs after the audit enters a terminal state', async () => {
    const jobId = '30000000-0000-4000-8000-000000000019';
    await repository!.enqueue({ id: jobId, auditId, payload: {}, createdAt: baseTime, maxAttempts: 1 });
    const claimed = await repository!.claimNext({
      workerId: 'terminal-expiry-worker', now: '2026-12-19T00:00:01.000Z', leaseMs: 1_000,
    });
    expect(claimed).toMatchObject({ id: jobId, status: 'processing', attempts: 1 });
    await sql!.unsafe(
      "UPDATE audits SET status='failed',completed_at=$1::timestamptz WHERE id=$2::uuid",
      ['2026-12-19T00:00:02.000Z', auditId],
    );
    expect(await repository!.claimNext({
      workerId: 'another-worker', now: '2026-12-19T00:00:03.000Z', leaseMs: 1_000,
    })).toBeNull();
    expect(await repository!.get(jobId)).toMatchObject({
      status: 'processing', leaseToken: claimed!.leaseToken, leaseOwner: 'terminal-expiry-worker',
    });
  });

  it.skipIf(!repository)('does not renew a processing lease after the audit enters a terminal state', async () => {
    const jobId = '30000000-0000-4000-8000-000000000017';
    await repository!.enqueue({ id: jobId, auditId, payload: {}, createdAt: baseTime });
    const claimed = await repository!.claimNext({
      workerId: 'terminal-renew-worker', now: '2026-12-19T00:00:01.000Z', leaseMs: 10_000,
    });
    await sql!.unsafe(
      "UPDATE audits SET status='failed',completed_at=$1::timestamptz WHERE id=$2::uuid",
      ['2026-12-19T00:00:02.000Z', auditId],
    );
    await expect(repository!.renewLease({
      jobId, leaseToken: claimed!.leaseToken!, workerId: 'terminal-renew-worker',
      now: '2026-12-19T00:00:03.000Z', leaseMs: 10_000,
    })).rejects.toThrow('lease is no longer valid');
  });


  it.skipIf(!repository)('fences active legacy workers immediately after an audit is cancelled', async () => {
    const jobId = '30000000-0000-4000-8000-000000000019';
    await repository!.enqueue({ id: jobId, auditId, payload: {}, createdAt: baseTime });
    const claimed = await repository!.claimNext({
      workerId: 'cancelled-audit-worker', now: '2026-12-19T00:00:01.000Z', leaseMs: 10_000,
    });
    expect(claimed?.id).toBe(jobId);
    expect(await repository!.isWorkActive({ jobId })).toBe(true);
    await sql!.unsafe(
      "UPDATE audits SET status='cancelled',completed_at=$1::timestamptz WHERE id=$2::uuid",
      ['2026-12-19T00:00:02.000Z', auditId],
    );
    expect(await repository!.isWorkActive({ jobId })).toBe(false);

    await expect(repository!.renewLease({
      jobId, leaseToken: claimed!.leaseToken!, workerId: 'cancelled-audit-worker',
      now: '2026-12-19T00:00:03.000Z', leaseMs: 10_000,
    })).rejects.toThrow('lease is no longer valid');
    await expect(repository!.completeBatch({
      jobId, leaseToken: claimed!.leaseToken!, now: '2026-12-19T00:00:03.000Z',
      done: true, output: { cancelledWorkerMustNotCommit: true },
    })).rejects.toThrow('Audit no longer accepts crawl batch completion');
    await expect(repository!.fail({
      jobId, leaseToken: claimed!.leaseToken!, now: '2026-12-19T00:00:03.000Z',
      error: 'Cancelled by user', retryAt: '2026-12-19T00:00:04.000Z',
    })).rejects.toThrow('Audit no longer accepts crawl job failure');

    expect(await repository!.get(jobId)).toMatchObject({
      status: 'processing', leaseToken: claimed!.leaseToken, leaseOwner: 'cancelled-audit-worker',
    });
    const outputRows = await sql!.unsafe('SELECT output FROM crawl_jobs WHERE id=$1::uuid', [jobId]);
    expect(outputRows[0]?.output).toEqual([]);
  });

  it.skipIf(!repository)('fences stale workers after an expired lease is reclaimed', async () => {
    const jobId = '30000000-0000-4000-8000-000000000003';
    await repository!.enqueue({ id: jobId, auditId, payload: { cursor: 0 }, createdAt: baseTime });
    const first = await repository!.claimNext({
      workerId: 'worker-a', now: '2026-12-19T00:00:01.000Z', leaseMs: 1_000,
    });
    expect(first?.id).toBe(jobId);
    const second = await repository!.claimNext({
      workerId: 'worker-b', now: '2026-12-19T00:00:03.000Z', leaseMs: 1_000,
    });
    expect(second).toMatchObject({ id: jobId, status: 'processing', attempts: 2, leaseOwner: 'worker-b' });
    await expect(repository!.completeBatch({
      jobId, leaseToken: first!.leaseToken!, now: '2026-12-19T00:00:04.000Z',
      done: true, output: { stale: true },
    })).rejects.toThrow('lease is no longer valid');
    expect(await repository!.get(jobId)).toMatchObject({
      leaseToken: second!.leaseToken, leaseOwner: 'worker-b',
    });
    const rows = await sql!.unsafe('SELECT output FROM crawl_jobs WHERE id=$1::uuid', [jobId]);
    expect(rows[0]?.output).toEqual([]);
  });

  it.skipIf(!repository)('rolls back completion and output if continuation insertion fails', async () => {
    const jobId = '30000000-0000-4000-8000-000000000004';
    await repository!.enqueue({ id: jobId, auditId, payload: {}, createdAt: baseTime });
    const claimed = await repository!.claimNext({
      workerId: 'rollback-worker', now: '2026-12-19T00:00:01.000Z', leaseMs: 10_000,
    });
    expect(claimed?.id).toBe(jobId);
    await expect(repository!.completeBatch({
      jobId, leaseToken: claimed!.leaseToken!, now: '2026-12-19T00:00:02.000Z',
      done: false, output: {
        kind: 'batch', processedPages: [], newDiscoverySources: [],
        changedQueueItems: [{ url: 'https://repo-test.example/rollback', depth: 0, status: 'queued', sources: ['start_url'], discoveredAt: 1, updatedAt: 1, attempts: 0 }],
        robots: { status: 'not_found', parsed: null }, userAgent: 'SEO-Site-Inspector',
      }, nextPayload: {}, nextJobId: jobId,
    })).rejects.toThrow();
    expect(await repository!.get(jobId)).toMatchObject({ status: 'processing', leaseToken: claimed!.leaseToken });
    const rows = await sql!.unsafe('SELECT output FROM crawl_jobs WHERE id=$1::uuid', [jobId]);
    expect(rows[0]?.output).toEqual([]);
    const projected = await sql!.unsafe('SELECT id FROM urls WHERE audit_id=$1::uuid AND normalized_url=$2', [auditId, 'https://repo-test.example/rollback']);
    expect(projected).toHaveLength(0);
  });
  it.skipIf(!repository)('allows only one worker to claim a job under concurrent claims', async () => {
    const jobId = '30000000-0000-4000-8000-000000000005';
    await repository!.enqueue({ id: jobId, auditId, payload: {}, createdAt: baseTime });
    const claims = await Promise.all([
      repository!.claimNext({ workerId: 'concurrent-worker-a', now: '2026-12-19T00:00:01.000Z', leaseMs: 10_000 }),
      repository!.claimNext({ workerId: 'concurrent-worker-b', now: '2026-12-19T00:00:01.000Z', leaseMs: 10_000 }),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(claims.filter(Boolean)[0]).toMatchObject({ id: jobId, status: 'processing', attempts: 1 });
    expect(await repository!.get(jobId)).toMatchObject({ status: 'processing', attempts: 1 });
  });

  it.skipIf(!repository)('renews a lease only for its current owner and valid token', async () => {
    const jobId = '30000000-0000-4000-8000-000000000006';
    await repository!.enqueue({ id: jobId, auditId, payload: {}, createdAt: baseTime });
    const claimed = await repository!.claimNext({ workerId: 'lease-owner', now: '2026-12-19T00:00:01.000Z', leaseMs: 2_000 });
    expect(claimed?.id).toBe(jobId);
    await expect(repository!.renewLease({
      jobId, leaseToken: claimed!.leaseToken!, workerId: 'different-worker',
      now: '2026-12-19T00:00:02.000Z', leaseMs: 10_000,
    })).rejects.toThrow('lease is no longer valid');
    const renewed = await repository!.renewLease({
      jobId, leaseToken: claimed!.leaseToken!, workerId: 'lease-owner',
      now: '2026-12-19T00:00:02.000Z', leaseMs: 10_000,
    });
    expect(Date.parse(renewed.leaseExpiresAt!)).toBe(Date.parse('2026-12-19T00:00:12.000Z'));
    await expect(repository!.renewLease({
      jobId, leaseToken: claimed!.leaseToken!, workerId: 'lease-owner',
      now: '2026-12-19T00:00:13.000Z', leaseMs: 10_000,
    })).rejects.toThrow('lease is no longer valid');
  });

  it.skipIf(!repository)('retries failed work and stops after the configured maximum attempts', async () => {
    const jobId = '30000000-0000-4000-8000-000000000007';
    // claimNext is intentionally global; use a uniquely early availability window
    // so unrelated integration tests cannot be selected by the same worker query.
    const retryBase = '2000-01-01T00:00:00.000Z';
    await repository!.enqueue({
      id: jobId, auditId, payload: {}, createdAt: baseTime, availableAt: retryBase, maxAttempts: 2,
    });
    const first = await repository!.claimNext({
      workerId: 'retry-worker', now: '2000-01-01T00:00:01.000Z', leaseMs: 10_000,
    });
    expect(first).toMatchObject({ id: jobId, attempts: 1, status: 'processing' });
    const queued = await repository!.fail({
      jobId, leaseToken: first!.leaseToken!, now: '2000-01-01T00:00:02.000Z',
      retryAt: '2000-01-01T00:00:05.000Z', error: 'Temporary upstream failure',
    });
    expect(queued).toMatchObject({ status: 'queued', attempts: 1, lastError: 'Temporary upstream failure' });
    expect(await repository!.claimNext({
      workerId: 'retry-worker', now: '2000-01-01T00:00:04.000Z', leaseMs: 10_000,
    })).toBeNull();
    const second = await repository!.claimNext({
      workerId: 'retry-worker', now: '2000-01-01T00:00:05.000Z', leaseMs: 10_000,
    });
    expect(second).toMatchObject({ id: jobId, attempts: 2, status: 'processing' });
    const failed = await repository!.fail({
      jobId, leaseToken: second!.leaseToken!, now: '2000-01-01T00:00:06.000Z',
      error: 'Retry limit reached',
    });
    expect(failed).toMatchObject({ status: 'failed', attempts: 2, lastError: 'Retry limit reached' });
    expect(await repository!.claimNext({
      workerId: 'retry-worker', now: '2000-01-01T00:00:07.000Z', leaseMs: 10_000,
    })).toBeNull();
  });

  it.skipIf(!repository)('rejects gaps in persisted batch history', async () => {
    await repository!.enqueue({
      id: '30000000-0000-4000-8000-000000000008',
      auditId,
      payload: {},
      createdAt: baseTime,
    });
    await sql!.unsafe(
      'INSERT INTO crawl_jobs (id,audit_id,batch_number,status,payload,available_at,created_at,updated_at) VALUES ($1::uuid,$2::uuid,3,\'queued\',$3::text::jsonb,$4::timestamptz,$4::timestamptz,$4::timestamptz)',
      ['30000000-0000-4000-8000-000000000009', auditId, '{}', baseTime],
    );
    await expect(repository!.getOutputHistory(auditId)).rejects.toThrow(
      'contiguous batch numbers starting at 1',
    );
  });


  it.skipIf(!repository)('projects parsed pages and links idempotently into audit-scoped rows', async () => {
    const projectionAuditId = '20000000-0000-4000-8000-000000000002';
    await sql!.unsafe(
      'INSERT INTO audits (id,project_id,start_url) VALUES ($1::uuid,$2::uuid,$3)',
      [projectionAuditId, projectId, 'https://projection.example/'],
    );
    const batch = {
      kind: 'batch',
      robots: { status: 'not_found', parsed: null },
      userAgent: 'SEO-Site-Inspector',
      changedQueueItems: [{
        url: 'https://projection.example/target', depth: 1, status: 'queued',
        sources: ['internal_link'], discoveredAt: 1, updatedAt: 1, attempts: 0,
      }],
      newDiscoverySources: [],
      processedPages: [{
        requestedUrl: 'https://projection.example/', finalUrl: 'https://projection.example/',
        depth: 0, status: 200, contentType: 'text/html', xRobotsTag: null,
        error: null, skipReason: null,
        parsed: {
          title: 'Projection replay', metaDescription: 'Stable page snapshot',
          canonical: null, metaRobots: null, htmlLang: 'uk',
          headings: [], hreflang: [], openGraph: {}, twitterMetadata: {},
          jsonLd: [], semanticStructure: {}, images: [],
          links: [
            { href: '/target', resolvedUrl: 'https://projection.example/target', text: 'Target', rel: [], hreflang: null, target: null, type: null, linkKind: 'anchor', isInternal: true },
            { href: '/target', resolvedUrl: 'https://projection.example/target', text: 'Target again', rel: [], hreflang: null, target: null, type: null, linkKind: 'anchor', isInternal: true },
            ...Array.from({ length: 998 }, (_, index) => ({
              href: `/target?ref=${index}`,
              resolvedUrl: 'https://projection.example/target',
              text: `Target ${index + 2}`,
              rel: [], hreflang: null, target: null, type: null,
              linkKind: 'anchor' as const, isInternal: true,
            })),
          ],
        },
      }],
    };
    try {
      for (let replay = 0; replay < 2; replay += 1) {
        await sql!.begin(async (tx) => {
          await projectCrawlOutput(
            tx, projectionAuditId,
            batch as unknown as import('./crawl-persistence.js').CrawlPersistenceOutput,
            '2026-12-19T00:01:00.000Z',
          );
        });
      }
      const counts = await sql!.unsafe(
        `SELECT
          (SELECT count(*)::int FROM urls WHERE audit_id=$1::uuid) AS urls,
          (SELECT count(*)::int FROM page_snapshots WHERE audit_id=$1::uuid) AS snapshots,
          (SELECT count(*)::int FROM links WHERE audit_id=$1::uuid) AS links`,
        [projectionAuditId],
      );
      expect(counts[0]).toEqual({ urls: 2, snapshots: 1, links: 1000 });
      const snapshot = await sql!.unsafe(
        'SELECT title,html_lang,created_at FROM page_snapshots WHERE audit_id=$1::uuid',
        [projectionAuditId],
      );
      expect(snapshot[0]).toMatchObject({ title: 'Projection replay', html_lang: 'uk' });
      expect(snapshot[0]?.created_at).not.toBeNull();
      const links = await sql!.unsafe(
        'SELECT occurrence_index,target_url_id,target_url,anchor_text FROM links WHERE audit_id=$1::uuid ORDER BY occurrence_index',
        [projectionAuditId],
      );
      expect(links).toHaveLength(1000);
      expect(links[0]?.target_url_id).not.toBeNull();
      expect(links[999]?.target_url_id).not.toBeNull();
      expect(links.map((link) => link.occurrence_index)).toEqual(Array.from({ length: 1000 }, (_, index) => index));
      expect(links.slice(0, 2).map((link) => link.anchor_text)).toEqual(['Target', 'Target again']);
      const otherAudit = await sql!.unsafe(
        'SELECT id FROM urls WHERE audit_id=$1::uuid AND normalized_url=$2',
        [auditId, 'https://projection.example/'],
      );
      expect(otherAudit).toHaveLength(0);
    } finally {
      await sql!.unsafe('DELETE FROM links WHERE audit_id=$1::uuid', [projectionAuditId]);
      await sql!.unsafe('DELETE FROM audits WHERE id=$1::uuid', [projectionAuditId]);
    }
  });


  it.skipIf(!repository)('persists transport failures separately from HTTP error responses', async () => {
    const projectionAuditId = '20000000-0000-4000-8000-000000000003';
    await sql!.unsafe(
      'INSERT INTO audits (id,project_id,start_url) VALUES ($1::uuid,$2::uuid,$3)',
      [projectionAuditId, projectId, 'https://failure-projection.example/'],
    );
    const batch = {
      kind: 'batch',
      robots: { status: 'not_found', parsed: null },
      userAgent: 'SEO-Site-Inspector',
      changedQueueItems: [],
      newDiscoverySources: [],
      processedPages: [
        {
          requestedUrl: 'https://failure-projection.example/network-error',
          finalUrl: null, depth: 0, status: null, contentType: null,
          error: 'socket reset', skipReason: null, parsed: null,
        },
        {
          requestedUrl: 'https://failure-projection.example/not-found',
          finalUrl: 'https://failure-projection.example/not-found',
          depth: 0, status: 404, contentType: 'text/html',
          error: null, skipReason: null, parsed: null,
        },
      ],
    };
    try {
      await sql!.begin(async (tx) => {
        await projectCrawlOutput(
          tx, projectionAuditId,
          batch as unknown as import('./crawl-persistence.js').CrawlPersistenceOutput,
          '2026-12-19T00:02:00.000Z',
        );
      });
      const rows = await sql!.unsafe(
        `SELECT normalized_url,crawl_status,failure_reason,http_status,fetched_at
         FROM urls WHERE audit_id=$1::uuid ORDER BY normalized_url`,
        [projectionAuditId],
      );
      expect(rows).toEqual([
        {
          normalized_url: 'https://failure-projection.example/network-error',
          crawl_status: 'failed', failure_reason: 'socket reset',
          http_status: null, fetched_at: expect.any(Date),
        },
        {
          normalized_url: 'https://failure-projection.example/not-found',
          crawl_status: 'completed', failure_reason: null,
          http_status: 404, fetched_at: expect.any(Date),
        },
      ]);
    } finally {
      await sql!.unsafe('DELETE FROM audits WHERE id=$1::uuid', [projectionAuditId]);
    }
  });

});
