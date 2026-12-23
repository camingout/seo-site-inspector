import { createPostgresClient } from '@seo-inspector/database';
import { TEMPLATE_AUDIT_UNSELECTED_REASON } from '@seo-inspector/crawler';

import { calculateAuditProgress, isAuditId } from '@/lib/audit-progress';

export const runtime = 'nodejs';

interface AuditProgressRow {
  id: string;
  start_url: string;
  mode: string;
  configuration: unknown;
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
  has_final_report: boolean;
  has_sessions: boolean;
  has_provisional_report: boolean;
  provisional_generated_at: Date | string | null;
}

interface SessionProgressRow {
  id: string;
  kind: 'express' | 'full';
  status: string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  error_message: string | null;
  template_diagnostics: unknown;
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
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('Database returned an invalid audit timestamp');
  return date.toISOString();
}

function sessionPayload(session: SessionProgressRow | undefined) {
  if (!session) return null;
  return {
    id: session.id,
    status: session.status,
    startedAt: toIso(session.started_at),
    completedAt: toIso(session.completed_at),
    error: session.error_message,
    templateDiagnostics: Array.isArray(session.template_diagnostics) ? session.template_diagnostics : [],
    progress: calculateAuditProgress(session.status, {
      total: session.total_urls,
      completed: session.completed_urls,
      skipped: session.skipped_urls,
      failed: session.failed_urls,
    }),
    urls: {
      completed: session.completed_urls,
      skipped: session.skipped_urls,
      failed: session.failed_urls,
      discovered: session.discovered_urls,
      queued: session.queued_urls,
      processing: session.processing_urls,
    },
    batches: {
      total: session.total_batches,
      completed: session.completed_batches,
      queued: session.queued_batches,
      processing: session.processing_batches,
      failed: session.failed_batches,
    },
  };
}

/** Returns legacy-compatible and independent Express/Full session progress. */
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
        a.configuration,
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
        EXISTS (SELECT 1 FROM audit_reports r WHERE r.audit_id = a.id) AS has_final_report,
        EXISTS (SELECT 1 FROM audit_crawl_sessions cs WHERE cs.audit_id = a.id) AS has_sessions,
        EXISTS (SELECT 1 FROM audit_provisional_reports pr WHERE pr.audit_id = a.id) AS has_provisional_report,
        (SELECT pr.generated_at FROM audit_provisional_reports pr
          WHERE pr.audit_id = a.id ORDER BY pr.generated_at DESC LIMIT 1) AS provisional_generated_at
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

    const sessionRows = audit.has_sessions
      ? await client.unsafe<SessionProgressRow[]>(
        `SELECT
          cs.id,
          cs.kind::text AS kind,
          cs.status::text AS status,
          cs.started_at,
          cs.completed_at,
          cs.error_message,
          COALESCE(
            (SELECT j.output->-1->'templateAudit'->'diagnostics'
             FROM crawl_session_jobs j
             WHERE j.session_id=cs.id
               AND jsonb_typeof(j.output)='array'
               AND j.output->-1->'templateAudit' IS NOT NULL
             ORDER BY j.batch_number DESC LIMIT 1),
            (SELECT j.output->0->'state'->'templateAudit'->'diagnostics'
             FROM crawl_session_jobs j
             WHERE j.session_id=cs.id
               AND jsonb_typeof(j.output)='array'
               AND j.output->0->'state'->'templateAudit' IS NOT NULL
             ORDER BY j.batch_number LIMIT 1),
            '[]'::jsonb
          ) AS template_diagnostics,
          COALESCE(p.total_urls, 0)::int AS total_urls,
          COALESCE(p.completed_urls, 0)::int AS completed_urls,
          COALESCE(p.skipped_urls, 0)::int AS skipped_urls,
          COALESCE(p.failed_urls, 0)::int AS failed_urls,
          COALESCE(p.discovered_urls, 0)::int AS discovered_urls,
          COALESCE(p.queued_urls, 0)::int AS queued_urls,
          COALESCE(p.processing_urls, 0)::int AS processing_urls,
          COALESCE(j.total_batches, 0)::int AS total_batches,
          COALESCE(j.completed_batches, 0)::int AS completed_batches,
          COALESCE(j.queued_batches, 0)::int AS queued_batches,
          COALESCE(j.processing_batches, 0)::int AS processing_batches,
          COALESCE(j.failed_batches, 0)::int AS failed_batches
        FROM audit_crawl_sessions cs
        LEFT JOIN LATERAL (
          SELECT
            COUNT(*) AS total_urls,
            COUNT(*) FILTER (WHERE queue_status = 'completed') AS completed_urls,
            COUNT(*) FILTER (WHERE queue_status = 'skipped') AS skipped_urls,
            COUNT(*) FILTER (WHERE queue_status = 'failed') AS failed_urls,
            COUNT(*) FILTER (WHERE queue_status = 'discovered') AS discovered_urls,
            COUNT(*) FILTER (WHERE queue_status = 'queued') AS queued_urls,
            COUNT(*) FILTER (WHERE queue_status = 'processing') AS processing_urls
          FROM crawl_session_pages WHERE session_id = cs.id AND skip_reason IS DISTINCT FROM $2
        ) p ON TRUE
        LEFT JOIN LATERAL (
          SELECT
            COUNT(*) AS total_batches,
            COUNT(*) FILTER (WHERE status = 'completed') AS completed_batches,
            COUNT(*) FILTER (WHERE status = 'queued') AS queued_batches,
            COUNT(*) FILTER (WHERE status = 'processing') AS processing_batches,
            COUNT(*) FILTER (WHERE status = 'failed') AS failed_batches
          FROM crawl_session_jobs WHERE session_id = cs.id
        ) j ON TRUE
        WHERE cs.audit_id = $1::uuid
        ORDER BY CASE cs.kind WHEN 'full' THEN 0 ELSE 1 END`,
        [auditId, TEMPLATE_AUDIT_UNSELECTED_REASON],
      )
      : [];

    const express = sessionRows.find((session) => session.kind === 'express');
    const full = sessionRows.find((session) => session.kind === 'full');
    const primarySession = full ?? express;
    const hasSessions = sessionRows.length > 0;
    const status = full
      ? full.status === 'completed'
        ? audit.has_final_report ? 'completed' : 'running'
        : full.status
      : audit.status;
    const counts = hasSessions && primarySession
      ? {
          total: primarySession.total_urls,
          completed: primarySession.completed_urls,
          skipped: primarySession.skipped_urls,
          failed: primarySession.failed_urls,
        }
      : {
          total: audit.total_urls,
          completed: audit.completed_urls,
          skipped: audit.skipped_urls,
          failed: audit.failed_urls,
        };
    const progress = calculateAuditProgress(status, counts);
    let configuration: Record<string, unknown> = {};
    try {
      const rawConfiguration = typeof audit.configuration === 'string'
        ? JSON.parse(audit.configuration) as unknown
        : audit.configuration;
      if (rawConfiguration && typeof rawConfiguration === 'object' && !Array.isArray(rawConfiguration)) {
        configuration = rawConfiguration as Record<string, unknown>;
      }
    } catch {
      // Invalid legacy configuration falls back to the ordinary full-audit label.
    }
    const auditType = configuration.auditType === 'template_deep' ? 'template_deep' : 'full';
    const templateAuditConfig = configuration.templateAudit && typeof configuration.templateAudit === 'object' && !Array.isArray(configuration.templateAudit)
      ? configuration.templateAudit as Record<string, unknown>
      : null;
    const templateAudit = auditType === 'template_deep' && templateAuditConfig
      ? {
          inventoryUrlCount: Number(templateAuditConfig.inventoryUrlCount) || 0,
          selectedUrlCount: Number(templateAuditConfig.selectedUrlCount) || 0,
          templateCount: Array.isArray(templateAuditConfig.templates)
            ? templateAuditConfig.templates.length
            : Number(templateAuditConfig.templateCount) || 0,
        }
      : null;
    const reportKind = audit.has_final_report
      ? 'final_full'
      : audit.has_provisional_report ? 'provisional_express' : null;

    return Response.json({
      audit: {
        id: audit.id,
        siteUrl: audit.start_url,
        mode: audit.mode,
        auditType,
        status,
        createdAt: toIso(audit.created_at),
        startedAt: toIso(audit.started_at),
        completedAt: status === 'completed' ? toIso(audit.completed_at) : null,
      },
      progress,
      templateAudit,
      templateDiagnostics: primarySession?.template_diagnostics && Array.isArray(primarySession.template_diagnostics)
        ? primarySession.template_diagnostics
        : [],
      urls: {
        completed: counts.completed,
        skipped: counts.skipped,
        failed: counts.failed,
        discovered: hasSessions && primarySession ? primarySession.discovered_urls : audit.discovered_urls,
        queued: hasSessions && primarySession ? primarySession.queued_urls : audit.queued_urls,
        processing: hasSessions && primarySession ? primarySession.processing_urls : audit.processing_urls,
      },
      batches: {
        total: hasSessions && primarySession ? primarySession.total_batches : audit.total_batches,
        completed: hasSessions && primarySession ? primarySession.completed_batches : audit.completed_batches,
        queued: hasSessions && primarySession ? primarySession.queued_batches : audit.queued_batches,
        processing: hasSessions && primarySession ? primarySession.processing_batches : audit.processing_batches,
        failed: hasSessions && primarySession ? primarySession.failed_batches : audit.failed_batches,
      },
      sessions: hasSessions ? {
        express: sessionPayload(express),
        full: sessionPayload(full),
      } : null,
      sitemap: {
        validEntries: audit.valid_sitemap_entries,
        invalidEntries: audit.invalid_sitemap_entries,
      },
      hasReport: reportKind !== null,
      reportKind,
      reportGeneratedAt: reportKind === 'final_full'
        ? toIso(audit.completed_at)
        : toIso(audit.provisional_generated_at),
    });
  } catch {
    return Response.json({ error: 'Unable to read audit progress' }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
