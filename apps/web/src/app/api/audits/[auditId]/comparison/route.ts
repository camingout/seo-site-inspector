import { createPostgresClient } from '@seo-inspector/database';
import type { SeoAuditReport } from '@seo-inspector/report-engine';
import { isAuditId } from '@/lib/audit-progress';
import { compareAuditReports } from '@/lib/audit-comparison';

export const runtime = 'nodejs';

interface StoredAuditRow {
  id: string;
  start_url: string;
  created_at: Date | string;
  report: SeoAuditReport | string | null;
  report_kind: 'final_full' | 'provisional_express';
}

function parseReport(value: SeoAuditReport | string | null): SeoAuditReport | null {
  if (!value) return null;
  try {
    const report = typeof value === 'string' ? JSON.parse(value) as SeoAuditReport : value;
    return report && Array.isArray(report.findings) && report.audit && report.healthScore ? report : null;
  } catch {
    return null;
  }
}

function siteKey(value: string): string | null {
  try {
    return new URL(value).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

function iso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString();
}

export async function GET(_request: Request, context: { params: Promise<{ auditId: string }> }): Promise<Response> {
  const { auditId } = await context.params;
  if (!isAuditId(auditId)) return Response.json({ error: 'Invalid audit ID' }, { status: 400 });

  const client = createPostgresClient();
  try {
    const currentRows = await client.unsafe<StoredAuditRow[]>(
      `SELECT a.id, a.start_url, a.created_at,
        COALESCE(r.report, provisional.report) AS report,
        CASE WHEN r.report IS NOT NULL THEN 'final_full' ELSE 'provisional_express' END AS report_kind
      FROM audits a
      LEFT JOIN audit_reports r ON r.audit_id = a.id
      LEFT JOIN LATERAL (
        SELECT report FROM audit_provisional_reports
        WHERE audit_id = a.id ORDER BY generated_at DESC LIMIT 1
      ) provisional ON TRUE
      WHERE a.id = $1::uuid AND (r.report IS NOT NULL OR provisional.report IS NOT NULL)
      LIMIT 1`,
      [auditId],
    );
    const current = currentRows[0];
    if (!current) return Response.json({ error: 'Audit report not found' }, { status: 404 });
    const currentReport = parseReport(current.report);
    if (!currentReport) return Response.json({ error: 'Current audit report is invalid' }, { status: 422 });

    const candidates = await client.unsafe<StoredAuditRow[]>(
      `SELECT a.id, a.start_url, a.created_at,
        COALESCE(r.report, provisional.report) AS report,
        CASE WHEN r.report IS NOT NULL THEN 'final_full' ELSE 'provisional_express' END AS report_kind
      FROM audits a
      LEFT JOIN audit_reports r ON r.audit_id = a.id
      LEFT JOIN LATERAL (
        SELECT report FROM audit_provisional_reports
        WHERE audit_id = a.id ORDER BY generated_at DESC LIMIT 1
      ) provisional ON TRUE
      WHERE a.created_at < $1
        AND a.id <> $2::uuid
        AND (r.report IS NOT NULL OR provisional.report IS NOT NULL)
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT 100`,
      [current.created_at, auditId],
    );
    const key = siteKey(current.start_url);
    const previous = candidates.find((candidate) => siteKey(candidate.start_url) === key);
    if (!previous) return Response.json({ comparison: null, message: 'Для цього сайту ще немає попереднього аудиту зі звітом.' });

    const previousReport = parseReport(previous.report);
    if (!previousReport) return Response.json({ error: 'Previous audit report is invalid' }, { status: 422 });
    const readCheckedUrls = (id: string, kind: 'final_full' | 'provisional_express') =>
      client.unsafe<Array<{ url: string }>>(
        `SELECT requested_url AS url
         FROM crawl_session_pages p
         JOIN audit_crawl_sessions s ON s.id = p.session_id
         WHERE p.audit_id = $1::uuid
           AND s.kind = $2::crawl_session_kind
           AND p.queue_status = 'completed'
         UNION
         SELECT original_url AS url
         FROM urls u
         WHERE u.audit_id = $1::uuid
           AND u.crawl_status = 'completed'
           AND NOT EXISTS (SELECT 1 FROM crawl_session_pages WHERE audit_id = $1::uuid)`,
        [id, kind === 'final_full' ? 'full' : 'express'],
      );
    const [previousUrls, currentUrls] = await Promise.all([
      readCheckedUrls(previous.id, previous.report_kind),
      readCheckedUrls(current.id, current.report_kind),
    ]);
    const comparison = compareAuditReports(
      previousReport,
      currentReport,
      previousUrls.map((row) => row.url),
      currentUrls.map((row) => row.url),
      previous.report_kind,
      current.report_kind,
    );
    return Response.json({
      comparison: {
        ...comparison,
        previousAudit: { ...comparison.previousAudit, createdAt: iso(previous.created_at) },
        currentAudit: { ...comparison.currentAudit, createdAt: iso(current.created_at) },
      },
    });
  } catch {
    return Response.json({ error: 'Unable to compare audits' }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
