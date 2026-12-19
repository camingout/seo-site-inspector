import { createPostgresClient } from '@seo-inspector/database';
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
          EXISTS (SELECT 1 FROM audit_reports r WHERE r.audit_id = a.id) AS has_report
        FROM audits a
        LEFT JOIN LATERAL (
          SELECT
            COUNT(*) AS total_urls,
            COUNT(*) FILTER (WHERE crawl_status IN ('completed', 'skipped', 'failed')) AS processed_urls
          FROM urls WHERE audit_id = a.id
        ) u ON TRUE
        ORDER BY a.created_at DESC, a.id DESC
        LIMIT $1 OFFSET $2`,
        [pageSize, offset],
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
