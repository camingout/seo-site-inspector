import { deriveAuditLifecycle } from '@seo-inspector/shared';
import type { Sql, TransactionSql } from 'postgres';

export type CrawlSessionKind = 'express' | 'full';
export type CrawlSessionStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface CrawlSession {
  id: string;
  auditId: string;
  kind: CrawlSessionKind;
  status: CrawlSessionStatus;
  configuration: Record<string, unknown>;
  progress: Record<string, unknown>;
  startedAt: string | null;
  completedAt: string | null;
  errorMessage: string | null;
}

export interface CrawlSessionJob {
  id: string;
  sessionId: string;
  batchNumber: number;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  payload: Record<string, unknown>;
  output: unknown[];
  attempts: number;
  maxAttempts: number;
  availableAt: string;
  leaseToken: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}
export type CrawlSessionOutputWriter = (
  tx: TransactionSql, auditId: string, sessionId: string, output: unknown, now: string,
) => Promise<void>;

interface SessionRow {
  id: string; audit_id: string; kind: CrawlSessionKind; status: CrawlSessionStatus;
  configuration: Record<string, unknown> | string; progress: Record<string, unknown> | string;
  started_at: Date | string | null; completed_at: Date | string | null; error_message: string | null;
}
interface JobRow {
  id: string; session_id: string; batch_number: number;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  payload: Record<string, unknown> | string; output: unknown[] | string;
  retry_count: number; max_attempts: number; available_at: Date | string;
  lease_token: string | null; lease_owner: string | null;
  lease_expires_at: Date | string | null; last_error: string | null;
  created_at: Date | string; updated_at: Date | string;
  started_at: Date | string | null; completed_at: Date | string | null;
}

function parseJson<T>(value: T | string): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}
function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('Database returned an invalid timestamp');
  return date.toISOString();
}
function json(value: unknown, field: string): string {
  let result: string | undefined;
  try { result = JSON.stringify(value); } catch {
    throw new TypeError(field + ' must be JSON serializable');
  }
  if (result === undefined) throw new TypeError(field + ' must be JSON serializable');
  return result;
}
function validTime(value: string, field: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new TypeError(field + ' must be a valid timestamp');
  return parsed;
}
function leaseExpiry(now: string, leaseMs: number): string {
  const parsed = validTime(now, 'now');
  if (!Number.isInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 3_600_000) {
    throw new RangeError('leaseMs must be between 1000 and 3600000');
  }
  const expiry = new Date(parsed + leaseMs);
  if (!Number.isFinite(expiry.getTime())) throw new RangeError('Lease expiry is outside the supported timestamp range');
  return expiry.toISOString();
}
function mapSession(row: SessionRow): CrawlSession {
  return {
    id: row.id, auditId: row.audit_id, kind: row.kind, status: row.status,
    configuration: parseJson(row.configuration), progress: parseJson(row.progress),
    startedAt: iso(row.started_at), completedAt: iso(row.completed_at), errorMessage: row.error_message,
  };
}
function mapJob(row: JobRow): CrawlSessionJob {
  return {
    id: row.id, sessionId: row.session_id, batchNumber: row.batch_number, status: row.status,
    payload: parseJson(row.payload), output: parseJson(row.output), attempts: row.retry_count,
    maxAttempts: row.max_attempts, availableAt: iso(row.available_at)!,
    leaseToken: row.lease_token, leaseOwner: row.lease_owner,
    leaseExpiresAt: iso(row.lease_expires_at), lastError: row.last_error,
    createdAt: iso(row.created_at)!, updatedAt: iso(row.updated_at)!,
    startedAt: iso(row.started_at), completedAt: iso(row.completed_at),
  };
}

/**
 * Durable persistence for independent Express/Full sessions. It deliberately
 * does not read or mutate legacy crawl_jobs, preserving the Full Audit adapter.
 */
export class PostgresCrawlSessionRepository {
  constructor(
    private readonly client: Sql,
    private readonly outputWriter?: CrawlSessionOutputWriter,
  ) {}

  async createOrGetSession(input: {
    auditId: string; kind: CrawlSessionKind; configuration?: Record<string, unknown>;
    createdAt?: string;
  }): Promise<CrawlSession> {
    const createdAt = input.createdAt ?? new Date().toISOString();
    validTime(createdAt, 'createdAt');
    const configuration = json(input.configuration ?? {}, 'configuration');
    return this.client.begin(async (tx) => {
      const audits = await tx.unsafe<Array<{ status: string }>>(
        'SELECT status FROM audits WHERE id=$1::uuid FOR UPDATE', [input.auditId],
      );
      if (!audits[0] || !['queued', 'running'].includes(audits[0].status)) {
        throw new Error('Audit is missing or no longer accepts crawl sessions');
      }
      await tx.unsafe(
        `INSERT INTO audit_crawl_sessions (audit_id,kind,status,configuration,created_at,updated_at)
         VALUES ($1::uuid,$2,'queued',$3::text::jsonb,$4::timestamptz,$4::timestamptz)
         ON CONFLICT (audit_id,kind) DO NOTHING`,
        [input.auditId, input.kind, configuration, createdAt],
      );
      const rows = await tx.unsafe<SessionRow[]>(
        'SELECT * FROM audit_crawl_sessions WHERE audit_id=$1::uuid AND kind=$2 FOR UPDATE',
        [input.auditId, input.kind],
      );
      if (!rows[0]) throw new Error('Crawl session was not persisted');
      await tx.unsafe(
        "UPDATE audits SET status='running',started_at=COALESCE(started_at,$1::timestamptz) WHERE id=$2::uuid AND status='queued'",
        [createdAt, input.auditId],
      );
      return mapSession(rows[0]);
    });
  }

  /**
   * Reconciles the parent audit from the independent session states. The Full
   * session owns terminal state; Express can only make a provisional report
   * available and never fails or completes the parent audit.
   */
  private async syncParentAuditLifecycle(
    tx: TransactionSql,
    auditId: string,
    now: string,
  ): Promise<void> {
    const rows = await tx.unsafe<Array<{
      express_status: CrawlSessionStatus | null;
      full_status: CrawlSessionStatus | null;
      provisional_report: boolean;
      final_report: boolean;
    }>>(
      `SELECT
        (SELECT status FROM audit_crawl_sessions WHERE audit_id=$1::uuid AND kind='express') AS express_status,
        (SELECT status FROM audit_crawl_sessions WHERE audit_id=$1::uuid AND kind='full') AS full_status,
        EXISTS (SELECT 1 FROM audit_provisional_reports WHERE audit_id=$1::uuid) AS provisional_report,
        EXISTS (SELECT 1 FROM audit_reports WHERE audit_id=$1::uuid) AS final_report`,
      [auditId],
    );
    const row = rows[0];
    // During staggered session creation the Full session may not exist yet.
    if (!row?.full_status) return;
    const lifecycle = deriveAuditLifecycle({
      expressStatus: row.express_status,
      fullStatus: row.full_status,
      provisionalReportAvailable: row.provisional_report,
      finalReportAvailable: row.final_report,
    });
    await tx.unsafe(
      `UPDATE audits SET status=$1::audit_status,
        completed_at=CASE WHEN $1 IN ('completed','failed','cancelled')
          THEN COALESCE(completed_at,$2::timestamptz) ELSE completed_at END
       WHERE id=$3::uuid`,
      [lifecycle.parentStatus, now, auditId],
    );
  }

  /** Public reconciliation hook for report finalizers after a report commit. */
  async reconcileAuditLifecycle(auditId: string, now = new Date().toISOString()): Promise<void> {
    validTime(now, 'now');
    await this.client.begin(async (tx) => {
      await tx.unsafe('SELECT id FROM audits WHERE id=$1::uuid FOR UPDATE', [auditId]);
      await this.syncParentAuditLifecycle(tx, auditId, now);
    });
  }

  async getSession(sessionId: string): Promise<CrawlSession | null> {
    const rows = await this.client.unsafe<SessionRow[]>(
      'SELECT * FROM audit_crawl_sessions WHERE id=$1::uuid', [sessionId],
    );
    return rows[0] ? mapSession(rows[0]) : null;
  }

  async getJob(jobId: string): Promise<CrawlSessionJob | null> {
    const rows = await this.client.unsafe<JobRow[]>(
      'SELECT * FROM crawl_session_jobs WHERE id=$1::uuid LIMIT 1', [jobId],
    );
    return rows[0] ? mapJob(rows[0]) : null;
  }

  async getOutputHistory(sessionId: string): Promise<unknown[]> {
    const rows = await this.client.unsafe<Array<{ batch_number: number; output: unknown[] | string }>>(
      'SELECT batch_number,output FROM crawl_session_jobs WHERE session_id=$1::uuid ORDER BY batch_number',
      [sessionId],
    );
    return rows.flatMap((row, index) => {
      if (row.batch_number !== index + 1) {
        throw new Error('Persisted crawl session history must contain contiguous batch numbers starting at 1');
      }
      const output = parseJson<unknown>(row.output);
      if (!Array.isArray(output)) throw new Error('Persisted crawl session job output must be a JSON array');
      return output;
    });
  }

  /** Creates the session and its first durable job in one transaction. */
  async enqueueInitialSessionJob(input: {
    auditId: string; kind: CrawlSessionKind; jobId: string;
    payload: Record<string, unknown>; initialOutput: unknown;
    configuration?: Record<string, unknown>; maxAttempts?: number;
    availableAt?: string; createdAt?: string;
  }): Promise<{ session: CrawlSession; job: CrawlSessionJob }> {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const availableAt = input.availableAt ?? createdAt;
    validTime(createdAt, 'createdAt');
    validTime(availableAt, 'availableAt');
    const maxAttempts = input.maxAttempts ?? 3;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) {
      throw new RangeError('maxAttempts must be between 1 and 100');
    }
    const configuration = json(input.configuration ?? {}, 'configuration');
    const payload = json(input.payload, 'payload');
    const initialOutput = json([input.initialOutput], 'initialOutput');
    return this.client.begin(async (tx) => {
      const audits = await tx.unsafe<Array<{ status: string }>>(
        'SELECT status FROM audits WHERE id=$1::uuid FOR UPDATE', [input.auditId],
      );
      if (!audits[0] || !['queued', 'running'].includes(audits[0].status)) {
        throw new Error('Audit is missing or no longer accepts crawl sessions');
      }
      await tx.unsafe(
        `INSERT INTO audit_crawl_sessions (audit_id,kind,status,configuration,created_at,updated_at)
         VALUES ($1::uuid,$2,'queued',$3::text::jsonb,$4::timestamptz,$4::timestamptz)
         ON CONFLICT (audit_id,kind) DO NOTHING`,
        [input.auditId, input.kind, configuration, createdAt],
      );
      const sessionRows = await tx.unsafe<SessionRow[]>(
        'SELECT * FROM audit_crawl_sessions WHERE audit_id=$1::uuid AND kind=$2 FOR UPDATE',
        [input.auditId, input.kind],
      );
      const session = sessionRows[0];
      if (!session || !['queued', 'running'].includes(session.status)) {
        throw new Error('Crawl session is missing or no longer accepts jobs');
      }
      const existingRows = await tx.unsafe<JobRow[]>(
        'SELECT * FROM crawl_session_jobs WHERE session_id=$1::uuid AND batch_number=1 LIMIT 1 FOR UPDATE',
        [session.id],
      );
      let job = existingRows[0];
      if (job) {
        if (json(parseJson(job.payload), 'existing payload') !== payload ||
            json(parseJson(job.output), 'existing output') !== initialOutput) {
          throw new Error('Crawl session was already initialized with different input');
        }
      } else {
        const inserted = await tx.unsafe<JobRow[]>(
          `INSERT INTO crawl_session_jobs
            (id,session_id,batch_number,status,payload,output,retry_count,max_attempts,available_at,created_at,updated_at)
           VALUES ($1::uuid,$2::uuid,1,'queued',$3::text::jsonb,$4::text::jsonb,0,$5,$6::timestamptz,$7::timestamptz,$7::timestamptz)
           RETURNING *`,
          [input.jobId, session.id, payload, initialOutput, maxAttempts, availableAt, createdAt],
        );
        job = inserted[0];
        if (!job) throw new Error('Initial crawl session job was not persisted');
        if (this.outputWriter) {
          await this.outputWriter(tx, input.auditId, session.id, input.initialOutput, createdAt);
        }
      }
      if (session.status === 'queued') {
        await tx.unsafe(
          `UPDATE audit_crawl_sessions SET status='running',
            started_at=COALESCE(started_at,$1::timestamptz),updated_at=$1::timestamptz
           WHERE id=$2::uuid`,
          [createdAt, session.id],
        );
      }
      await tx.unsafe(
        `UPDATE audits SET status='running',started_at=COALESCE(started_at,$1::timestamptz)
         WHERE id=$2::uuid AND status='queued'`,
        [createdAt, input.auditId],
      );
      const refreshedSession = await tx.unsafe<SessionRow[]>(
        'SELECT * FROM audit_crawl_sessions WHERE id=$1::uuid', [session.id],
      );
      return { session: mapSession(refreshedSession[0]!), job: mapJob(job) };
    });
  }

  async enqueueJob(input: {
    id: string; sessionId: string; payload: Record<string, unknown>;
    maxAttempts?: number; availableAt?: string; createdAt?: string; initialOutput?: unknown;
    /** Repeated creation requests reuse batch 1 instead of appending a continuation. */
    idempotentInitial?: boolean;
  }): Promise<CrawlSessionJob> {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const availableAt = input.availableAt ?? createdAt;
    validTime(createdAt, 'createdAt');
    validTime(availableAt, 'availableAt');
    const maxAttempts = input.maxAttempts ?? 3;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) {
      throw new RangeError('maxAttempts must be an integer between 1 and 100');
    }
    const payload = json(input.payload, 'payload');
    const initialOutput = input.initialOutput === undefined ? '[]' : json([input.initialOutput], 'initialOutput');
    return this.client.begin(async (tx) => {
      const sessions = await tx.unsafe<SessionRow[]>(
        'SELECT * FROM audit_crawl_sessions WHERE id=$1::uuid FOR UPDATE', [input.sessionId],
      );
      const session = sessions[0];
      if (!session || !['queued', 'running'].includes(session.status)) {
        throw new Error('Crawl session is missing or no longer accepts jobs');
      }
      // Initial session creation may be retried with a new request/job ID.
      // Reuse batch 1 rather than accidentally appending a continuation batch.
      if (input.idempotentInitial) {
        const initialRows = await tx.unsafe<JobRow[]>(
          'SELECT * FROM crawl_session_jobs WHERE session_id=$1::uuid AND batch_number=1 LIMIT 1',
          [input.sessionId],
        );
        if (initialRows[0]) {
          const samePayload = json(parseJson(initialRows[0].payload), 'existing payload') === payload;
          const sameOutput = json(parseJson(initialRows[0].output), 'existing output') === initialOutput;
          if (!samePayload || !sameOutput) {
            throw new Error('Crawl session was already initialized with different input');
          }
          return mapJob(initialRows[0]);
        }
      }
      // Later batches have unique caller IDs and use the next sequence number.
      const next = await tx.unsafe<Array<{ batch_number: number }>>(
        'SELECT COALESCE(MAX(batch_number),0)+1 AS batch_number FROM crawl_session_jobs WHERE session_id=$1::uuid',
        [input.sessionId],
      );
      const batchNumber = next[0]?.batch_number ?? 1;
      const rows = await tx.unsafe<JobRow[]>(
        `INSERT INTO crawl_session_jobs
          (id,session_id,batch_number,status,payload,output,retry_count,max_attempts,available_at,created_at,updated_at)
         VALUES ($1::uuid,$2::uuid,$3,'queued',$4::text::jsonb,$5::text::jsonb,0,$6,$7::timestamptz,$8::timestamptz,$8::timestamptz)
         ON CONFLICT (id) DO NOTHING RETURNING *`,
        [input.id, input.sessionId, batchNumber, payload, initialOutput, maxAttempts, availableAt, createdAt],
      );
      if (!rows[0]) {
        const duplicate = await tx.unsafe<JobRow[]>(
          'SELECT * FROM crawl_session_jobs WHERE id=$1::uuid AND session_id=$2::uuid',
          [input.id, input.sessionId],
        );
        if (!duplicate[0]) throw new Error('Crawl session job ID already belongs to another session');
        return mapJob(duplicate[0]);
      }
      if (input.initialOutput !== undefined && this.outputWriter) {
        await this.outputWriter(tx, session.audit_id, input.sessionId, input.initialOutput, createdAt);
      }
      if (session.status === 'queued') {
        await tx.unsafe(
          "UPDATE audit_crawl_sessions SET status='running',started_at=COALESCE(started_at,$1::timestamptz),updated_at=$1::timestamptz WHERE id=$2::uuid",
          [createdAt, input.sessionId],
        );
      }
      return mapJob(rows[0]);
    });
  }

  async claimNextJob(input: {
    workerId: string; now: string; leaseMs: number; kind?: CrawlSessionKind; sessionId?: string;
  }): Promise<CrawlSessionJob | null> {
    validTime(input.now, 'now');
    if (!input.workerId.trim()) throw new TypeError('workerId must be non-empty');
    const expiresAt = leaseExpiry(input.now, input.leaseMs);
    const token = globalThis.crypto.randomUUID();
    return this.client.begin(async (tx) => {
      await tx.unsafe(
        `UPDATE crawl_session_jobs j SET status='failed',last_error=COALESCE(last_error,'Worker lease expired after maximum attempts'),
          lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,completed_at=$1::timestamptz,updated_at=$1::timestamptz
         FROM audit_crawl_sessions s
         WHERE s.id=j.session_id AND s.status IN ('queued','running') AND j.status='processing'
           AND j.lease_expires_at <= $1::timestamptz AND j.retry_count >= j.max_attempts
           AND ($2::crawl_session_kind IS NULL OR s.kind=$2::crawl_session_kind)
           AND ($3::uuid IS NULL OR j.session_id=$3::uuid)`,
        [input.now, input.kind ?? null, input.sessionId ?? null],
      );
      const failedSessions = await tx.unsafe<Array<{ audit_id: string }>>(
        `UPDATE audit_crawl_sessions s SET status='failed',
          error_message=COALESCE(s.error_message,'Crawl worker lease expired after maximum attempts'),
          completed_at=$1::timestamptz,updated_at=$1::timestamptz
         WHERE s.status IN ('queued','running')
           AND ($2::crawl_session_kind IS NULL OR s.kind=$2::crawl_session_kind)
           AND ($3::uuid IS NULL OR s.id=$3::uuid)
           AND EXISTS (SELECT 1 FROM crawl_session_jobs j WHERE j.session_id=s.id AND j.status='failed')
           AND NOT EXISTS (SELECT 1 FROM crawl_session_jobs j WHERE j.session_id=s.id AND j.status IN ('queued','processing'))
         RETURNING s.audit_id`,
        [input.now, input.kind ?? null, input.sessionId ?? null],
      );
      for (const auditId of [...new Set(failedSessions.map((session) => session.audit_id))]) {
        await this.syncParentAuditLifecycle(tx, auditId, input.now);
      }
      const candidates = await tx.unsafe<JobRow[]>(
        `SELECT j.* FROM crawl_session_jobs j
         JOIN audit_crawl_sessions s ON s.id=j.session_id AND s.status IN ('queued','running')
         WHERE ((j.status='queued' AND j.available_at <= $1::timestamptz)
            OR (j.status='processing' AND j.lease_expires_at <= $1::timestamptz AND j.retry_count < j.max_attempts))
           AND ($2::crawl_session_kind IS NULL OR s.kind=$2::crawl_session_kind)
           AND ($3::uuid IS NULL OR j.session_id=$3::uuid)
           AND (
             s.kind <> 'full'
             OR NOT EXISTS (
               SELECT 1 FROM audit_crawl_sessions express_session
               WHERE express_session.audit_id=s.audit_id
                 AND express_session.kind='express'
                 AND express_session.status IN ('queued','running','completed')
                 AND (
                   express_session.status <> 'completed'
                   OR NOT EXISTS (
                     SELECT 1 FROM audit_provisional_reports provisional_report
                     WHERE provisional_report.audit_id=express_session.audit_id
                       AND provisional_report.session_id=express_session.id
                   )
                 )
             )
           )
         ORDER BY j.available_at,j.created_at,j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED`,
        [input.now, input.kind ?? null, input.sessionId ?? null],
      );
      const candidate = candidates[0];
      if (!candidate) return null;
      const rows = await tx.unsafe<JobRow[]>(
        `UPDATE crawl_session_jobs SET status='processing',retry_count=retry_count+1,
          lease_token=$1::uuid,lease_owner=$2,lease_expires_at=$3::timestamptz,
          started_at=COALESCE(started_at,$4::timestamptz),updated_at=$4::timestamptz
         WHERE id=$5::uuid RETURNING *`,
        [token, input.workerId, expiresAt, input.now, candidate.id],
      );
      if (!rows[0]) throw new Error('Claimed crawl session job disappeared');
      await tx.unsafe(
        "UPDATE audit_crawl_sessions SET status='running',started_at=COALESCE(started_at,$1::timestamptz),updated_at=$1::timestamptz WHERE id=$2::uuid AND status='queued'",
        [input.now, candidate.session_id],
      );
      return mapJob(rows[0]);
    });
  }

  async isJobLeaseActive(input: {
    jobId: string; leaseToken: string; workerId: string; now: string;
  }): Promise<boolean> {
    validTime(input.now, 'now');
    const rows = await this.client.unsafe<Array<{ active: boolean }>>(
      `SELECT EXISTS (
         SELECT 1 FROM crawl_session_jobs j
         JOIN audit_crawl_sessions s ON s.id=j.session_id
         JOIN audits a ON a.id=s.audit_id
         WHERE j.id=$1::uuid AND j.status='processing'
           AND j.lease_token=$2::uuid AND j.lease_owner=$3
           AND j.lease_expires_at > $4::timestamptz
           AND s.status='running' AND a.status='running'
       ) AS active`,
      [input.jobId, input.leaseToken, input.workerId, input.now],
    );
    return rows[0]?.active === true;
  }

  async renewJobLease(input: {
    jobId: string; leaseToken: string; workerId: string; now: string; leaseMs: number;
  }): Promise<CrawlSessionJob> {
    const expiresAt = leaseExpiry(input.now, input.leaseMs);
    const rows = await this.client.unsafe<JobRow[]>(
      `UPDATE crawl_session_jobs j SET lease_expires_at=$1::timestamptz,updated_at=$2::timestamptz
       FROM audit_crawl_sessions s
       WHERE j.session_id=s.id AND s.status='running'
         AND j.id=$3::uuid AND j.status='processing' AND j.lease_token=$4::uuid AND j.lease_owner=$5
         AND j.lease_expires_at > $2::timestamptz RETURNING j.*`,
      [expiresAt, input.now, input.jobId, input.leaseToken, input.workerId],
    );
    if (!rows[0]) throw new Error('Crawl session job lease is no longer valid');
    return mapJob(rows[0]);
  }

  async completeJob(input: {
    jobId: string; leaseToken: string; now: string; done: boolean;
    output?: unknown; nextJob?: { id: string; payload: Record<string, unknown> };
  }): Promise<CrawlSessionJob> {
    validTime(input.now, 'now');
    if (!input.done && !input.nextJob) throw new TypeError('nextJob is required when a batch is not complete');
    const output = input.output === undefined ? null : json(input.output, 'output');
    const nextPayload = input.nextJob ? json(input.nextJob.payload, 'nextJob.payload') : null;
    return this.client.begin(async (tx) => {
      const currentRows = await tx.unsafe<JobRow[]>(
        "SELECT * FROM crawl_session_jobs WHERE id=$1::uuid AND status='processing' AND lease_token=$2::uuid AND lease_expires_at > $3::timestamptz FOR UPDATE",
        [input.jobId, input.leaseToken, input.now],
      );
      const current = currentRows[0];
      if (!current) throw new Error('Crawl session job lease is no longer valid');
      const sessionRows = await tx.unsafe<SessionRow[]>(
        'SELECT * FROM audit_crawl_sessions WHERE id=$1::uuid FOR UPDATE', [current.session_id],
      );
      const session = sessionRows[0];
      if (!session || session.status !== 'running') throw new Error('Crawl session no longer accepts job completion');
      if (input.output !== undefined && this.outputWriter) {
        await this.outputWriter(tx, session.audit_id, current.session_id, input.output, input.now);
      }
      const completedRows = await tx.unsafe<JobRow[]>(
        `UPDATE crawl_session_jobs SET status='completed',
          output=CASE WHEN $1::text::jsonb IS NULL THEN output ELSE output || jsonb_build_array($1::text::jsonb) END,
          lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,last_error=NULL,
          completed_at=$2::timestamptz,updated_at=$2::timestamptz WHERE id=$3::uuid RETURNING *`,
        [output, input.now, input.jobId],
      );
      if (!completedRows[0]) throw new Error('Crawl session job disappeared while completing');
      if (input.nextJob) {
        const maxRows = await tx.unsafe<Array<{ batch_number: number }>>(
          'SELECT COALESCE(MAX(batch_number),0)+1 AS batch_number FROM crawl_session_jobs WHERE session_id=$1::uuid',
          [current.session_id],
        );
        await tx.unsafe(
          `INSERT INTO crawl_session_jobs
            (id,session_id,batch_number,status,payload,available_at,created_at,updated_at)
           VALUES ($1::uuid,$2::uuid,$3,'queued',$4::text::jsonb,$5::timestamptz,$5::timestamptz,$5::timestamptz)`,
          [input.nextJob.id, current.session_id, maxRows[0]?.batch_number ?? 1, nextPayload, input.now],
        );
      } else {
        const remaining = await tx.unsafe<Array<{ count: number }>>(
          "SELECT count(*)::int AS count FROM crawl_session_jobs WHERE session_id=$1::uuid AND status IN ('queued','processing')",
          [current.session_id],
        );
        if ((remaining[0]?.count ?? 0) === 0) {
          await tx.unsafe(
            `UPDATE audit_crawl_sessions SET
              status=CASE WHEN EXISTS (
                SELECT 1 FROM crawl_session_jobs j WHERE j.session_id=$2::uuid AND j.status='failed'
              ) THEN 'failed'::crawl_session_status ELSE 'completed'::crawl_session_status END,
              error_message=CASE WHEN EXISTS (
                SELECT 1 FROM crawl_session_jobs j WHERE j.session_id=$2::uuid AND j.status='failed'
              ) THEN COALESCE(error_message,'One or more crawl batches failed') ELSE error_message END,
              completed_at=$1::timestamptz,updated_at=$1::timestamptz
             WHERE id=$2::uuid AND status='running'`,
            [input.now, current.session_id],
          );
        }
      }
      await this.syncParentAuditLifecycle(tx, session.audit_id, input.now);
      return mapJob(completedRows[0]);
    });
  }

  async failJob(input: {
    jobId: string; leaseToken: string; now: string; error: string; retryAt?: string;
  }): Promise<CrawlSessionJob> {
    validTime(input.now, 'now');
    if (!input.error.trim()) throw new TypeError('error must be non-empty');
    if (input.retryAt) validTime(input.retryAt, 'retryAt');
    return this.client.begin(async (tx) => {
      const currentRows = await tx.unsafe<JobRow[]>(
        "SELECT * FROM crawl_session_jobs WHERE id=$1::uuid AND status='processing' AND lease_token=$2::uuid AND lease_expires_at > $3::timestamptz FOR UPDATE",
        [input.jobId, input.leaseToken, input.now],
      );
      const current = currentRows[0];
      if (!current) throw new Error('Crawl session job lease is no longer valid');
      const sessionRows = await tx.unsafe<SessionRow[]>(
        'SELECT * FROM audit_crawl_sessions WHERE id=$1::uuid FOR UPDATE', [current.session_id],
      );
      const session = sessionRows[0];
      if (!session || session.status !== 'running') throw new Error('Crawl session no longer accepts job failure');
      const terminal = current.retry_count >= current.max_attempts || !input.retryAt;
      const rows = await tx.unsafe<JobRow[]>(
        `UPDATE crawl_session_jobs SET status=$1::crawl_job_status,
          available_at=CASE WHEN $1::text='queued' THEN $2::timestamptz ELSE available_at END,
          lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,last_error=$3,
          completed_at=CASE WHEN $1::text='failed' THEN $4::timestamptz ELSE NULL END,updated_at=$4::timestamptz
         WHERE id=$5::uuid RETURNING *`,
        [terminal ? 'failed' : 'queued', input.retryAt ?? input.now, input.error, input.now, input.jobId],
      );
      const remaining = await tx.unsafe<Array<{ count: number }>>(
        "SELECT count(*)::int AS count FROM crawl_session_jobs WHERE session_id=$1::uuid AND status IN ('queued','processing')",
        [current.session_id],
      );
      if (terminal && (remaining[0]?.count ?? 0) === 0) {
        await tx.unsafe(
          "UPDATE audit_crawl_sessions SET status='failed',error_message=$1,completed_at=$2::timestamptz,updated_at=$2::timestamptz WHERE id=$3::uuid AND status='running'",
          [input.error, input.now, current.session_id],
        );
      }
      if (!rows[0]) throw new Error('Crawl session job disappeared while failing');
      await this.syncParentAuditLifecycle(tx, session.audit_id, input.now);
      return mapJob(rows[0]);
    });
  }

  async upsertPage(input: {
    auditId: string; sessionId: string; normalizedUrl: string; requestedUrl: string;
    depth: number; queueStatus: 'discovered' | 'queued' | 'processing' | 'completed' | 'skipped' | 'failed';
    discoverySources?: unknown[]; observationCacheKey?: string | null;
    robotsAllowed?: boolean | null; robotsCheckedAt?: string | null; robotsMatchedRule?: string | null;
    skipReason?: string | null; failureReason?: string | null; fetchedAt?: string | null;
  }): Promise<void> {
    if (!input.normalizedUrl.trim() || !input.requestedUrl.trim()) throw new TypeError('Page URLs must be non-empty');
    if (!Number.isInteger(input.depth) || input.depth < 0) throw new RangeError('depth must be a non-negative integer');
    const sources = json(input.discoverySources ?? [], 'discoverySources');
    for (const field of ['robotsCheckedAt', 'fetchedAt'] as const) {
      const value = input[field];
      if (value) validTime(value, field);
    }
    await this.client.unsafe(
      `INSERT INTO crawl_session_pages
        (audit_id,session_id,normalized_url,requested_url,observation_cache_key,depth,queue_status,
         discovery_sources,robots_allowed,robots_checked_at,robots_matched_rule,skip_reason,failure_reason,fetched_at)
       VALUES ($1::uuid,$2::uuid,$3,$4,$5,$6,$7,$8::text::jsonb,$9,$10::timestamptz,$11,$12,$13,$14::timestamptz)
       ON CONFLICT (session_id,normalized_url) DO UPDATE SET
         requested_url=EXCLUDED.requested_url,
         observation_cache_key=COALESCE(EXCLUDED.observation_cache_key,crawl_session_pages.observation_cache_key),
         depth=LEAST(crawl_session_pages.depth,EXCLUDED.depth),
         queue_status=EXCLUDED.queue_status,
         discovery_sources=(SELECT COALESCE(jsonb_agg(DISTINCT value),'[]'::jsonb)
           FROM jsonb_array_elements(crawl_session_pages.discovery_sources || EXCLUDED.discovery_sources) AS source(value)),
         robots_allowed=COALESCE(EXCLUDED.robots_allowed,crawl_session_pages.robots_allowed),
         robots_checked_at=COALESCE(EXCLUDED.robots_checked_at,crawl_session_pages.robots_checked_at),
         robots_matched_rule=COALESCE(EXCLUDED.robots_matched_rule,crawl_session_pages.robots_matched_rule),
         skip_reason=EXCLUDED.skip_reason,failure_reason=EXCLUDED.failure_reason,
         fetched_at=COALESCE(EXCLUDED.fetched_at,crawl_session_pages.fetched_at)`,
      [input.auditId, input.sessionId, input.normalizedUrl, input.requestedUrl,
        input.observationCacheKey ?? null, input.depth, input.queueStatus, sources,
        input.robotsAllowed ?? null, input.robotsCheckedAt ?? null, input.robotsMatchedRule ?? null,
        input.skipReason ?? null, input.failureReason ?? null, input.fetchedAt ?? null],
    );
  }
}
