import { createPostgresClient } from '@seo-inspector/database';

import { calculateAuditProgress, isAuditId } from '@/lib/audit-progress';

export const runtime = 'nodejs';

interface AuditProgressRow {
  id: string;
  start_url: string;
  mode: string;
  status: string;
  created_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  total_urls: number;
  completed_urls: number;
  skipped_urls: number;
  failed_urls: number;
  discovered_urls: number;
  queued_urls: number;
  processing_urls: number;
  total_batches: number;
  completed_batches: number;
  queued_batches: number;
  processing_batches: number;
  failed_batches: number;
  valid_sitemap_entries: number;
  invalid_sitemap_entries: number;
  has_report: boolean;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('Database returned an invalid audit timestamp');
  return date.toISOString();
}

/**
 * Returns aggregate progress for one audit. Counts are read from the normalized
 * URL/job tables, so newly discovered URLs are reflected on every poll.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ auditId: string }> },
): Promise<Response> {
  const { auditId } = await context.params;
  if (!isAuditId(auditId)) {
    return Response.json({ error: 'Invalid audit ID' }, { status: 400 });
  }

  const client = createPostgresClient();
  try {
    const rows = await client.unsafe<AuditProgressRow[]>(
      `SELECT
        a.id,
        a.start_url,
        a.mode::text AS mode,
        a.status::text AS status,
        a.created_at,
        a.started_at,
        a.completed_at,
        COALESCE(u.total_urls, 0)::int AS total_urls,
        COALESCE(u.completed_urls, 0)::int AS completed_urls,
        COALESCE(u.skipped_urls, 0)::int AS skipped_urls,
        COALESCE(u.failed_urls, 0)::int AS failed_urls,
        COALESCE(u.discovered_urls, 0)::int AS discovered_urls,
        COALESCE(u.queued_urls, 0)::int AS queued_urls,
        COALESCE(u.processing_urls, 0)::int AS processing_urls,
        COALESCE(j.total_batches, 0)::int AS total_batches,
        COALESCE(j.completed_batches, 0)::int AS completed_batches,
        COALESCE(j.queued_batches, 0)::int AS queued_batches,
        COALESCE(j.processing_batches, 0)::int AS processing_batches,
        COALESCE(j.failed_batches, 0)::int AS failed_batches,
        COALESCE(s.valid_entries, 0)::int AS valid_sitemap_entries,
        COALESCE(s.invalid_entries, 0)::int AS invalid_sitemap_entries,
        EXISTS (SELECT 1 FROM audit_reports r WHERE r.audit_id = a.id) AS has_report
      FROM audits a
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*) AS total_urls,
          COUNT(*) FILTER (WHERE crawl_status = 'completed') AS completed_urls,
          COUNT(*) FILTER (WHERE crawl_status = 'skipped') AS skipped_urls,
          COUNT(*) FILTER (WHERE crawl_status = 'failed') AS failed_urls,
          COUNT(*) FILTER (WHERE crawl_status = 'discovered') AS discovered_urls,
          COUNT(*) FILTER (WHERE crawl_status = 'queued') AS queued_urls,
          COUNT(*) FILTER (WHERE crawl_status = 'processing') AS processing_urls
        FROM urls WHERE audit_id = a.id
      ) u ON TRUE
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*) AS total_batches,
          COUNT(*) FILTER (WHERE status = 'completed') AS completed_batches,
          COUNT(*) FILTER (WHERE status = 'queued') AS queued_batches,
          COUNT(*) FILTER (WHERE status = 'processing') AS processing_batches,
          COUNT(*) FILTER (WHERE status = 'failed') AS failed_batches
        FROM crawl_jobs WHERE audit_id = a.id
      ) j ON TRUE
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*) FILTER (WHERE status = 'valid') AS valid_entries,
          COUNT(*) FILTER (WHERE status = 'invalid') AS invalid_entries
        FROM sitemap_entries WHERE audit_id = a.id
      ) s ON TRUE
      WHERE a.id = $1::uuid
      LIMIT 1`,
      [auditId],
    );

    const audit = rows[0];
    if (!audit) return Response.json({ error: 'Audit not found' }, { status: 404 });

    const progress = calculateAuditProgress(audit.status, {
      total: audit.total_urls,
      completed: audit.completed_urls,
      skipped: audit.skipped_urls,
      failed: audit.failed_urls,
    });

    return Response.json({
      audit: {
        id: audit.id,
        siteUrl: audit.start_url,
        mode: audit.mode,
        status: audit.status,
        createdAt: toIso(audit.created_at),
        startedAt: toIso(audit.started_at),
        completedAt: toIso(audit.completed_at),
      },
      progress,
      urls: {
        completed: audit.completed_urls,
        skipped: audit.skipped_urls,
        failed: audit.failed_urls,
        discovered: audit.discovered_urls,
        queued: audit.queued_urls,
        processing: audit.processing_urls,
      },
      batches: {
        total: audit.total_batches,
        completed: audit.completed_batches,
        queued: audit.queued_batches,
        processing: audit.processing_batches,
        failed: audit.failed_batches,
      },
      sitemap: {
        validEntries: audit.valid_sitemap_entries,
        invalidEntries: audit.invalid_sitemap_entries,
      },
      hasReport: audit.has_report,
    });
  } catch {
    return Response.json({ error: 'Unable to read audit progress' }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
