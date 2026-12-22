import type { createPostgresClient } from '@seo-inspector/database';

type PostgresClient = ReturnType<typeof createPostgresClient>;

export const AUDIT_RETENTION = {
  completedMaxCount: 5,
  completedMaxAgeDays: 30,
  terminalFailureHours: 24,
  projectBatchSize: 20,
  auditBatchSizePerProject: 100,
} as const;

export interface AuditRetentionResult {
  projectsScanned: number;
  auditsDeleted: number;
}

/**
 * Prunes terminal audit history in bounded, project-scoped transactions.
 *
 * Locking the project row serializes pruning with audit creation (the audit
 * creation route already takes this lock). Audit rows are then locked and
 * their non-cascading optional URL/observation references are nulled before
 * deleting the audit graph.
 */
export async function pruneAuditHistory(
  client: PostgresClient,
  now = new Date(),
): Promise<AuditRetentionResult> {
  if (!Number.isFinite(now.getTime())) throw new TypeError('now must be a valid date');
  const timestamp = now.toISOString();
  let projectsScanned = 0;
  let auditsDeleted = 0;

  const projectRows = await client.unsafe<Array<{ id: string }>>(
    `SELECT p.id
     FROM projects p
     WHERE EXISTS (
       SELECT 1 FROM audits a
       WHERE a.project_id = p.id
         AND NOT EXISTS (
           SELECT 1 FROM audit_crawl_sessions s
           WHERE s.audit_id=a.id AND s.status IN ('queued','running')
         )
         AND NOT EXISTS (
           SELECT 1 FROM crawl_jobs j
           WHERE j.audit_id=a.id AND j.status IN ('queued','processing')
         )
         AND NOT EXISTS (
           SELECT 1 FROM crawl_session_jobs j
           JOIN audit_crawl_sessions s ON s.id=j.session_id
           WHERE s.audit_id=a.id AND j.status IN ('queued','processing')
         )
         AND NOT EXISTS (
           SELECT 1 FROM page_observations o
           WHERE o.audit_id=a.id AND o.status='leased'
         )
         AND (
           (a.status = 'completed' AND (
             COALESCE(a.completed_at, a.created_at) < $1::timestamptz - ($3::int * INTERVAL '1 day')
             OR a.id IN (
               SELECT ranked.id FROM (
                 SELECT id, ROW_NUMBER() OVER (
                   PARTITION BY project_id
                   ORDER BY completed_at DESC NULLS LAST, created_at DESC, id DESC
                 ) AS position
                 FROM audits
                 WHERE project_id = p.id AND status = 'completed'
               ) ranked
               WHERE ranked.position > $4::int
             )
           ))
           OR (a.status IN ('failed','cancelled')
             AND COALESCE(a.completed_at, a.created_at) < $1::timestamptz - ($5::int * INTERVAL '1 hour'))
         )
     )
     ORDER BY p.id
     LIMIT $2`,
    [timestamp, AUDIT_RETENTION.projectBatchSize, AUDIT_RETENTION.completedMaxAgeDays, AUDIT_RETENTION.completedMaxCount, AUDIT_RETENTION.terminalFailureHours],
  );

  for (const project of projectRows) {
    const deleted = await client.begin(async (tx) => {
      // Serialize cleanup for this project and re-evaluate candidates after locking.
      const locked = await tx.unsafe<Array<{ id: string }>>(
        'SELECT id FROM projects WHERE id=$1::uuid FOR UPDATE',
        [project.id],
      );
      if (!locked[0]) return 0;

      const candidates = await tx.unsafe<Array<{ id: string }>>(
        `WITH ranked AS (
           SELECT id, ROW_NUMBER() OVER (
             ORDER BY completed_at DESC NULLS LAST, created_at DESC, id DESC
           ) AS position
           FROM audits
           WHERE project_id=$1::uuid AND status='completed'
         )
         SELECT a.id
         FROM audits a
         LEFT JOIN ranked r ON r.id=a.id
         WHERE a.project_id=$1::uuid
           AND NOT EXISTS (
             SELECT 1 FROM audit_crawl_sessions s
             WHERE s.audit_id=a.id AND s.status IN ('queued','running')
           )
           AND NOT EXISTS (
             SELECT 1 FROM crawl_jobs j
             WHERE j.audit_id=a.id AND j.status IN ('queued','processing')
           )
           AND NOT EXISTS (
             SELECT 1 FROM crawl_session_jobs j
             JOIN audit_crawl_sessions s ON s.id=j.session_id
             WHERE s.audit_id=a.id AND j.status IN ('queued','processing')
           )
           AND NOT EXISTS (
             SELECT 1 FROM page_observations o
             WHERE o.audit_id=a.id AND o.status='leased'
           )
           AND (
             (a.status='completed' AND (
               COALESCE(a.completed_at,a.created_at) < $2::timestamptz - ($4::int * INTERVAL '1 day')
               OR r.position > $5::int
             ))
             OR (a.status IN ('failed','cancelled')
               AND COALESCE(a.completed_at,a.created_at) < $2::timestamptz - ($6::int * INTERVAL '1 hour'))
           )
         ORDER BY COALESCE(a.completed_at,a.created_at),a.created_at,a.id
         LIMIT $3
         FOR UPDATE OF a SKIP LOCKED`,
        [project.id, timestamp, AUDIT_RETENTION.auditBatchSizePerProject, AUDIT_RETENTION.completedMaxAgeDays, AUDIT_RETENTION.completedMaxCount, AUDIT_RETENTION.terminalFailureHours],
      );
      const ids = candidates.map((row) => row.id);
      if (ids.length === 0) return 0;

      // These optional references intentionally use restrictive FKs to retain
      // evidence while a URL exists. Null them before cascading the audit.
      // Handle every candidate in the same transaction (array UUID comparison).
      await tx.unsafe(
        'UPDATE links SET target_url_id=NULL WHERE audit_id=ANY($1::uuid[]) AND target_url_id IS NOT NULL',
        [ids],
      );
      await tx.unsafe(
        'UPDATE check_results SET url_id=NULL WHERE audit_id=ANY($1::uuid[]) AND url_id IS NOT NULL',
        [ids],
      );
      await tx.unsafe(
        'UPDATE sitemap_entries SET url_id=NULL WHERE audit_id=ANY($1::uuid[]) AND url_id IS NOT NULL',
        [ids],
      );
      await tx.unsafe(
        'UPDATE crawl_session_pages SET observation_cache_key=NULL WHERE audit_id=ANY($1::uuid[]) AND observation_cache_key IS NOT NULL',
        [ids],
      );
      const removed = await tx.unsafe<Array<{ id: string }>>(
        'DELETE FROM audits WHERE id=ANY($1::uuid[]) RETURNING id',
        [ids],
      );
      return removed.length;
    });
    projectsScanned += 1;
    auditsDeleted += deleted;
  }

  const result = { projectsScanned, auditsDeleted };
  console.info('[audit-retention] cleanup completed', result);
  return result;
}
