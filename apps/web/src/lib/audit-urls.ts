export const URL_CRAWL_STATUSES = [
  'discovered',
  'queued',
  'processing',
  'completed',
  'skipped',
  'failed',
] as const;

export type UrlCrawlStatus = (typeof URL_CRAWL_STATUSES)[number];

export interface AuditUrlQuery {
  page: number;
  pageSize: number;
  offset: number;
  status: UrlCrawlStatus | null;
  search: string;
}

export function parseAuditUrlQuery(params: URLSearchParams): AuditUrlQuery | null {
  const pageValue = params.get('page') ?? '1';
  const pageSizeValue = params.get('pageSize') ?? '25';
  if (!/^[0-9]+$/.test(pageValue) || !/^[0-9]+$/.test(pageSizeValue)) return null;

  const page = Number(pageValue);
  const pageSize = Number(pageSizeValue);
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize)
    || pageSize < 1 || pageSize > 100) return null;

  const offset = (page - 1) * pageSize;
  if (!Number.isSafeInteger(offset)) return null;

  const statusValue = params.get('status');
  if (statusValue !== null && !URL_CRAWL_STATUSES.includes(statusValue as UrlCrawlStatus)) {
    return null;
  }

  const search = (params.get('q') ?? '').trim();
  if (search.length > 500) return null;

  return {
    page,
    pageSize,
    offset,
    status: statusValue as UrlCrawlStatus | null,
    search,
  };
}
