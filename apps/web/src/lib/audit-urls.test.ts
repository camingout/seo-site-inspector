import { describe, expect, it } from 'vitest';
import { parseAuditUrlQuery } from './audit-urls.js';

describe('audit URL query parsing', () => {
  it('uses safe defaults', () => {
    expect(parseAuditUrlQuery(new URLSearchParams())).toEqual({
      page: 1, pageSize: 25, offset: 0, status: null, search: '',
    });
  });

  it('parses pagination, crawl status, and search', () => {
    expect(parseAuditUrlQuery(new URLSearchParams('page=3&pageSize=10&status=failed&q=example'))).toEqual({
      page: 3, pageSize: 10, offset: 20, status: 'failed', search: 'example',
    });
  });

  it.each([
    'page=0', 'page=-1', 'page=1.5', 'pageSize=0', 'pageSize=101',
    'page=9007199254740991', 'status=unknown',
  ])('rejects invalid query %s', (query) => {
    expect(parseAuditUrlQuery(new URLSearchParams(query))).toBeNull();
  });

  it('rejects search strings longer than 500 characters', () => {
    expect(parseAuditUrlQuery(new URLSearchParams('q=' + 'x'.repeat(501)))).toBeNull();
  });

  it('accepts every supported crawl status', () => {
    for (const status of ['discovered', 'queued', 'processing', 'completed', 'skipped', 'failed']) {
      expect(parseAuditUrlQuery(new URLSearchParams('status=' + status))?.status).toBe(status);
    }
  });
});
