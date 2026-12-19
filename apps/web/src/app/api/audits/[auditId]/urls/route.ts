import { createPostgresClient } from '@seo-inspector/database';

import { isAuditId } from '@/lib/audit-progress';
import { parseAuditUrlQuery } from '@/lib/audit-urls';

export const runtime = 'nodejs';

interface AuditUrlRow {
  id: string;
  original_url: string;
  normalized_url: string;
  depth: number;
  crawl_status: string;
  http_status: number | null;
  content_type: string | null;
  redirect_target: string | null;
  robots_allowed: boolean | null;
  skip_reason: string | null;
  failure_reason: string | null;
  discovered_at: Date | string;
  fetched_at: Date | string | null;
  title: string | null;
  meta_description: string | null;
  canonical: string | null;
  meta_robots: string | null;
  html_lang: string | null;
  heading_count: number;
  has_page_snapshot: boolean;
  critical_issues: number;
  errors: number;
  warnings: number;
  notices: number;
  recommendations: number;
}

interface CountRow {
  total: number;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('Database returned an invalid URL timestamp');
  return date.toISOString();
}

/** Returns a filtered, paginated URL inventory with persisted page metadata and issue counts. */
export async function GET(request: Request, context: {
  params: Promise<{ auditId: string }>;
}): Promise<Response> {
  const { auditId } = await context.params;
  if (!isAuditId(auditId)) return Response.json({ error: 'Invalid audit ID' }, { status: 400 });

  const query = parseAuditUrlQuery(new URL(request.url).searchParams);
  if (!query) return Response.json({ error: 'Invalid URL listing query' }, { status: 400 });

  const client = createPostgresClient();
  try {
    const auditRows = await client.unsafe<{ id: string }[]>(
      'SELECT id FROM audits WHERE id = $1::uuid LIMIT 1',
      [auditId],
    );
    if (!auditRows[0]) return Response.json({ error: 'Audit not found' }, { status: 404 });

    const filterValues = [auditId, query.status, query.search || null] as const;
    const countRows = await client.unsafe<CountRow[]>(
      `SELECT COUNT(*)::int AS total
       FROM urls u
       WHERE u.audit_id = $1::uuid
         AND ($2::text IS NULL OR u.crawl_status::text = $2)
         AND ($3::text IS NULL OR POSITION(LOWER($3) IN LOWER(u.normalized_url)) > 0)`,
      [...filterValues],
    );
    const total = countRows[0]?.total ?? 0;

    const rows = await client.unsafe<AuditUrlRow[]>(
      `SELECT
        u.id,
        u.original_url,
        u.normalized_url,
        u.depth,
        u.crawl_status::text AS crawl_status,
        u.http_status,
        u.content_type,
        u.redirect_target,
        u.robots_allowed,
        u.skip_reason,
        u.failure_reason,
        u.discovered_at,
        u.fetched_at,
        p.title,
        p.meta_description,
        p.canonical,
        p.meta_robots,
        p.html_lang,
        COALESCE(jsonb_array_length(p.headings), 0)::int AS heading_count,
        (p.url_id IS NOT NULL) AS has_page_snapshot,
        COALESCE(i.critical_issues, 0)::int AS critical_issues,
        COALESCE(i.errors, 0)::int AS errors,
        COALESCE(i.warnings, 0)::int AS warnings,
        COALESCE(i.notices, 0)::int AS notices,
        COALESCE(i.recommendations, 0)::int AS recommendations
      FROM urls u
      LEFT JOIN page_snapshots p ON p.audit_id = u.audit_id AND p.url_id = u.id
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*) FILTER (WHERE cr.severity = 'critical') AS critical_issues,
          COUNT(*) FILTER (WHERE cr.severity = 'error') AS errors,
          COUNT(*) FILTER (WHERE cr.severity = 'warning') AS warnings,
          COUNT(*) FILTER (WHERE cr.severity = 'notice') AS notices,
          COUNT(*) FILTER (WHERE cr.severity = 'recommendation') AS recommendations
        FROM check_results cr
        WHERE cr.audit_id = u.audit_id
          AND cr.url_id = u.id
          AND cr.status = 'failed'
          AND cr.check_run_id = (
            SELECT latest.id
            FROM check_runs latest
            WHERE latest.audit_id = u.audit_id AND latest.status = 'completed'
            ORDER BY latest.completed_at DESC NULLS LAST, latest.created_at DESC
            LIMIT 1
          )
      ) i ON TRUE
      WHERE u.audit_id = $1::uuid
        AND ($2::text IS NULL OR u.crawl_status::text = $2)
        AND ($3::text IS NULL OR POSITION(LOWER($3) IN LOWER(u.normalized_url)) > 0)
      ORDER BY u.depth ASC, u.normalized_url ASC
      LIMIT $4 OFFSET $5`,
      [...filterValues, query.pageSize, query.offset],
    );

    return Response.json({
      urls: rows.map((row) => ({
        id: row.id,
        url: row.normalized_url,
        originalUrl: row.original_url,
        depth: row.depth,
        status: row.crawl_status,
        httpStatus: row.http_status,
        contentType: row.content_type,
        redirectTarget: row.redirect_target,
        robotsAllowed: row.robots_allowed,
        skipReason: row.skip_reason,
        failureReason: row.failure_reason,
        discoveredAt: toIso(row.discovered_at),
        fetchedAt: toIso(row.fetched_at),
        page: !row.has_page_snapshot
          ? null
          : {
            title: row.title,
            metaDescription: row.meta_description,
            canonical: row.canonical,
            metaRobots: row.meta_robots,
            language: row.html_lang,
            headingCount: row.heading_count,
          },
        issues: {
          critical: row.critical_issues,
          errors: row.errors,
          warnings: row.warnings,
          notices: row.notices,
          recommendations: row.recommendations,
        },
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.ceil(total / query.pageSize),
      },
      filters: { status: query.status, search: query.search },
    });
  } catch {
    return Response.json({ error: 'Unable to read audit URLs' }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
