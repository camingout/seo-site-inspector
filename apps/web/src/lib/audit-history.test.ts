import { describe, expect, it } from 'vitest';
import { parseAuditHistoryQuery } from './audit-history.js';

describe('audit history query parsing', () => {
  it('uses safe defaults', () => {
    expect(parseAuditHistoryQuery(new URLSearchParams())).toEqual({
      page: 1,
      pageSize: 20,
      offset: 0,
    });
  });

  it('parses a valid page and bounded page size', () => {
    expect(parseAuditHistoryQuery(new URLSearchParams('page=3&pageSize=10'))).toEqual({
      page: 3,
      pageSize: 10,
      offset: 20,
    });
  });

  it.each(['page=0', 'page=-1', 'page=1.5', 'pageSize=0', 'pageSize=51', 'page=9007199254740991'])(
    'rejects invalid query %s',
    (query) => {
      expect(parseAuditHistoryQuery(new URLSearchParams(query))).toBeNull();
    },
  );
});
