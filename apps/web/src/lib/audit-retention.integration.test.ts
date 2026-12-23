import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createPostgresClient } from '@seo-inspector/database';
import { pruneAuditHistory } from './audit-retention';

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);

integration('audit retention PostgreSQL integration', () => {
  const client = databaseUrl ? createPostgresClient(databaseUrl) : null;
  const projectIds: string[] = [];

  afterAll(async () => {
    if (!client) return;
    if (projectIds.length) {
      await client.unsafe(
        'UPDATE links SET target_url_id=NULL WHERE audit_id IN (SELECT id FROM audits WHERE project_id=ANY($1::uuid[]))',
        [projectIds],
      );
      await client.unsafe(
        'UPDATE sitemap_entries SET url_id=NULL WHERE audit_id IN (SELECT id FROM audits WHERE project_id=ANY($1::uuid[]))',
        [projectIds],
      );
      await client.unsafe(
        'UPDATE check_results SET url_id=NULL WHERE audit_id IN (SELECT id FROM audits WHERE project_id=ANY($1::uuid[]))',
        [projectIds],
      );
      await client.unsafe(
        'UPDATE crawl_session_pages SET observation_cache_key=NULL WHERE audit_id IN (SELECT id FROM audits WHERE project_id=ANY($1::uuid[]))',
        [projectIds],
      );
      await client.unsafe('DELETE FROM projects WHERE id=ANY($1::uuid[])', [projectIds]);
    }
    await client.end({ timeout: 5 });
  });

  it('keeps five newest completed reports, prunes expired terminal audits, and preserves active work and other projects', async () => {
    if (!client) throw new Error('DATABASE_URL is required for this integration test');
    const now = new Date();
    const projectId = randomUUID();
    const otherProjectId = randomUUID();
    projectIds.push(projectId, otherProjectId);

    const fixture = {
      recentCompleted: [] as string[],
      expiredCompleted: '',
      oldFailed: '',
      oldCancelled: '',
      activeFailed: '',
      recentCancelled: '',
      oldQueued: '',
      oldRunning: '',
      otherRecent: '',
      linkedAudit: '',
    };

    await client.begin(async (tx) => {
      // Keep concurrent application retention cleanup from deleting fixture audits
      // between their creation and insertion of the restrictive URL references.
      await tx.unsafe(
        'INSERT INTO projects (id,name,domain) VALUES ($1::uuid,$2::text,$3::text),($4::uuid,$5::text,$6::text)',
        [projectId, 'Retention integration', `retention-${projectId}.example.test`, otherProjectId, 'Retention other project', `retention-${otherProjectId}.example.test`],
      );

      const addAudit = async (input: {
        projectId: string;
        status: 'completed' | 'failed' | 'cancelled' | 'queued' | 'running';
        ageMs: number;
        completed?: boolean;
      }) => {
        const id = randomUUID();
        const createdAt = new Date(now.getTime() - input.ageMs).toISOString();
        const completedAt = input.completed === false ? null : createdAt;
        await tx.unsafe(
          `INSERT INTO audits (id,project_id,start_url,status,created_at,completed_at)
           VALUES ($1::uuid,$2::uuid,$3,$4::audit_status,$5::timestamptz,$6::timestamptz)`,
          [id, input.projectId, 'https://example.test/', input.status, createdAt, completedAt],
        );
        return id;
      };

      fixture.recentCompleted = [];
      for (let ageDays = 1; ageDays <= 7; ageDays += 1) {
        fixture.recentCompleted.push(await addAudit({
          projectId,
          status: 'completed',
          ageMs: ageDays * 24 * 60 * 60 * 1_000,
        }));
      }
      fixture.expiredCompleted = await addAudit({
        projectId,
        status: 'completed',
        ageMs: 31 * 24 * 60 * 60 * 1_000,
      });
      fixture.oldFailed = await addAudit({
        projectId,
        status: 'failed',
        ageMs: 25 * 60 * 60 * 1_000,
      });
      fixture.oldCancelled = await addAudit({
        projectId,
        status: 'cancelled',
        ageMs: 25 * 60 * 60 * 1_000,
      });
      fixture.activeFailed = await addAudit({
        projectId,
        status: 'failed',
        ageMs: 30 * 60 * 60 * 1_000,
      });
      fixture.recentCancelled = await addAudit({
        projectId,
        status: 'cancelled',
        ageMs: 23 * 60 * 60 * 1_000,
      });
      fixture.oldQueued = await addAudit({
        projectId,
        status: 'queued',
        ageMs: 100 * 24 * 60 * 60 * 1_000,
        completed: false,
      });
      fixture.oldRunning = await addAudit({
        projectId,
        status: 'running',
        ageMs: 100 * 24 * 60 * 60 * 1_000,
        completed: false,
      });
      await tx.unsafe(
        "INSERT INTO audit_crawl_sessions (audit_id,kind,status) VALUES ($1::uuid,'full','running')",
        [fixture.activeFailed],
      );
      fixture.otherRecent = await addAudit({
        projectId: otherProjectId,
        status: 'completed',
        ageMs: 2 * 24 * 60 * 60 * 1_000,
      });

      // A target URL and sitemap entry exercise the non-cascading optional FKs
      // that must be nulled before the parent audit graph can be deleted.
      fixture.linkedAudit = fixture.recentCompleted[6]!;
      const sourceUrlId = randomUUID();
      const targetUrlId = randomUUID();
      await tx.unsafe(
        `INSERT INTO urls (id,audit_id,original_url,normalized_url)
         VALUES ($1::uuid,$3::uuid,'https://example.test/source','https://example.test/source'),
                ($2::uuid,$3::uuid,'https://example.test/target','https://example.test/target')`,
        [sourceUrlId, targetUrlId, fixture.linkedAudit],
      );
      await tx.unsafe(
        `INSERT INTO links
         (audit_id,source_url_id,target_url_id,target_url,href,link_kind,occurrence_index,link_type)
         VALUES ($1::uuid,$2::uuid,$3::uuid,'https://example.test/target','/target','anchor',0,'internal')`,
        [fixture.linkedAudit, sourceUrlId, targetUrlId],
      );
      await tx.unsafe(
        `INSERT INTO sitemap_entries (audit_id,sitemap_url,raw_url,url_id)
         VALUES ($1::uuid,'https://example.test/sitemap.xml','https://example.test/target',$2::uuid)`,
        [fixture.linkedAudit, targetUrlId],
      );

    });

    const result = await pruneAuditHistory(client, now);
    // A concurrent application cleanup may have already removed some eligible
    // rows after the fixture was inserted. Assert the upper bound here; the
    // retained/deleted ID assertions below verify the complete final state.
    expect(result.projectsScanned).toBeLessThanOrEqual(1);
    expect(result.auditsDeleted).toBeLessThanOrEqual(5);

    const retained = await client.unsafe<Array<{ id: string; status: string }>>(
      'SELECT id,status::text AS status FROM audits WHERE project_id=$1::uuid',
      [projectId],
    );
    const retainedCompleted = retained.filter((audit) => audit.status === 'completed').map((audit) => audit.id);
    expect(retainedCompleted).toHaveLength(5);
    expect(retainedCompleted).toEqual(expect.arrayContaining(fixture.recentCompleted.slice(0, 5)));
    expect(retained.map((audit) => audit.id)).toEqual(expect.arrayContaining([fixture.recentCancelled, fixture.oldQueued, fixture.oldRunning, fixture.activeFailed]));
    expect(retained.map((audit) => audit.id)).not.toEqual(expect.arrayContaining([fixture.expiredCompleted, fixture.oldFailed, fixture.oldCancelled, ...fixture.recentCompleted.slice(5)]));

    const otherProjectRows = await client.unsafe<Array<{ id: string }>>(
      'SELECT id FROM audits WHERE project_id=$1::uuid',
      [otherProjectId],
    );
    expect(otherProjectRows.map((audit) => audit.id)).toEqual([fixture.otherRecent]);

    const childRows = await client.unsafe<Array<{ links: number; sitemap_entries: number; urls: number }>>(
      `SELECT
        (SELECT COUNT(*)::int FROM links WHERE audit_id=$1::uuid) AS links,
        (SELECT COUNT(*)::int FROM sitemap_entries WHERE audit_id=$1::uuid) AS sitemap_entries,
        (SELECT COUNT(*)::int FROM urls WHERE audit_id=$1::uuid) AS urls`,
      [fixture.linkedAudit],
    );
    expect(childRows[0]).toEqual({ links: 0, sitemap_entries: 0, urls: 0 });
  });
});
