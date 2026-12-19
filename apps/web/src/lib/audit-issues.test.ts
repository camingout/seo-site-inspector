import { describe, expect, it } from 'vitest';

import { auditIssueListSql, parseAuditIssueQuery } from './audit-issues.js';

describe('auditIssueListSql', () => {
  it('keeps severity, limit, and offset parameter positions distinct', () => {
    expect(auditIssueListSql).toContain('severity::text = $4');
    expect(auditIssueListSql).toContain('LIMIT $5 OFFSET $6');
  });
});

describe('parseAuditIssueQuery', () => {
  it('uses the first page and a bounded default page size', () => {
    expect(parseAuditIssueQuery(new URLSearchParams())).toEqual({
      page: 1,
      pageSize: 50,
      offset: 0,
      severity: null,
    });
  });

  it('accepts valid pagination', () => {
    expect(parseAuditIssueQuery(new URLSearchParams('page=3&pageSize=25'))).toEqual({
      page: 3,
      pageSize: 25,
      offset: 50,
      severity: null,
    });
  });

  it.each(['0', '-1', '1.5', 'NaN', '9007199254740992'])('rejects invalid page %s', (page) => {
    expect(parseAuditIssueQuery(new URLSearchParams({ page }))).toBeNull();
  });

  it.each(['0', '-1', '101', '1.5'])('rejects invalid page size %s', (pageSize) => {
    expect(parseAuditIssueQuery(new URLSearchParams({ pageSize }))).toBeNull();
  });

  it.each(['critical', 'error', 'warning', 'notice', 'recommendation'])('accepts severity %s', (severity) => {
    expect(parseAuditIssueQuery(new URLSearchParams({ severity }))).toMatchObject({ severity });
  });

  it.each(['', 'info', 'CRITICAL', 'all'])('rejects invalid severity %s', (severity) => {
    expect(parseAuditIssueQuery(new URLSearchParams({ severity }))).toBeNull();
  });

  it('rejects an unsafe calculated offset', () => {
    expect(parseAuditIssueQuery(new URLSearchParams('page=9007199254740991&pageSize=100'))).toBeNull();
  });
});
