import { createPostgresClient } from '@seo-inspector/database';
import { isSameOriginRequest } from '@/lib/audit-request';
import { isAuditId } from '@/lib/audit-progress';

export const runtime = 'nodejs';

export async function POST(
  request: Request,
  context: { params: Promise<{ auditId: string }> },
): Promise<Response> {
  if (!isSameOriginRequest(request)) {
    return Response.json({ error: 'Requests must originate from this application' }, { status: 403 });
  }

  const { auditId } = await context.params;
  if (!isAuditId(auditId)) {
    return Response.json({ error: 'Invalid audit ID' }, { status: 400 });
  }

  const client = createPostgresClient();
  try {
    const result = await client.begin(async (tx) => {
      const audits = await tx.unsafe<Array<{ status: string }>>(
        'SELECT status::text AS status FROM audits WHERE id=$1::uuid FOR UPDATE',
        [auditId],
      );
      const audit = audits[0];
      if (!audit) return { error: 'Audit not found', status: 404 as const };
      if (!['queued', 'running'].includes(audit.status)) {
        return { error: 'This audit is no longer active', status: 409 as const, currentStatus: audit.status };
      }

      const now = new Date().toISOString();
      const reason = 'Cancelled by user';
      // Mark sessions terminal first. Workers only claim new jobs for queued/running sessions.
      await tx.unsafe(
        `UPDATE audit_crawl_sessions
         SET status='cancelled', completed_at=COALESCE(completed_at,$1::timestamptz),
             error_message=$2, updated_at=$1::timestamptz
         WHERE audit_id=$3::uuid AND status IN ('queued','running')`,
        [now, reason, auditId],
      );
      // Pending session jobs are no longer eligible for claiming. Keep already-processing
      // jobs leased; their in-flight request may finish, but cannot revive a cancelled session.
      await tx.unsafe(
        `UPDATE crawl_session_jobs j
         SET status='failed', last_error=$1, completed_at=$2::timestamptz,
             lease_token=NULL, lease_owner=NULL, lease_expires_at=NULL, updated_at=$2::timestamptz
         FROM audit_crawl_sessions s
         WHERE j.session_id=s.id AND s.audit_id=$3::uuid AND j.status='queued'`,
        [reason, now, auditId],
      );
      await tx.unsafe(
        `UPDATE crawl_session_pages
         SET queue_status='skipped', skip_reason=$1
         WHERE audit_id=$2::uuid AND queue_status IN ('discovered','queued')`,
        [reason, auditId],
      );
      // Also close any legacy queue rows from audits created before session queues.
      await tx.unsafe(
        `UPDATE crawl_jobs SET status='failed', last_error=$1, completed_at=$2::timestamptz,
             lease_token=NULL, lease_owner=NULL, lease_expires_at=NULL, updated_at=$2::timestamptz
         WHERE audit_id=$3::uuid AND status='queued'`,
        [reason, now, auditId],
      );
      await tx.unsafe(
        `UPDATE urls SET crawl_status='skipped', skip_reason=$1
         WHERE audit_id=$2::uuid AND crawl_status IN ('discovered','queued')`,
        [reason, auditId],
      );
      await tx.unsafe(
        `UPDATE audits SET status='cancelled', completed_at=$1::timestamptz,
             error_message=$2 WHERE id=$3::uuid AND status IN ('queued','running')`,
        [now, reason, auditId],
      );
      return { cancelled: true as const, status: 'cancelled' as const };
    });

    if ('error' in result) return Response.json(result, { status: result.status });
    return Response.json(result);
  } catch {
    return Response.json({ error: 'Unable to cancel audit' }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
