import { describe, expect, it } from 'vitest';

import { parseAuditIssueQuery } from './audit-issues.js';

describe('parseAuditIssueQuery', () => {
  it('uses the first page and a bounded default page size', () => {
    expect(parseAuditIssueQuery(new URLSearchParams())).toEqual({
      page: 1,
      pageSize: 50,
      offset: 0,
    });
  });

  it('accepts valid pagination', () => {
    expect(parseAuditIssueQuery(new URLSearchParams('page=3&pageSize=25'))).toEqual({
      page: 3,
      pageSize: 25,
      offset: 50,
    });
  });

  it.each(['0', '-1', '1.5', 'NaN', '9007199254740992'])('rejects invalid page %s', (page) => {
    expect(parseAuditIssueQuery(new URLSearchParams({ page }))).toBeNull();
  });

  it.each(['0', '-1', '101', '1.5'])('rejects invalid page size %s', (pageSize) => {
    expect(parseAuditIssueQuery(new URLSearchParams({ pageSize }))).toBeNull();
  });

  it('rejects an unsafe calculated offset', () => {
    expect(parseAuditIssueQuery(new URLSearchParams('page=9007199254740991&pageSize=100'))).toBeNull();
  });
});
