export const auditIssueSeverities = ['critical', 'error', 'warning', 'notice', 'recommendation'] as const;
export type AuditIssueSeverity = (typeof auditIssueSeverities)[number];

export interface AuditIssueQuery {
  page: number;
  pageSize: number;
  offset: number;
  severity: AuditIssueSeverity | null;
}

export function parseAuditIssueQuery(params: URLSearchParams): AuditIssueQuery | null {
  const rawPage = params.get('page');
  const rawPageSize = params.get('pageSize');
  const rawSeverity = params.get('severity');
  const page = rawPage === null ? 1 : Number(rawPage);
  const pageSize = rawPageSize === null ? 50 : Number(rawPageSize);
  const severity = rawSeverity === null ? null : rawSeverity;

  if (!Number.isSafeInteger(page) || page < 1) return null;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) return null;
  if (severity !== null && !auditIssueSeverities.includes(severity as AuditIssueSeverity)) return null;

  const offset = (page - 1) * pageSize;
  if (!Number.isSafeInteger(offset)) return null;

  return { page, pageSize, offset, severity: severity as AuditIssueSeverity | null };
}

/** Stable SQL for URL issue pagination; parameter positions are covered by unit tests. */
/** Bounds evidence payloads before they are returned by the URL issues API. */
export function normalizeIssueEvidence(value: Record<string, unknown> | string): Record<string, unknown> {
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return { unavailable: true };
    }
  }

  const serialized = JSON.stringify(parsed) ?? 'null';
  if (serialized.length > 8_192) {
    return { truncated: true, preview: serialized.slice(0, 8_000) };
  }
  if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return { value: parsed };
}

export const auditIssueListSql = `
  SELECT id, check_id, category, scope::text AS scope, severity::text AS severity,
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
  LIMIT $5 OFFSET $6
`;
