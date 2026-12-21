import { describe, expect, it } from 'vitest';
import {
  createPageObservationCacheKey,
  decidePageObservationAccess,
  ownsPageObservationLease,
  type PageFetchPolicy,
} from './page-observation.js';

const policy: PageFetchPolicy = {
  userAgent: 'SEO-Site-Inspector/0.1',
  parserVersion: 'html-parser-v1',
  redirectPolicyVersion: 'redirect-v1',
  maxRedirects: 10,
  requestHeadersFingerprint: 'headers-v1',
  timeoutMs: 10_000,
  maxResponseBytes: 2_000_000,
};

describe('createPageObservationCacheKey', () => {
  it('is deterministic for identical audit, URL and request policy', () => {
    const input = {
      auditId: 'audit-1',
      normalizedRequestedUrl: 'https://example.com/page',
      policy,
    };
    expect(createPageObservationCacheKey(input)).toBe(createPageObservationCacheKey(input));
  });

  it('does not share observations between audits', () => {
    const base = { normalizedRequestedUrl: 'https://example.com/page', policy };
    expect(createPageObservationCacheKey({ ...base, auditId: 'audit-1' }))
      .not.toBe(createPageObservationCacheKey({ ...base, auditId: 'audit-2' }));
  });

  it('does not share observations across incompatible fetch policies', () => {
    const base = { auditId: 'audit-1', normalizedRequestedUrl: 'https://example.com/page' };
    expect(createPageObservationCacheKey({ ...base, policy }))
      .not.toBe(createPageObservationCacheKey({
        ...base,
        policy: { ...policy, userAgent: 'DifferentBot/1.0' },
      }));
  });
});

describe('decidePageObservationAccess', () => {
  it('claims an observation when no cache row exists', () => {
    expect(decidePageObservationAccess({
      current: null,
      now: '2026-12-21T10:00:00.000Z',
      newLeaseToken: 'lease-a',
      leaseDurationMs: 30_000,
    })).toEqual({
      action: 'fetch',
      leaseToken: 'lease-a',
      leaseExpiresAt: '2026-12-21T10:00:30.000Z',
    });
  });

  it('waits while another worker owns an unexpired lease', () => {
    expect(decidePageObservationAccess({
      current: {
        status: 'leased',
        leaseToken: 'lease-a',
        leaseExpiresAt: '2026-12-21T10:00:30.000Z',
        observationId: null,
      },
      now: '2026-12-21T10:00:10.000Z',
      newLeaseToken: 'lease-b',
      leaseDurationMs: 30_000,
    })).toEqual({ action: 'wait' });
  });

  it('reclaims an expired lease with a new fencing token', () => {
    expect(decidePageObservationAccess({
      current: {
        status: 'leased',
        leaseToken: 'lease-a',
        leaseExpiresAt: '2026-12-21T10:00:00.000Z',
        observationId: null,
      },
      now: '2026-12-21T10:00:00.000Z',
      newLeaseToken: 'lease-b',
      leaseDurationMs: 30_000,
    })).toMatchObject({ action: 'fetch', leaseToken: 'lease-b' });
  });

  it('reuses a ready observation without acquiring a lease', () => {
    expect(decidePageObservationAccess({
      current: {
        status: 'ready',
        leaseToken: null,
        leaseExpiresAt: null,
        observationId: 'observation-1',
      },
      now: '2026-12-21T10:00:00.000Z',
      newLeaseToken: 'unused-token',
      leaseDurationMs: 30_000,
    })).toEqual({ action: 'reuse', observationId: 'observation-1' });
  });
});

describe('ownsPageObservationLease', () => {
  it('rejects a stale worker after a lease has been reclaimed', () => {
    const current = {
      status: 'leased' as const,
      leaseToken: 'lease-b',
      leaseExpiresAt: '2026-12-21T10:01:00.000Z',
      observationId: null,
    };
    expect(ownsPageObservationLease(current, 'lease-a')).toBe(false);
    expect(ownsPageObservationLease(current, 'lease-b')).toBe(true);
  });
});
