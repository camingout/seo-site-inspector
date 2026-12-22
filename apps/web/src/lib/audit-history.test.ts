import { describe, expect, it } from 'vitest';
import { findActiveAuditId, isAuditActive, isLatestAuditHistoryRequest, parseAuditHistoryQuery } from './audit-history.js';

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

describe('active audit recovery', () => {
  it('selects the newest active audit from the newest-first history', () => {
    expect(findActiveAuditId([
      { id: 'completed-audit', status: 'completed' },
      { id: 'running-audit', status: 'running' },
      { id: 'queued-audit', status: 'queued' },
    ])).toBe('running-audit');
  });

  it('does not auto-select terminal audits', () => {
    expect(findActiveAuditId([
      { id: 'failed-audit', status: 'failed' },
      { id: 'cancelled-audit', status: 'cancelled' },
      { id: 'completed-audit', status: 'completed' },
    ])).toBeNull();
  });
});


describe('audit history request ordering', () => {
  it('accepts only the latest request to update history state', () => {
    expect(isLatestAuditHistoryRequest(3, 3)).toBe(true);
    expect(isLatestAuditHistoryRequest(2, 3)).toBe(false);
  });
});

describe('active audit status', () => {
  it.each(['queued', 'running'])('keeps polling for %s audits', (status) => {
    expect(isAuditActive(status)).toBe(true);
  });

  it.each(['completed', 'failed', 'cancelled', 'unknown'])('stops polling for %s audits', (status) => {
    expect(isAuditActive(status)).toBe(false);
  });
});
