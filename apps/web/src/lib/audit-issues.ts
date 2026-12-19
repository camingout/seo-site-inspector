export interface AuditIssueQuery {
  page: number;
  pageSize: number;
  offset: number;
}

export function parseAuditIssueQuery(params: URLSearchParams): AuditIssueQuery | null {
  const rawPage = params.get('page');
  const rawPageSize = params.get('pageSize');
  const page = rawPage === null ? 1 : Number(rawPage);
  const pageSize = rawPageSize === null ? 50 : Number(rawPageSize);

  if (!Number.isSafeInteger(page) || page < 1) return null;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) return null;

  const offset = (page - 1) * pageSize;
  if (!Number.isSafeInteger(offset)) return null;

  return { page, pageSize, offset };
}
