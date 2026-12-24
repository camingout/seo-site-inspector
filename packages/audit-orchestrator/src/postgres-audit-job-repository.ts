import type { Sql } from 'postgres';
import type { CrawlSessionState } from '@seo-inspector/crawler';
import { projectCrawlOutput } from './postgres-crawl-projector.js';
import { restoreCrawlSessionState, type CrawlPersistenceOutput } from './crawl-persistence.js';
import type {
  AuditJob, AuditJobRepository, ClaimAuditJobInput, CompleteAuditJobInput,
  EnqueueAuditJobInput, FailAuditJobInput, RenewAuditJobLeaseInput,
} from './job-types.js';

interface CrawlJobRow {
  id: string; audit_id: string; batch_number: number;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  payload: Record<string, unknown> | string; output: unknown[] | string;
  retry_count: number; max_attempts: number; available_at: Date | string;
  lease_token: string | null; lease_owner: string | null;
  lease_expires_at: Date | string | null; last_error: string | null;
  created_at: Date | string; updated_at: Date | string; completed_at: Date | string | null;
}

function toIso(value: Date | string | null): string | null {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('Database returned an invalid timestamp');
  return date.toISOString();
}
function parseJsonColumn<T>(value: T | string): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}
function mapJob<Payload>(row: CrawlJobRow): AuditJob<Payload> {
  return {
    id: row.id, auditId: row.audit_id, batchNumber: row.batch_number,
    status: row.status, payload: parseJsonColumn(row.payload) as Payload, attempts: row.retry_count,
    maxAttempts: row.max_attempts, availableAt: toIso(row.available_at)!,
    leaseToken: row.lease_token, leaseOwner: row.lease_owner,
    leaseExpiresAt: toIso(row.lease_expires_at), lastError: row.last_error,
    createdAt: toIso(row.created_at)!, updatedAt: toIso(row.updated_at)!,
    completedAt: toIso(row.completed_at),
  };
}
function json(value: unknown, field: string): string {
  let serialized: string | undefined;
  try { serialized = JSON.stringify(value); } catch {
    throw new TypeError(field + ' must be JSON serializable');
  }
  if (serialized === undefined) throw new TypeError(field + ' must be JSON serializable');
  return serialized;
}
function validTime(value: string, field: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new TypeError(field + ' must be a valid timestamp');
  return parsed;
}
function expiry(now: string, leaseMs: number): string {
  const timestamp = validTime(now, 'now');
  if (!Number.isInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 3_600_000) {
    throw new RangeError('leaseMs must be between 1000 and 3600000');
  }
  const result = new Date(timestamp + leaseMs);
  if (!Number.isFinite(result.getTime())) throw new RangeError('Lease expiry is outside the supported timestamp range');
  return result.toISOString();
}

/** Durable queue adapter. Lease-token checks fence every worker-owned mutation. */
export class PostgresAuditJobRepository<Payload = unknown, Output = unknown>
implements AuditJobRepository<Payload, Output> {
  constructor(private readonly client: Sql) {}

  async enqueue(input: EnqueueAuditJobInput<Payload, Output>): Promise<AuditJob<Payload>> {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const availableAt = input.availableAt ?? createdAt;
    validTime(createdAt, 'createdAt');
    validTime(availableAt, 'availableAt');
    const maxAttempts = input.maxAttempts ?? 3;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) {
      throw new RangeError('maxAttempts must be an integer between 1 and 100');
    }
    const payload = json(input.payload, 'payload');
    const output = input.initialOutput === undefined ? '[]' : json([input.initialOutput], 'initialOutput');
    return this.client.begin(async (tx) => {
      const auditRows = await tx.unsafe<Array<{ status: string }>>(
        'SELECT status FROM audits WHERE id=$1::uuid FOR UPDATE',
        [input.auditId],
      );
      if (!auditRows[0] || !['queued', 'running'].includes(auditRows[0].status)) {
        throw new Error('Audit is missing or no longer accepts crawl jobs');
      }
      const existingJobs = await tx.unsafe<CrawlJobRow[]>(
        'SELECT * FROM crawl_jobs WHERE audit_id=$1::uuid AND batch_number=1 LIMIT 1',
        [input.auditId],
      );
      if (existingJobs[0]) return mapJob<Payload>(existingJobs[0]);
      await tx.unsafe(
        'UPDATE audits SET status=\'running\',started_at=COALESCE(started_at,$1::timestamptz),error_message=NULL WHERE id=$2::uuid',
        [createdAt, input.auditId],
      );
      const rows = await tx.unsafe<CrawlJobRow[]>(
        'INSERT INTO crawl_jobs (id,audit_id,batch_number,status,payload,output,retry_count,max_attempts,available_at,created_at,updated_at) VALUES ($1::uuid,$2::uuid,1,\'queued\',$3::text::jsonb,$4::text::jsonb,0,$5,$6::timestamptz,$7::timestamptz,$7::timestamptz) RETURNING *',
        [input.id, input.auditId, payload, output, maxAttempts, availableAt, createdAt],
      );
      if (!rows[0]) throw new Error('PostgreSQL did not return the inserted audit job');
      if (input.initialOutput && typeof input.initialOutput === 'object' && (input.initialOutput as { kind?: unknown }).kind === 'initialization') {
        await projectCrawlOutput(tx, input.auditId, input.initialOutput as unknown as CrawlPersistenceOutput, createdAt);
      }
      return mapJob<Payload>(rows[0]);
    });
  }

  async claimNext(input: ClaimAuditJobInput): Promise<AuditJob<Payload> | null> {
    validTime(input.now, 'now');
    if (!input.workerId.trim()) throw new TypeError('workerId must be non-empty');
    const leaseExpiresAt = expiry(input.now, input.leaseMs);
    const leaseToken = globalThis.crypto.randomUUID();
    return this.client.begin(async (tx) => {
      await tx.unsafe(
        'UPDATE crawl_jobs AS j SET status=\'failed\',last_error=COALESCE(last_error,$1),lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,updated_at=$2::timestamptz WHERE j.status=\'processing\' AND j.lease_expires_at <= $2::timestamptz AND j.retry_count >= j.max_attempts AND EXISTS (SELECT 1 FROM audits a WHERE a.id=j.audit_id AND a.status=\'running\')',
        ['Worker lease expired after maximum attempts', input.now],
      );
      await tx.unsafe(
        `UPDATE audits AS a SET status='failed',completed_at=$1::timestamptz,
          error_message=COALESCE(a.error_message,'Crawl worker lease expired after maximum attempts')
         WHERE a.status='running'
           AND EXISTS (SELECT 1 FROM crawl_jobs j WHERE j.audit_id=a.id AND j.status='failed')
           AND NOT EXISTS (SELECT 1 FROM crawl_jobs j WHERE j.audit_id=a.id AND j.status IN ('queued','processing'))`,
        [input.now],
      );
      const candidates = await tx.unsafe<CrawlJobRow[]>(
        'SELECT j.* FROM crawl_jobs j JOIN audits a ON a.id=j.audit_id AND a.status=\'running\' WHERE (j.status=\'queued\' AND j.available_at <= $1::timestamptz) OR (j.status=\'processing\' AND j.lease_expires_at <= $1::timestamptz AND j.retry_count < j.max_attempts) ORDER BY j.available_at,j.created_at,j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED',
        [input.now],
      );
      const candidate = candidates[0];
      if (!candidate) return null;
      const rows = await tx.unsafe<CrawlJobRow[]>(
        'UPDATE crawl_jobs SET status=\'processing\',retry_count=retry_count+1,lease_token=$1::uuid,lease_owner=$2,lease_expires_at=$3::timestamptz,started_at=COALESCE(started_at,$4::timestamptz),updated_at=$4::timestamptz WHERE id=$5::uuid RETURNING *',
        [leaseToken, input.workerId, leaseExpiresAt, input.now, candidate.id],
      );
      if (!rows[0]) throw new Error('Claimed audit job disappeared inside transaction');
      return mapJob<Payload>(rows[0]);
    });
  }

  async isLeaseActive(input: { jobId: string; leaseToken: string; workerId: string; now: string }): Promise<boolean> {
    validTime(input.now, 'now');
    const rows = await this.client.unsafe<Array<{ active: boolean }>>(
      `SELECT EXISTS (
         SELECT 1 FROM crawl_jobs j
         JOIN audits a ON a.id=j.audit_id
         WHERE j.id=$1::uuid AND j.status='processing'
           AND j.lease_token=$2::uuid AND j.lease_owner=$3
           AND j.lease_expires_at > $4::timestamptz AND a.status='running'
       ) AS active`,
      [input.jobId, input.leaseToken, input.workerId, input.now],
    );
    return rows[0]?.active === true;
  }

  async renewLease(input: RenewAuditJobLeaseInput): Promise<AuditJob<Payload>> {
    const leaseExpiresAt = expiry(input.now, input.leaseMs);
    const rows = await this.client.unsafe<CrawlJobRow[]>(
      'UPDATE crawl_jobs AS j SET lease_expires_at=$1::timestamptz,updated_at=$2::timestamptz FROM audits AS a WHERE j.id=$3::uuid AND j.audit_id=a.id AND a.status=\'running\' AND j.status=\'processing\' AND j.lease_token=$4::uuid AND j.lease_owner=$5 AND j.lease_expires_at > $2::timestamptz RETURNING j.*',
      [leaseExpiresAt, input.now, input.jobId, input.leaseToken, input.workerId],
    );
    if (!rows[0]) throw new Error('Audit job lease is no longer valid');
    return mapJob<Payload>(rows[0]);
  }

  async completeBatch(input: CompleteAuditJobInput<Payload, Output>): Promise<AuditJob<Payload>> {
    validTime(input.now, 'now');
    if (!input.done && input.nextPayload === undefined) throw new TypeError('nextPayload is required when a batch is not complete');
    if (!input.done && !input.nextJobId?.trim()) throw new TypeError('A unique nextJobId is required when a batch is not complete');
    const output = input.output === undefined ? null : json(input.output, 'output');
    const nextPayload = input.done ? null : json(input.nextPayload, 'nextPayload');
    return this.client.begin(async (tx) => {
      const currentRows = await tx.unsafe<CrawlJobRow[]>(
        'SELECT * FROM crawl_jobs WHERE id=$1::uuid AND status=\'processing\' AND lease_token=$2::uuid AND lease_expires_at > $3::timestamptz FOR UPDATE',
        [input.jobId, input.leaseToken, input.now],
      );
      const current = currentRows[0];
      if (!current) throw new Error('Audit job lease is no longer valid');
      // Serialize batch completion against finalization and initialization.
      // Without this audit-row lock, a continuation could be inserted after
      // the finalizer had observed an all-completed history and committed.
      const auditRows = await tx.unsafe<Array<{ status: string }>>(
        'SELECT status FROM audits WHERE id=$1::uuid FOR UPDATE',
        [current.audit_id],
      );
      if (!auditRows[0] || auditRows[0].status !== 'running') {
        throw new Error('Audit no longer accepts crawl batch completion');
      }
      if (input.output && typeof input.output === 'object' && (input.output as { kind?: unknown }).kind === 'batch') {
        await projectCrawlOutput(tx, current.audit_id, input.output as unknown as CrawlPersistenceOutput, input.now);
      }
      const completedRows = await tx.unsafe<CrawlJobRow[]>(
        'UPDATE crawl_jobs SET status=\'completed\',output=CASE WHEN $1::text::jsonb IS NULL THEN output ELSE output || jsonb_build_array($1::text::jsonb) END,lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,last_error=NULL,completed_at=$2::timestamptz,updated_at=$2::timestamptz WHERE id=$3::uuid RETURNING *',
        [output, input.now, input.jobId],
      );
      const completed = completedRows[0];
      if (!completed) throw new Error('Audit job disappeared while completing its batch');
      if (input.done) {
        // A different batch may have exhausted its retries while this batch
        // was still running. Once the final active batch completes, close the
        // audit as failed rather than leaving it permanently in "running".
        await tx.unsafe(
          `UPDATE audits AS a SET status='failed',completed_at=$1::timestamptz,
            error_message=COALESCE(
              (SELECT j.last_error FROM crawl_jobs j
               WHERE j.audit_id=a.id AND j.status='failed'
               ORDER BY j.batch_number LIMIT 1),
              'A crawl batch exhausted its retry limit'
            )
           WHERE a.id=$2::uuid AND a.status='running'
             AND EXISTS (SELECT 1 FROM crawl_jobs j WHERE j.audit_id=a.id AND j.status='failed')
             AND NOT EXISTS (SELECT 1 FROM crawl_jobs j WHERE j.audit_id=a.id AND j.status IN ('queued','processing'))`,
          [input.now, current.audit_id],
        );
        return mapJob<Payload>(completed);
      }
      const nextRows = await tx.unsafe<CrawlJobRow[]>(
        'INSERT INTO crawl_jobs (id,audit_id,batch_number,status,payload,retry_count,max_attempts,available_at,created_at,updated_at) VALUES ($1::uuid,$2::uuid,$3,\'queued\',$4::text::jsonb,0,$5,$6::timestamptz,$6::timestamptz,$6::timestamptz) RETURNING *',
        [input.nextJobId!, current.audit_id, current.batch_number + 1, nextPayload, current.max_attempts, input.now],
      );
      if (!nextRows[0]) throw new Error('PostgreSQL did not return the continuation batch');
      return mapJob<Payload>(nextRows[0]);
    });
  }

  async fail(input: FailAuditJobInput): Promise<AuditJob<Payload>> {
    if (!input.error.trim()) throw new TypeError('error must be non-empty');
    validTime(input.now, 'now');
    if (input.retryAt !== undefined) validTime(input.retryAt, 'retryAt');
    return this.client.begin(async (tx) => {
      const rows = await tx.unsafe<CrawlJobRow[]>(
        'UPDATE crawl_jobs SET status=CASE WHEN retry_count >= max_attempts THEN \'failed\'::crawl_job_status ELSE \'queued\'::crawl_job_status END,available_at=CASE WHEN retry_count >= max_attempts THEN available_at ELSE $1::timestamptz END,last_error=$2,lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,updated_at=$3::timestamptz WHERE id=$4::uuid AND status=\'processing\' AND lease_token=$5::uuid AND lease_expires_at > $3::timestamptz RETURNING *',
        [input.retryAt ?? input.now, input.error, input.now, input.jobId, input.leaseToken],
      );
      const failed = rows[0];
      if (!failed) throw new Error('Audit job lease is no longer valid');
      // Match completeBatch: a worker must not mutate jobs after the audit
      // has entered a terminal state. The row lock serializes this check with
      // finalization and other audit-level state transitions.
      const auditRows = await tx.unsafe<Array<{ status: string }>>(
        'SELECT status FROM audits WHERE id=$1::uuid FOR UPDATE',
        [failed.audit_id],
      );
      if (!auditRows[0] || auditRows[0].status !== 'running') {
        throw new Error('Audit no longer accepts crawl job failure');
      }
      if (failed.status === 'failed') {
        await tx.unsafe(
          `UPDATE audits AS a SET status='failed',completed_at=$1::timestamptz,error_message=$2
           WHERE a.id=$3::uuid AND a.status='running'
             AND NOT EXISTS (SELECT 1 FROM crawl_jobs j WHERE j.audit_id=a.id AND j.status IN ('queued','processing'))`,
          [input.now, input.error, failed.audit_id],
        );
      }
      return mapJob<Payload>(failed);
    });
  }

  /** Returns append-only crawl output history in contiguous batch order for crash recovery. */
  async getOutputHistory(auditId: string): Promise<Output[]> {
    const rows = await this.client.unsafe<Array<{ batch_number: number; output: unknown[] | string }>>(
      'SELECT batch_number,output FROM crawl_jobs WHERE audit_id=$1::uuid ORDER BY batch_number ASC',
      [auditId],
    );
    return rows.flatMap((row, index) => {
      if (row.batch_number !== index + 1) {
        throw new Error('Persisted crawl job history must contain contiguous batch numbers starting at 1');
      }
      const output = parseJsonColumn<unknown>(row.output);
      if (!Array.isArray(output)) throw new Error('Persisted crawl job output must be a JSON array');
      return output as Output[];
    });
  }

  /** Rebuilds the canonical crawler session from the database-backed output log. */
  async getCrawlSessionState(auditId: string): Promise<CrawlSessionState> {
    const history = await this.getOutputHistory(auditId);
    return restoreCrawlSessionState(history as CrawlPersistenceOutput[]);
  }

  async get(jobId: string): Promise<AuditJob<Payload> | null> {
    const rows = await this.client.unsafe<CrawlJobRow[]>(
      'SELECT * FROM crawl_jobs WHERE id=$1::uuid LIMIT 1', [jobId],
    );
    return rows[0] ? mapJob<Payload>(rows[0]) : null;
  }
}
