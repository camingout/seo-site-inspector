import { createPostgresClient } from '@seo-inspector/database';

import { isAuditId } from '@/lib/audit-progress';
import { parseAuditIssueQuery } from '@/lib/audit-issues';

export const runtime = 'nodejs';

interface IssueRow {
  id: string;
  check_id: string;
  category: string;
  scope: string;
  severity: string;
  message: string;
  recommendation: string | null;
  evidence: Record<string, unknown> | string;
  created_at: Date | string;
}

interface RunRow {
  id: string;
  checks_version: string;
  completed_at: Date | string | null;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('Database returned an invalid check timestamp');
  return date.toISOString();
}

function safeEvidence(value: Record<string, unknown> | string): Record<string, unknown> {
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return { unavailable: true };
    }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { value: parsed };
  }
  const serialized = JSON.stringify(parsed);
  if (serialized.length <= 8_192) return parsed as Record<string, unknown>;
  return {
    truncated: true,
    preview: serialized.slice(0, 8_000),
  };
}

/** Returns failed checks for one URL from the latest completed check run. */
export async function GET(request: Request, context: {
  params: Promise<{ auditId: string; urlId: string }>;
}): Promise<Response> {
  const { auditId, urlId } = await context.params;
  if (!isAuditId(auditId) || !isAuditId(urlId)) {
    return Response.json({ error: 'Invalid audit or URL ID' }, { status: 400 });
  }

  const query = parseAuditIssueQuery(new URL(request.url).searchParams);
  if (!query) return Response.json({ error: 'Invalid issue listing query' }, { status: 400 });

  const client = createPostgresClient();
  try {
    const urls = await client.unsafe<Array<{ id: string }>>(
      'SELECT id FROM urls WHERE audit_id = $1::uuid AND id = $2::uuid LIMIT 1',
      [auditId, urlId],
    );
    if (!urls[0]) return Response.json({ error: 'URL not found in this audit' }, { status: 404 });

    const runs = await client.unsafe<RunRow[]>(
      `SELECT id, checks_version, completed_at
       FROM check_runs
       WHERE audit_id = $1::uuid AND status = 'completed'
       ORDER BY completed_at DESC NULLS LAST, created_at DESC
       LIMIT 1`,
      [auditId],
    );
    const latestRun = runs[0];
    if (!latestRun) {
      return Response.json({
        checkRun: null,
        issues: [],
        pagination: { page: query.page, pageSize: query.pageSize, total: 0, totalPages: 0 },
      });
    }

    const countRows = await client.unsafe<Array<{ total: number }>>(
      `SELECT COUNT(*)::int AS total
       FROM check_results
       WHERE audit_id = $1::uuid
         AND url_id = $2::uuid
         AND check_run_id = $3::uuid
         AND status = 'failed'
         AND ($4::text IS NULL OR severity::text = $4)`,
      [auditId, urlId, latestRun.id, query.severity],
    );
    const total = countRows[0]?.total ?? 0;

    const rows = await client.unsafe<IssueRow[]>(
      `SELECT id, check_id, category, scope::text AS scope, severity::text AS severity,
              message, recommendation, evidence, created_at
       FROM check_results
       WHERE audit_id = $1::uuid
         AND url_id = $2::uuid
         AND check_run_id = $3::uuid
         AND status = 'failed'
         AND ($4::text IS NULL OR severity::text = $4)
       ORDER BY
         CASE severity
           WHEN 'critical' THEN 1
           WHEN 'error' THEN 2
           WHEN 'warning' THEN 3
           WHEN 'notice' THEN 4
           WHEN 'recommendation' THEN 5
           ELSE 6
         END,
         check_id ASC
       LIMIT $4 OFFSET $5`,
      [auditId, urlId, latestRun.id, query.severity, query.pageSize, query.offset],
    );

    return Response.json({
      checkRun: {
        id: latestRun.id,
        checksVersion: latestRun.checks_version,
        completedAt: toIso(latestRun.completed_at),
      },
      issues: rows.map((row) => ({
        id: row.id,
        checkId: row.check_id,
        category: row.category,
        scope: row.scope,
        severity: row.severity,
        message: row.message,
        recommendation: row.recommendation,
        evidence: safeEvidence(row.evidence),
        createdAt: toIso(row.created_at),
      })),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.ceil(total / query.pageSize),
      },
    });
  } catch {
    return Response.json({ error: 'Unable to read URL issues' }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
