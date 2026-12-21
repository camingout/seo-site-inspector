import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { PostgresPageObservationRepository } from './page-observation-repository.js';

const sql = process.env.DATABASE_URL ? postgres(process.env.DATABASE_URL, { max: 5 }) : null;
const repository = sql ? new PostgresPageObservationRepository(sql) : null;

const policy = {
  userAgent: 'SEO-Site-Inspector/1.0',
  parserVersion: 'html-parser-v1',
  redirectPolicyVersion: 'v1',
  maxRedirects: 10,
  requestHeadersFingerprint: 'headers-v1',
  timeoutMs: 10_000,
  maxResponseBytes: 2_000_000,
};

async function createAudit() {
  if (!sql) throw new Error('DATABASE_URL is required for PostgreSQL integration tests');
  const projectId = randomUUID();
  const auditId = randomUUID();
  await sql.unsafe(
    'INSERT INTO projects (id,name,domain) VALUES ($1::uuid,$2,$3)',
    [projectId, 'page-observation-test', projectId + '.example'],
  );
  await sql.unsafe(
    'INSERT INTO audits (id,project_id,start_url) VALUES ($1::uuid,$2::uuid,$3)',
    [auditId, projectId, 'https://' + projectId + '.example/'],
  );
  return { projectId, auditId };
}

describe.skipIf(!repository)('PostgresPageObservationRepository', () => {
  afterAll(async () => {
    if (sql) await sql.end();
  });

  it('serializes concurrent claims and reuses the completed response', async () => {
    const { projectId, auditId } = await createAudit();
    const cacheKey = 'observation:' + auditId + ':home';
    const now = '2026-12-21T10:00:00.000Z';
    const tokenA = randomUUID();
    const tokenB = randomUUID();

    try {
      const results = await Promise.all([
        repository!.claim({
          cacheKey, auditId, requestedUrl: 'https://example.test/', fetchPolicy: policy,
          leaseToken: tokenA, now, leaseMs: 30_000,
        }),
        repository!.claim({
          cacheKey, auditId, requestedUrl: 'https://example.test/', fetchPolicy: policy,
          leaseToken: tokenB, now, leaseMs: 30_000,
        }),
      ]);

      expect(results.filter((result) => result.action === 'fetch')).toHaveLength(1);
      expect(results.filter((result) => result.action === 'wait')).toHaveLength(1);
      const owner = results.find((result) => result.action === 'fetch');
      if (!owner || owner.action !== 'fetch') throw new Error('Expected exactly one lease owner');

      expect(await repository!.complete({
        cacheKey, auditId, leaseToken: owner.leaseToken, now: '2026-12-21T10:00:05.000Z',
        response: { status: 200, title: 'Example', html: '<title>Example</title>' },
      })).toBe(true);

      expect(await repository!.claim({
        cacheKey, auditId, requestedUrl: 'https://example.test/', fetchPolicy: policy,
        leaseToken: randomUUID(), now: '2026-12-21T10:00:06.000Z', leaseMs: 30_000,
      })).toEqual({
        action: 'reuse',
        response: { status: 200, title: 'Example', html: '<title>Example</title>' },
      });
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });

  it('renews an active lease but refuses a stale or expired owner', async () => {
    const { projectId, auditId } = await createAudit();
    const cacheKey = 'observation:' + auditId + ':renew';
    const token = randomUUID();
    try {
      await repository!.claim({
        cacheKey, auditId, requestedUrl: 'https://example.test/renew', fetchPolicy: policy,
        leaseToken: token, now: '2026-12-21T10:00:00.000Z', leaseMs: 5_000,
      });
      expect(await repository!.renew({
        cacheKey, auditId, leaseToken: token, now: '2026-12-21T10:00:02.000Z', leaseMs: 10_000,
      })).toBe(true);
      expect(await repository!.renew({
        cacheKey, auditId, leaseToken: randomUUID(), now: '2026-12-21T10:00:03.000Z', leaseMs: 10_000,
      })).toBe(false);
      expect(await repository!.renew({
        cacheKey, auditId, leaseToken: token, now: '2026-12-21T10:00:13.000Z', leaseMs: 10_000,
      })).toBe(false);
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });

  it('rejects cache-key reuse for a different URL or fetch policy', async () => {
    const { projectId, auditId } = await createAudit();
    const cacheKey = 'observation:' + auditId + ':collision';

    try {
      expect(await repository!.claim({
        cacheKey, auditId, requestedUrl: 'https://example.test/original', fetchPolicy: policy,
        leaseToken: randomUUID(), now: '2026-12-21T10:00:00.000Z', leaseMs: 30_000,
      })).toMatchObject({ action: 'fetch' });

      await expect(repository!.claim({
        cacheKey, auditId, requestedUrl: 'https://example.test/other', fetchPolicy: policy,
        leaseToken: randomUUID(), now: '2026-12-21T10:00:01.000Z', leaseMs: 30_000,
      })).rejects.toThrow('different requested URL');

      await expect(repository!.claim({
        cacheKey, auditId, requestedUrl: 'https://example.test/original',
        fetchPolicy: { ...policy, userAgent: 'DifferentBot/1.0' },
        leaseToken: randomUUID(), now: '2026-12-21T10:00:02.000Z', leaseMs: 30_000,
      })).rejects.toThrow('incompatible fetch policy');
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });

  it('reclaims expired leases and rejects completion from the stale worker', async () => {
    const { projectId, auditId } = await createAudit();
    const cacheKey = 'observation:' + auditId + ':stale';
    const firstToken = randomUUID();
    const secondToken = randomUUID();

    try {
      expect(await repository!.claim({
        cacheKey, auditId, requestedUrl: 'https://example.test/stale', fetchPolicy: policy,
        leaseToken: firstToken, now: '2026-12-21T10:00:00.000Z', leaseMs: 1_000,
      })).toMatchObject({ action: 'fetch', leaseToken: firstToken });

      expect(await repository!.claim({
        cacheKey, auditId, requestedUrl: 'https://example.test/stale', fetchPolicy: policy,
        leaseToken: secondToken, now: '2026-12-21T10:00:02.000Z', leaseMs: 5_000,
      })).toMatchObject({ action: 'fetch', leaseToken: secondToken });

      expect(await repository!.complete({
        cacheKey, auditId, leaseToken: firstToken, now: '2026-12-21T10:00:03.000Z',
        response: { status: 200, title: 'Stale response' },
      })).toBe(false);

      expect(await repository!.complete({
        cacheKey, auditId, leaseToken: secondToken, now: '2026-12-21T10:00:03.000Z',
        response: { status: 200, title: 'Fresh response' },
      })).toBe(true);
    } finally {
      await sql!.unsafe('DELETE FROM projects WHERE id=$1::uuid', [projectId]);
    }
  });
});
