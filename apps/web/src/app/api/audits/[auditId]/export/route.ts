import { createPostgresClient } from '@seo-inspector/database';
import type { SeoAuditReport } from '@seo-inspector/report-engine';
import { isAuditId } from '@/lib/audit-progress';
import { buildAuditCsv, type AuditExportRow } from '@/lib/audit-export';

export const runtime = 'nodejs';

function toIso(value: Date | string | null): string {
  if (value === null) return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

export async function GET(_request: Request, context: {
  params: Promise<{ auditId: string }>;
}): Promise<Response> {
  const { auditId } = await context.params;
  if (!isAuditId(auditId)) return Response.json({ error: 'Invalid audit ID' }, { status: 400 });

  const client = createPostgresClient();
  try {
    const rows = await client.unsafe<AuditExportRow[]>(
      'SELECT a.start_url, a.mode::text AS mode, a.status::text AS status, a.created_at, a.completed_at, ' +
      'COALESCE(r.report, provisional.report) AS report, ' +
      "CASE WHEN r.report IS NOT NULL THEN 'final_full' WHEN provisional.report IS NOT NULL THEN 'provisional_express' ELSE NULL END AS report_kind " +
      'FROM audits a LEFT JOIN audit_reports r ON r.audit_id = a.id ' +
      'LEFT JOIN LATERAL (SELECT report FROM audit_provisional_reports WHERE audit_id = a.id ORDER BY generated_at DESC LIMIT 1) provisional ON TRUE ' +
      'WHERE a.id = $1::uuid LIMIT 1',
      [auditId],
    );
    const row = rows[0];
    if (!row) return Response.json({ error: 'Audit not found' }, { status: 404 });
    if (!row.report) return Response.json({ error: 'Report is not ready' }, { status: 409 });

    const csv = buildAuditCsv(row);
    const host = new URL(row.start_url).hostname.replace(/[^a-zA-Z0-9.-]/g, '_');
    const date = toIso(row.created_at).slice(0, 10) || 'audit';
    return new Response(csv, {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="seo-audit-${host}-${date}.csv"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch {
    return Response.json({ error: 'Unable to export audit report' }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
