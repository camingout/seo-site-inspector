import { createHash, randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { PostgresProRouteAnalysisRepository } from './pro-route-analysis-repository.js';

const sql = process.env.DATABASE_URL ? postgres(process.env.DATABASE_URL, { max: 5 }) : null;
const repository = sql ? new PostgresProRouteAnalysisRepository(sql) : null;

describe.skipIf(!repository)('PostgresProRouteAnalysisRepository', () => {
  afterAll(async () => {
    if (sql) await sql.end();
  });

  it('persists a complete versioned graph report and retains each rerun independently', async () => {
    const id = randomUUID();
    const domain = id + '.example';
    const submittedUrl = 'https://' + domain + '/catalog/item?variant=1';
    const report = {
      schemaVersion: '1',
      status: 'completed',
      request: {
        submittedUrl,
        derivedRoot: 'https://' + domain + '/',
        primaryOrigin: 'https://' + domain,
        normalizedTerminalUrl: submittedUrl,
        finalTerminalUrl: submittedUrl,
      },
      graph: {
        nodes: [{ id: 'terminal', url: submittedUrl, fetchState: 'verified' }],
        edges: [
          { from: 'category', to: 'terminal', relation: 'breadcrumb', verification: 'verified' },
        ],
        findings: [{ code: 'canonical_ok', severity: 'notice' }],
      },
      execution: { limits: { maxPages: 100 }, stats: { pagesFetched: 2 }, stopReasons: [] },
      summary: { nodes: 1, verifiedNodes: 1, verifiedRelationships: 1, findings: 1 },
    };

    try {
      const created = await repository!.create({ id, submittedUrl, engineVersion: 'test-engine' });
      expect(created).toMatchObject({ id, domain, status: 'queued', report: null });
      await repository!.appendEvent({
        analysisId: id,
        invocationId: 'integration-invocation',
        event: 'analysis_created',
        message: 'Analysis queued',
        details: { source: 'integration-test' },
      });
      expect(await repository!.listEvents(id)).toMatchObject([
        {
          invocationId: 'integration-invocation',
          event: 'analysis_created',
          message: 'Analysis queued',
          details: { source: 'integration-test' },
        },
      ]);
      const claimed = await repository!.claimNext({
        workerId: 'integration-worker',
        leaseMs: 270_000,
        analysisId: id,
      });
      expect(claimed?.analysis.id).toBe(id);
      const saved = await repository!.complete(id, claimed!.leaseToken, report);

      expect(saved).toMatchObject({
        id,
        domain,
        status: 'completed',
        primaryOrigin: 'https://' + domain,
        normalizedTerminalUrl: submittedUrl,
        report,
        summary: report.summary,
        engineVersion: 'test-engine',
      });

      const loaded = await repository!.get(id);
      expect(loaded?.report).toEqual(report);
      expect((await repository!.list(domain)).map((item) => item.id)).toContain(id);
      expect((await repository!.list('www.' + domain)).map((item) => item.id)).toContain(id);

      const rerunId = randomUUID();
      await repository!.create({ id: rerunId, submittedUrl, engineVersion: 'test-engine' });
      expect((await repository!.list(domain)).map((item) => item.id)).toEqual(
        expect.arrayContaining([id, rerunId]),
      );
    } finally {
      if (sql) {
        await sql.unsafe('DELETE FROM projects WHERE domain=$1', [domain]);
      }
    }
  });

  // prettier-ignore
  it('persists a traversal checkpoint and requeues the same analysis for the next worker slice', async () => {
    const id = randomUUID();
    const domain = id + '.example';
    const submittedUrl = 'https://' + domain + '/catalog/item';
    const checkpoint = {
      version: 1,
      primaryOrigin: 'https://' + domain,
      requestedTerminalUrl: submittedUrl,
      terminalUrl: submittedUrl,
      queue: [{ url: 'https://' + domain + '/catalog', kind: 'parent' }],
      fetchedUrls: [submittedUrl],
      resumable: true,
    };
    const report = {
      schemaVersion: '1',
      status: 'partial',
      request: {
        submittedUrl,
        primaryOrigin: 'https://' + domain,
        normalizedTerminalUrl: submittedUrl,
      },
      summary: { nodes: 1, notFetchedNodes: 1 },
    };

    try {
      await repository!.create({ id, submittedUrl, engineVersion: 'test-engine' });
      const firstClaim = await repository!.claimNext({
        workerId: 'slice-worker-1', leaseMs: 60_000, analysisId: id,
      });
      expect(firstClaim?.analysis.id).toBe(id);

      const saved = await repository!.saveCheckpoint(
        id, firstClaim!.leaseToken, checkpoint, report,
      );
      expect(saved).toMatchObject({
        id, status: 'queued', attempts: 1, checkpoint, report, completedAt: null,
      });

      const secondClaim = await repository!.claimNext({
        workerId: 'slice-worker-2', leaseMs: 60_000, analysisId: id,
      });
      expect(secondClaim?.analysis.checkpoint).toEqual(checkpoint);
      expect(secondClaim?.analysis.attempts).toBe(2);
      expect((await repository!.get(id))?.checkpoint).toBeNull();
    } finally {
      if (sql) await sql.unsafe('DELETE FROM projects WHERE domain=$1', [domain]);
    }
  });

  it('finishes as partial after the maximum number of resumable worker slices', async () => {
    const id = randomUUID();
    const domain = id + '.example';
    const submittedUrl = 'https://' + domain + '/catalog/item';
    const checkpoint = {
      version: 2,
      primaryOrigin: 'https://' + domain,
      requestedTerminalUrl: submittedUrl,
      terminalUrl: submittedUrl,
      queue: [{ url: 'https://' + domain + '/catalog', kind: 'parent' }],
      fetchedUrls: [submittedUrl],
      resumable: true,
    };
    const report = {
      schemaVersion: '1',
      status: 'partial',
      request: {
        submittedUrl,
        primaryOrigin: 'https://' + domain,
        normalizedTerminalUrl: submittedUrl,
      },
      execution: { stopReasons: [] },
      summary: { nodes: 1, notFetchedNodes: 1 },
    };

    try {
      await repository!.create({
        id,
        submittedUrl,
        engineVersion: 'test-engine',
        maxAttempts: 1,
      });
      const claim = await repository!.claimNext({
        workerId: 'slice-limit-worker',
        leaseMs: 60_000,
        analysisId: id,
      });
      expect(claim?.analysis.attempts).toBe(1);

      const saved = await repository!.saveCheckpoint(id, claim!.leaseToken, checkpoint, report);

      expect(saved).toMatchObject({
        id,
        status: 'partial',
        attempts: 1,
        checkpoint: null,
        completedAt: expect.anything(),
        report: {
          status: 'partial',
          execution: {
            stopReasons: ['Maximum worker slice limit reached'],
          },
        },
      });
      expect(
        await repository!.claimNext({
          workerId: 'slice-limit-worker-2',
          leaseMs: 60_000,
          analysisId: id,
        }),
      ).toBeNull();
    } finally {
      if (sql) await sql.unsafe('DELETE FROM projects WHERE domain=$1', [domain]);
    }
  });

  // prettier-ignore
  it('enforces an atomic IP-scoped enqueue window and resets it after expiry', async () => {
    const ipHash = createHash('sha256').update(randomUUID()).digest('hex');
    const start = new Date().toISOString();
    const input = { ipHash, limit: 2, windowMs: 60_000, now: start };

    const first = await repository!.consumeEnqueueQuota(input);
    const second = await repository!.consumeEnqueueQuota(input);
    const third = await repository!.consumeEnqueueQuota(input);

    expect(first).toMatchObject({ allowed: true, remaining: 1 });
    expect(second).toMatchObject({ allowed: true, remaining: 0 });
    expect(third.allowed).toBe(false);
    expect(third.retryAfterSeconds).toBeGreaterThan(0);

    const reset = await repository!.consumeEnqueueQuota({
      ...input,
      now: new Date(Date.parse(start) + 61_000).toISOString(),
    });
    expect(reset).toMatchObject({ allowed: true, remaining: 1 });
  });

  it('serializes competing workers and reclaims an expired lease without duplicating ownership', async () => {
    const id = randomUUID();
    const domain = id + '.example';
    const submittedUrl = 'https://' + domain + '/';
    try {
      await repository!.create({ id, submittedUrl, engineVersion: 'test-engine', maxAttempts: 3 });
      const firstNow = new Date().toISOString();
      const claims = await Promise.all([
        repository!.claimNext({
          workerId: 'worker-a',
          leaseMs: 60_000,
          now: firstNow,
          analysisId: id,
        }),
        repository!.claimNext({
          workerId: 'worker-b',
          leaseMs: 60_000,
          now: firstNow,
          analysisId: id,
        }),
      ]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      const first = claims.find(Boolean)!;
      expect(first.analysis.attempts).toBe(1);

      const reclaimed = await repository!.claimNext({
        workerId: 'worker-c',
        leaseMs: 60_000,
        now: new Date(Date.parse(firstNow) + 61_000).toISOString(),
        analysisId: id,
      });
      expect(reclaimed?.analysis.id).toBe(id);
      expect(reclaimed?.analysis.attempts).toBe(2);
      expect(reclaimed?.leaseToken).not.toBe(first.leaseToken);
      expect(await repository!.isLeaseActive(id, first.leaseToken)).toBe(false);
      expect(await repository!.isLeaseActive(id, reclaimed!.leaseToken)).toBe(true);
    } finally {
      if (sql) await sql.unsafe('DELETE FROM projects WHERE domain=$1', [domain]);
    }
  });

  it('persists cancelled and failed terminal states without fabricating a report', async () => {
    const cancelledId = randomUUID();
    const failedId = randomUUID();
    const domain = cancelledId + '.example';
    const submittedUrl = 'https://' + domain + '/';

    try {
      await repository!.create({ id: cancelledId, submittedUrl, engineVersion: 'test-engine' });
      const cancelledClaim = await repository!.claimNext({
        workerId: 'integration-worker',
        leaseMs: 270_000,
        analysisId: cancelledId,
      });
      expect(cancelledClaim?.analysis.id).toBe(cancelledId);
      await repository!.cancel(cancelledId);
      expect(await repository!.isLeaseActive(cancelledId, cancelledClaim!.leaseToken)).toBe(false);
      await expect(
        repository!.complete(cancelledId, cancelledClaim!.leaseToken, { status: 'completed' }),
      ).rejects.toThrow('lease is no longer valid');

      const cancelled = await repository!.get(cancelledId);
      expect(cancelled).toMatchObject({
        id: cancelledId,
        status: 'cancelled',
        errorMessage: 'Cancelled by user',
        report: null,
      });
      expect(cancelled?.completedAt).not.toBeNull();

      await repository!.create({
        id: failedId,
        submittedUrl,
        engineVersion: 'test-engine',
        maxAttempts: 1,
      });
      const failedClaim = await repository!.claimNext({
        workerId: 'integration-worker',
        leaseMs: 270_000,
        analysisId: failedId,
      });
      expect(failedClaim?.analysis.id).toBe(failedId);
      await repository!.fail(failedId, failedClaim!.leaseToken, 'Transport failed', 0);

      const failed = await repository!.get(failedId);
      expect(failed).toMatchObject({
        id: failedId,
        status: 'failed',
        errorMessage: 'Transport failed',
        report: null,
      });
    } finally {
      if (sql) await sql.unsafe('DELETE FROM projects WHERE domain=$1', [domain]);
    }
  });
});
