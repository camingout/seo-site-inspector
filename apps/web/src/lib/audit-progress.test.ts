import { describe, expect, it } from 'vitest';
import { calculateAuditProgress, isAuditId } from './audit-progress.js';

describe('audit progress', () => {
  it('calculates processed and remaining URLs', () => {
    expect(calculateAuditProgress('running', {
      total: 100,
      completed: 60,
      skipped: 5,
      failed: 3,
    })).toEqual({ total: 100, processed: 68, remaining: 32, percent: 68 });
  });

  it('reports a completed audit as 100 percent', () => {
    expect(calculateAuditProgress('completed', {
      total: 0,
      completed: 0,
      skipped: 0,
      failed: 0,
    })).toEqual({ total: 0, processed: 0, remaining: 0, percent: 100 });
  });

  it('does not exceed the known URL total', () => {
    expect(calculateAuditProgress('running', {
      total: 2,
      completed: 3,
      skipped: 0,
      failed: 0,
    })).toEqual({ total: 2, processed: 2, remaining: 0, percent: 100 });
  });
});

describe('audit id validation', () => {
  it('accepts UUIDs and rejects malformed route values', () => {
    expect(isAuditId('7d444840-9dc0-11d1-b245-5ffdce74fad2')).toBe(true);
    expect(isAuditId('../../worker')).toBe(false);
    expect(isAuditId('not-a-uuid')).toBe(false);
  });
});
