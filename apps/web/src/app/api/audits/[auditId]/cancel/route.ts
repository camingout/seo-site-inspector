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
      if (!audit) return { error: 'Audit not found', httpStatus: 404 as const };
      if (!['queued', 'running'].includes(audit.status)) {
        return { error: 'This audit is no longer active', httpStatus: 409 as const, currentStatus: audit.status };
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
      // Workers claim jobs only while their parent session (or legacy audit) is
      // queued/running. Keeping queue rows and leases untouched avoids racing a
      // batch that is already in flight; the terminal status gates all new claims.
      await tx.unsafe(
        `UPDATE audits SET status='cancelled', completed_at=$1::timestamptz,
             error_message=$2 WHERE id=$3::uuid AND status IN ('queued','running')`,
        [now, reason, auditId],
      );
      return { cancelled: true as const, status: 'cancelled' as const };
    });

    if ('error' in result) return Response.json(result, { status: result.httpStatus ?? 500 });
    return Response.json(result);
  } catch {
    return Response.json({ error: 'Unable to cancel audit' }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
