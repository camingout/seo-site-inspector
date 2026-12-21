import { z } from 'zod';

export const pageFetchPolicySchema = z.object({
  userAgent: z.string().min(1),
  parserVersion: z.string().min(1),
  redirectPolicyVersion: z.string().min(1),
  maxRedirects: z.number().int().nonnegative(),
  requestHeadersFingerprint: z.string().min(1),
  timeoutMs: z.number().int().positive(),
  maxResponseBytes: z.number().int().positive(),
});
export type PageFetchPolicy = z.infer<typeof pageFetchPolicySchema>;

export const pageObservationCacheKeyInputSchema = z.object({
  auditId: z.string().min(1),
  normalizedRequestedUrl: z.string().url(),
  policy: pageFetchPolicySchema,
});
export type PageObservationCacheKeyInput = z.infer<typeof pageObservationCacheKeyInputSchema>;

/**
 * Creates a deterministic cache key for one audit's compatible HTTP request.
 * The policy fields are serialized in a fixed order; callers must supply an
 * already-normalized URL and a fingerprint of any additional request headers.
 */
export function createPageObservationCacheKey(input: PageObservationCacheKeyInput): string {
  const parsed = pageObservationCacheKeyInputSchema.parse(input);
  const policy = parsed.policy;

  return JSON.stringify([
    'page-observation-v1',
    parsed.auditId,
    parsed.normalizedRequestedUrl,
    policy.userAgent,
    policy.parserVersion,
    policy.redirectPolicyVersion,
    policy.maxRedirects,
    policy.requestHeadersFingerprint,
    policy.timeoutMs,
    policy.maxResponseBytes,
  ]);
}

export const pageObservationLeaseSchema = z.object({
  status: z.enum(['leased', 'ready']),
  leaseToken: z.string().min(1).nullable(),
  leaseExpiresAt: z.string().datetime().nullable(),
  observationId: z.string().min(1).nullable(),
}).superRefine((value, context) => {
  if (value.status === 'leased' && (!value.leaseToken || !value.leaseExpiresAt)) {
    context.addIssue({
      code: 'custom',
      message: 'A leased observation requires a lease token and expiry.',
    });
  }
  if (value.status === 'ready' && (!value.observationId || value.leaseToken || value.leaseExpiresAt)) {
    context.addIssue({
      code: 'custom',
      message: 'A ready observation requires an observation ID and no active lease.',
    });
  }
});
export type PageObservationLease = z.infer<typeof pageObservationLeaseSchema>;

export type PageObservationAccessDecision =
  | { action: 'fetch'; leaseToken: string; leaseExpiresAt: string }
  | { action: 'wait' }
  | { action: 'reuse'; observationId: string };

/**
 * Pure decision contract for the cache coordinator. The database adapter must
 * perform this decision atomically and persist the returned lease before I/O.
 * Expired leases may be reclaimed with a fresh fencing token.
 */
export function decidePageObservationAccess(input: {
  current: PageObservationLease | null;
  now: string;
  newLeaseToken: string;
  leaseDurationMs: number;
}): PageObservationAccessDecision {
  const nowMs = Date.parse(z.string().datetime().parse(input.now));
  const token = z.string().min(1).parse(input.newLeaseToken);
  const duration = z.number().int().positive().parse(input.leaseDurationMs);

  if (input.current?.status === 'ready') {
    return { action: 'reuse', observationId: input.current.observationId! };
  }

  if (
    input.current?.status === 'leased'
    && Date.parse(input.current.leaseExpiresAt!) > nowMs
  ) {
    return { action: 'wait' };
  }

  return {
    action: 'fetch',
    leaseToken: token,
    leaseExpiresAt: new Date(nowMs + duration).toISOString(),
  };
}

/**
 * Completion is accepted only from the currently persisted lease owner.
 * A stale worker cannot publish after another worker has reclaimed the lease.
 */
export function ownsPageObservationLease(
  current: PageObservationLease | null,
  submittedLeaseToken: string,
): boolean {
  if (!current || current.status !== 'leased') return false;
  return current.leaseToken === z.string().min(1).parse(submittedLeaseToken);
}
