import { describe, expect, it } from 'vitest';

import { auditIssueListSql, normalizeIssueEvidence, parseAuditIssueQuery } from './audit-issues.js';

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


describe('normalizeIssueEvidence', () => {
  it('parses JSON objects', () => {
    expect(normalizeIssueEvidence('{"selector":"h1"}')).toEqual({ selector: 'h1' });
  });

  it('marks malformed JSON as unavailable', () => {
    expect(normalizeIssueEvidence('{invalid')).toEqual({ unavailable: true });
  });

  it('wraps primitive and array evidence', () => {
    expect(normalizeIssueEvidence('"plain text"')).toEqual({ value: 'plain text' });
    expect(normalizeIssueEvidence('[1,2]')).toEqual({ value: [1, 2] });
  });

  it('bounds large evidence regardless of its JSON type', () => {
    const largeString = JSON.stringify('x'.repeat(9_000));
    const result = normalizeIssueEvidence(largeString);
    expect(result.truncated).toBe(true);
    expect(String(result.preview).length).toBe(8_000);
  });
});
