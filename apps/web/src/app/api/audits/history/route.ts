import { createPostgresClient } from '@seo-inspector/database';
import { TEMPLATE_AUDIT_UNSELECTED_REASON } from '@seo-inspector/crawler';
import { parseAuditHistoryQuery } from '@/lib/audit-history';

export const runtime = 'nodejs';

interface AuditHistoryRow {
  id: string;
  start_url: string;
  mode: string;
  status: string;
  created_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  total_urls: number;
  processed_urls: number;
  has_report: boolean;
  health_score: string | number | null;
  report_kind: 'final_full' | 'provisional_express' | null;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid audit timestamp');
  return date.toISOString();
}

/** Returns a bounded, newest-first list of persisted audits. */
export async function GET(request: Request): Promise<Response> {
  const pagination = parseAuditHistoryQuery(new URL(request.url).searchParams);
  if (!pagination) {
    return Response.json({ error: 'Invalid pagination parameters' }, { status: 400 });
  }

  const client = createPostgresClient();
  try {
    const { page, pageSize, offset } = pagination;

    const [rows, totals] = await Promise.all([
      client.unsafe<AuditHistoryRow[]>(
        `SELECT
          a.id,
          a.start_url,
          a.mode::text AS mode,
          a.status::text AS status,
          a.created_at,
          a.started_at,
          a.completed_at,
          COALESCE(u.total_urls, 0)::int AS total_urls,
          COALESCE(u.processed_urls, 0)::int AS processed_urls,
          COALESCE(r.report, provisional.report) IS NOT NULL AS has_report,
          COALESCE(r.report, provisional.report)->'healthScore'->>'overallScore' AS health_score,
          CASE WHEN r.report IS NOT NULL THEN 'final_full'
               WHEN provisional.report IS NOT NULL THEN 'provisional_express' ELSE NULL END AS report_kind
        FROM audits a
        LEFT JOIN audit_reports r ON r.audit_id = a.id
        LEFT JOIN LATERAL (
          SELECT report FROM audit_provisional_reports
          WHERE audit_id = a.id ORDER BY generated_at DESC LIMIT 1
        ) provisional ON TRUE
        LEFT JOIN LATERAL (
          SELECT cs.id
          FROM audit_crawl_sessions cs
          WHERE cs.audit_id = a.id
          ORDER BY CASE cs.kind WHEN 'full' THEN 0 ELSE 1 END
          LIMIT 1
        ) primary_session ON TRUE
        LEFT JOIN LATERAL (
          SELECT
            CASE WHEN primary_session.id IS NOT NULL THEN
              (SELECT COUNT(*) FROM crawl_session_pages p
               WHERE p.session_id = primary_session.id
                 AND (a.configuration->>'auditType' IS DISTINCT FROM 'template_deep'
                   OR p.skip_reason IS DISTINCT FROM $3))
            ELSE
              (SELECT COUNT(*) FROM urls legacy
               WHERE legacy.audit_id = a.id
                 AND (a.configuration->>'auditType' IS DISTINCT FROM 'template_deep'
                   OR legacy.skip_reason IS DISTINCT FROM $3))
            END AS total_urls,
            CASE WHEN primary_session.id IS NOT NULL THEN
              (SELECT COUNT(*) FROM crawl_session_pages p
               WHERE p.session_id = primary_session.id
                 AND (a.configuration->>'auditType' IS DISTINCT FROM 'template_deep'
                   OR p.skip_reason IS DISTINCT FROM $3)
                 AND p.queue_status IN ('completed', 'skipped', 'failed'))
            ELSE
              (SELECT COUNT(*) FROM urls legacy
               WHERE legacy.audit_id = a.id
                 AND (a.configuration->>'auditType' IS DISTINCT FROM 'template_deep'
                   OR legacy.skip_reason IS DISTINCT FROM $3)
                 AND legacy.crawl_status IN ('completed', 'skipped', 'failed'))
            END AS processed_urls
        ) u ON TRUE
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT $1 OFFSET $2`,
        [pageSize, offset, TEMPLATE_AUDIT_UNSELECTED_REASON],
      ),
      client.unsafe<Array<{ total: number }>>('SELECT COUNT(*)::int AS total FROM audits'),
    ]);

    const total = totals[0]?.total ?? 0;
    return Response.json({
      audits: rows.map((row) => ({
        id: row.id,
        siteUrl: row.start_url,
        mode: row.mode,
        status: row.status,
        createdAt: toIso(row.created_at),
        startedAt: toIso(row.started_at),
        completedAt: toIso(row.completed_at),
        totalUrls: row.total_urls,
        processedUrls: row.processed_urls,
        hasReport: row.has_report,
        healthScore: row.health_score === null || row.health_score === '' || !Number.isFinite(Number(row.health_score))
          ? null
          : Number(row.health_score),
        reportKind: row.report_kind,
      })),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.ceil(total / pageSize),
      },
    });
  } catch {
    return Response.json({ error: 'Unable to read audit history' }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
