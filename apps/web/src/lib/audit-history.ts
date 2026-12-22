export interface AuditHistoryQuery {
  page: number;
  pageSize: number;
  offset: number;
}

export function isLatestAuditHistoryRequest(requestId: number, latestRequestId: number): boolean {
  return requestId === latestRequestId;
}

export interface RecoverableAudit {
  id: string;
  status: string;
}

export function isAuditActive(status: string): boolean {
  return status === 'queued' || status === 'running';
}

export function findActiveAuditId(audits: readonly RecoverableAudit[]): string | null {
  return audits.find((audit) => isAuditActive(audit.status))?.id ?? null;
}

export function parseAuditHistoryQuery(params: URLSearchParams): AuditHistoryQuery | null {
  const pageValue = params.get('page') ?? '1';
  const pageSizeValue = params.get('pageSize') ?? '20';
  if (!/^\d+$/.test(pageValue) || !/^\d+$/.test(pageSizeValue)) return null;

  const page = Number(pageValue);
  const pageSize = Number(pageSizeValue);
  if (!Number.isSafeInteger(page) || page < 1 ||
      !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 50) return null;

  const offset = (page - 1) * pageSize;
  if (!Number.isSafeInteger(offset)) return null;
  return { page, pageSize, offset };
}
