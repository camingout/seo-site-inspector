import { describe, expect, it } from 'vitest';
import { deriveAuditLifecycle } from './audit-lifecycle.js';

describe('deriveAuditLifecycle', () => {
  it('keeps the audit running while Full Audit runs, even when Express is complete', () => {
    expect(deriveAuditLifecycle({
      expressStatus: 'completed',
      fullStatus: 'running',
      provisionalReportAvailable: true,
      finalReportAvailable: false,
    })).toEqual({
      parentStatus: 'running',
      primaryReportKind: 'provisional_express',
      provisionalReportAvailable: true,
      finalReportAvailable: false,
    });
  });

  it('does not let Express failure fail a queued or running Full Audit', () => {
    for (const fullStatus of ['queued', 'running'] as const) {
      expect(deriveAuditLifecycle({
        expressStatus: 'failed',
        fullStatus,
        provisionalReportAvailable: false,
        finalReportAvailable: false,
      }).parentStatus).toBe('running');
    }
  });

  it('keeps the provisional report available when Full Audit fails', () => {
    expect(deriveAuditLifecycle({
      expressStatus: 'completed',
      fullStatus: 'failed',
      provisionalReportAvailable: true,
      finalReportAvailable: false,
    })).toMatchObject({
      parentStatus: 'failed',
      primaryReportKind: 'provisional_express',
    });
  });

  it('does not expose a completed parent before the final report is persisted', () => {
    expect(deriveAuditLifecycle({
      expressStatus: 'completed',
      fullStatus: 'completed',
      provisionalReportAvailable: true,
      finalReportAvailable: false,
    })).toMatchObject({
      parentStatus: 'running',
      primaryReportKind: 'provisional_express',
    });
  });

  it('makes the final Full report primary and never downgrades it to Express', () => {
    expect(deriveAuditLifecycle({
      expressStatus: 'completed',
      fullStatus: 'completed',
      provisionalReportAvailable: true,
      finalReportAvailable: true,
    })).toMatchObject({
      parentStatus: 'completed',
      primaryReportKind: 'final_full',
    });
  });

  it('does not let a late Express completion downgrade an existing final report', () => {
    expect(deriveAuditLifecycle({
      expressStatus: 'completed',
      fullStatus: 'completed',
      provisionalReportAvailable: true,
      finalReportAvailable: true,
    }).primaryReportKind).toBe('final_full');
  });

  it('preserves Full Audit cancellation independently of Express availability', () => {
    expect(deriveAuditLifecycle({
      expressStatus: 'completed',
      fullStatus: 'cancelled',
      provisionalReportAvailable: true,
      finalReportAvailable: false,
    })).toMatchObject({
      parentStatus: 'cancelled',
      primaryReportKind: 'provisional_express',
    });
  });
});
