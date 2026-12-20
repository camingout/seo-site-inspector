export interface AuditUrlCounts {
  total: number;
  completed: number;
  skipped: number;
  failed: number;
}

export interface AuditProgress {
  total: number;
  processed: number;
  remaining: number;
  percent: number;
}

export function isAuditId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function calculateAuditProgress(
  status: string,
  counts: AuditUrlCounts,
): AuditProgress {
  const total = Math.max(0, Math.trunc(counts.total));
  const processed = Math.min(
    total,
    Math.max(0, Math.trunc(counts.completed)) +
      Math.max(0, Math.trunc(counts.skipped)) +
      Math.max(0, Math.trunc(counts.failed)),
  );
  const remaining = Math.max(0, total - processed);
  const percent = status === 'completed'
    ? 100
    : total === 0
      ? 0
      : Math.min(100, Math.round((processed / total) * 100));

  return { total, processed, remaining, percent };
}
