import type { Sql } from 'postgres';
import { pageFetchPolicySchema, type PageFetchPolicy } from '@seo-inspector/shared';

export interface ClaimPageObservationInput {
  cacheKey: string;
  auditId: string;
  requestedUrl: string;
  fetchPolicy: PageFetchPolicy;
  leaseToken: string;
  now: string;
  leaseMs: number;
}

export type ClaimPageObservationResult =
  | { action: 'fetch'; leaseToken: string; leaseExpiresAt: string }
  | { action: 'wait' }
  | { action: 'reuse'; response: Record<string, unknown> };

function timestamp(value: string, field: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new TypeError(field + ' must be a valid timestamp');
  return parsed;
}

function serialize(value: unknown, field: string): string {
  let result: string | undefined;
  try { result = JSON.stringify(value); } catch {
    throw new TypeError(field + ' must be JSON serializable');
  }
  if (result === undefined) throw new TypeError(field + ' must be JSON serializable');
  return result;
}

function parseJson<T>(value: T | string): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}

/**
 * PostgreSQL-backed, audit-scoped HTTP observation cache.
 *
 * Claim is a single INSERT .. ON CONFLICT statement, so concurrent sessions
 * cannot both acquire the same fetch. Completion is fenced by the current
 * lease token and expiry; an expired worker cannot publish a stale response.
 */
export class PostgresPageObservationRepository {
  constructor(private readonly client: Sql) {}

  async claim(input: ClaimPageObservationInput): Promise<ClaimPageObservationResult> {
    if (!input.cacheKey.trim() || !input.auditId.trim() || !input.requestedUrl.trim()) {
      throw new TypeError('cacheKey, auditId and requestedUrl must be non-empty');
    }
    pageFetchPolicySchema.parse(input.fetchPolicy);
    const nowMs = timestamp(input.now, 'now');
    if (!Number.isInteger(input.leaseMs) || input.leaseMs < 1_000 || input.leaseMs > 3_600_000) {
      throw new RangeError('leaseMs must be between 1000 and 3600000');
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.leaseToken)) {
      throw new TypeError('leaseToken must be a UUID');
    }
    const leaseExpiresAt = new Date(nowMs + input.leaseMs);
    if (!Number.isFinite(leaseExpiresAt.getTime())) throw new RangeError('Lease expiry is outside the supported timestamp range');

    const claimed = await this.client.unsafe<Array<{ cache_key: string }>>(
      `INSERT INTO page_observations
        (cache_key,audit_id,requested_url,fetch_policy,status,lease_token,lease_expires_at,created_at,updated_at)
       VALUES ($1,$2::uuid,$3,$4::text::jsonb,'leased',$5::uuid,$6::timestamptz,$7::timestamptz,$7::timestamptz)
       ON CONFLICT (cache_key) DO UPDATE SET
         status='leased', lease_token=EXCLUDED.lease_token,
         lease_expires_at=EXCLUDED.lease_expires_at, updated_at=EXCLUDED.updated_at
       WHERE page_observations.audit_id=EXCLUDED.audit_id
         AND page_observations.requested_url=EXCLUDED.requested_url
         AND page_observations.fetch_policy=EXCLUDED.fetch_policy
         AND page_observations.status='leased'
         AND page_observations.lease_expires_at <= EXCLUDED.updated_at
       RETURNING cache_key`,
      [input.cacheKey, input.auditId, input.requestedUrl, serialize(input.fetchPolicy, 'fetchPolicy'),
        input.leaseToken, leaseExpiresAt.toISOString(), input.now],
    );
    if (claimed[0]) {
      return { action: 'fetch', leaseToken: input.leaseToken, leaseExpiresAt: leaseExpiresAt.toISOString() };
    }

    const existing = await this.client.unsafe<Array<{
      audit_id: string; requested_url: string; fetch_policy: Record<string, unknown> | string;
      status: string; response: Record<string, unknown> | string | null;
    }>>(
      'SELECT audit_id,requested_url,fetch_policy,status,response FROM page_observations WHERE cache_key=$1',
      [input.cacheKey],
    );
    const row = existing[0];
    if (!row) throw new Error('Page observation claim conflicted but no row was found');
    if (row.audit_id !== input.auditId) throw new Error('Page observation cache key belongs to another audit');
    if (row.requested_url !== input.requestedUrl) {
      throw new Error('Page observation cache key was reused for a different requested URL');
    }
    const storedPolicy = parseJson(row.fetch_policy);
    const policyMatches = storedPolicy.userAgent === input.fetchPolicy.userAgent &&
      storedPolicy.parserVersion === input.fetchPolicy.parserVersion &&
      storedPolicy.redirectPolicyVersion === input.fetchPolicy.redirectPolicyVersion &&
      storedPolicy.maxRedirects === input.fetchPolicy.maxRedirects &&
      storedPolicy.requestHeadersFingerprint === input.fetchPolicy.requestHeadersFingerprint &&
      storedPolicy.timeoutMs === input.fetchPolicy.timeoutMs &&
      storedPolicy.maxResponseBytes === input.fetchPolicy.maxResponseBytes;
    if (!policyMatches) {
      throw new Error('Page observation cache key was reused for an incompatible fetch policy');
    }
    if (row.status === 'ready' && row.response !== null) {
      return { action: 'reuse', response: parseJson(row.response) };
    }
    return { action: 'wait' };
  }

  async complete(input: {
    cacheKey: string; auditId: string; leaseToken: string;
    now: string; response: Record<string, unknown>;
  }): Promise<boolean> {
    timestamp(input.now, 'now');
    const response = serialize(input.response, 'response');
    const rows = await this.client.unsafe<Array<{ cache_key: string }>>(
      `UPDATE page_observations SET status='ready',response=$1::text::jsonb,
         lease_token=NULL,lease_expires_at=NULL,completed_at=$2::timestamptz,updated_at=$2::timestamptz
       WHERE cache_key=$3 AND audit_id=$4::uuid AND status='leased'
         AND lease_token=$5::uuid AND lease_expires_at > $2::timestamptz
       RETURNING cache_key`,
      [response, input.now, input.cacheKey, input.auditId, input.leaseToken],
    );
    return rows.length === 1;
  }

  /** Extends an active lease while a bounded HTTP request is still in flight. */
  async renew(input: {
    cacheKey: string; auditId: string; leaseToken: string; now: string; leaseMs: number;
  }): Promise<boolean> {
    const nowMs = timestamp(input.now, 'now');
    if (!Number.isInteger(input.leaseMs) || input.leaseMs < 1_000 || input.leaseMs > 3_600_000) {
      throw new RangeError('leaseMs must be between 1000 and 3600000');
    }
    const expiresAt = new Date(nowMs + input.leaseMs);
    if (!Number.isFinite(expiresAt.getTime())) throw new RangeError('Lease expiry is outside the supported timestamp range');
    const rows = await this.client.unsafe<Array<{ cache_key: string }>>(
      `UPDATE page_observations SET lease_expires_at=$1::timestamptz,updated_at=$2::timestamptz
       WHERE cache_key=$3 AND audit_id=$4::uuid AND status='leased'
         AND lease_token=$5::uuid AND lease_expires_at > $2::timestamptz
       RETURNING cache_key`,
      [expiresAt.toISOString(), input.now, input.cacheKey, input.auditId, input.leaseToken],
    );
    return rows.length === 1;
  }

  /** Makes a failed fetch immediately reclaimable without deleting its audit record. */
  async abandon(input: {
    cacheKey: string; auditId: string; leaseToken: string; now: string;
  }): Promise<boolean> {
    timestamp(input.now, 'now');
    const rows = await this.client.unsafe<Array<{ cache_key: string }>>(
      `UPDATE page_observations SET lease_expires_at=$1::timestamptz,updated_at=$1::timestamptz
       WHERE cache_key=$2 AND audit_id=$3::uuid AND status='leased'
         AND lease_token=$4::uuid AND lease_expires_at > $1::timestamptz
       RETURNING cache_key`,
      [input.now, input.cacheKey, input.auditId, input.leaseToken],
    );
    return rows.length === 1;
  }
}
