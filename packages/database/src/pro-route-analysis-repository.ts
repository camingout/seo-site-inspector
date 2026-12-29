import { randomUUID } from 'node:crypto';
import type postgres from 'postgres';

export type ProRouteAnalysisStatus =
  'queued' | 'running' | 'completed' | 'partial' | 'blocked' | 'failed' | 'cancelled';

export interface ProRouteAnalysisRecord {
  id: string;
  projectId: string;
  domain: string;
  submittedUrl: string;
  primaryOrigin: string | null;
  normalizedTerminalUrl: string | null;
  status: ProRouteAnalysisStatus;
  schemaVersion: string;
  engineVersion: string;
  report: Record<string, unknown> | null;
  checkpoint: Record<string, unknown> | null;
  summary: Record<string, unknown>;
  errorMessage: string | null;
  attempts: number;
  maxAttempts: number;
  availableAt: Date | string;
  startedAt: Date | string | null;
  completedAt: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}
export interface ClaimedProRouteAnalysis {
  analysis: ProRouteAnalysisRecord;
  leaseToken: string;
}
type Sql = ReturnType<typeof postgres>;

// prettier-ignore
interface AnalysisRow {
  id: string; project_id: string; domain: string; submitted_url: string;
  primary_origin: string | null; normalized_terminal_url: string | null;
  status: ProRouteAnalysisStatus; schema_version: string; engine_version: string;
  report: Record<string, unknown> | null; checkpoint: Record<string, unknown> | null; summary: Record<string, unknown>;
  error_message: string | null; attempts: number; max_attempts: number;
  available_at: Date | string; started_at: Date | string | null;
  completed_at: Date | string | null; created_at: Date | string; updated_at: Date | string;
}
interface ClaimedRow extends AnalysisRow {
  lease_token: string;
}

// prettier-ignore
function mapRow(row: AnalysisRow): ProRouteAnalysisRecord {
  return {
    id: row.id, projectId: row.project_id, domain: row.domain,
    submittedUrl: row.submitted_url, primaryOrigin: row.primary_origin,
    normalizedTerminalUrl: row.normalized_terminal_url, status: row.status,
    schemaVersion: row.schema_version, engineVersion: row.engine_version,
    report: row.report, checkpoint: row.checkpoint, summary: row.summary ?? {}, errorMessage: row.error_message,
    attempts: row.attempts, maxAttempts: row.max_attempts, availableAt: row.available_at,
    startedAt: row.started_at, completedAt: row.completed_at,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}
const SELECT_COLUMNS = `a.id,a.project_id,p.domain,a.submitted_url,a.primary_origin,
  a.normalized_terminal_url,a.status::text AS status,a.schema_version,a.engine_version,
  a.report,a.checkpoint,a.summary,a.error_message,a.attempts,a.max_attempts,a.available_at,
  a.started_at,a.completed_at,a.created_at,a.updated_at`;
const HISTORY_COLUMNS = `a.id,a.project_id,p.domain,a.submitted_url,a.primary_origin,
  a.normalized_terminal_url,a.status::text AS status,a.schema_version,a.engine_version,
  NULL::jsonb AS report,NULL::jsonb AS checkpoint,a.summary,a.error_message,a.attempts,a.max_attempts,a.available_at,
  a.started_at,a.completed_at,a.created_at,a.updated_at`;
const REPORT_COLUMNS = `a.id,a.project_id,p.domain,a.submitted_url,a.primary_origin,
  a.normalized_terminal_url,a.status::text AS status,a.schema_version,a.engine_version,
  a.report,NULL::jsonb AS checkpoint,a.summary,a.error_message,a.attempts,a.max_attempts,a.available_at,
  a.started_at,a.completed_at,a.created_at,a.updated_at`;

function projectDomain(submittedUrl: string): string {
  const hostname = new URL(submittedUrl).hostname.toLowerCase();
  return hostname.startsWith('www.') ? hostname.slice(4) : hostname;
}

// prettier-ignore
export class PostgresProRouteAnalysisRepository {
  constructor(private readonly client: Sql) {}

  async create(input: { id: string; submittedUrl: string; engineVersion: string; maxAttempts?: number }): Promise<ProRouteAnalysisRecord> {
    const maxAttempts = input.maxAttempts ?? 10;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) throw new RangeError('maxAttempts must be between 1 and 10');
    const domain = projectDomain(input.submittedUrl);
    return this.client.begin(async (tx) => {
      await tx.unsafe('SELECT pg_advisory_xact_lock(hashtext($1))', [domain]);
      const existing = await tx.unsafe<Array<{ id: string }>>(
        'SELECT id FROM projects WHERE domain=$1 ORDER BY created_at,id LIMIT 1 FOR UPDATE', [domain],
      );
      let projectId = existing[0]?.id;
      if (!projectId) {
        const created = await tx.unsafe<Array<{ id: string }>>(
          'INSERT INTO projects (name,domain) VALUES ($1,$2) RETURNING id', [domain, domain],
        );
        projectId = created[0]?.id;
      }
      if (!projectId) throw new Error('Unable to create or locate the site project');
      const rows = await tx.unsafe<AnalysisRow[]>(
        `INSERT INTO pro_route_analyses
          (id,project_id,submitted_url,engine_version,max_attempts,status,created_at,updated_at)
         VALUES ($1::uuid,$2::uuid,$3,$4,$5,'queued',now(),now())
         RETURNING id,project_id,(SELECT p.domain FROM projects p WHERE p.id=pro_route_analyses.project_id) AS domain,
           submitted_url,primary_origin,normalized_terminal_url,status::text AS status,
           schema_version,engine_version,report,checkpoint,summary,error_message,attempts,max_attempts,
           available_at,started_at,completed_at,created_at,updated_at`,
        [input.id, projectId, input.submittedUrl, input.engineVersion, maxAttempts],
      );
      if (!rows[0]) throw new Error('Unable to persist Pro route analysis');
      return mapRow(rows[0]);
    });
  }

  /** Atomically leases one queued or expired run; concurrent workers cannot claim the same run. */
  async claimNext(input: { workerId: string; leaseMs: number; now?: string; analysisId?: string }): Promise<ClaimedProRouteAnalysis | null> {
    const now = input.now ?? null;
    if (!input.workerId.trim()) throw new TypeError('workerId must be non-empty');
    if (!Number.isInteger(input.leaseMs) || input.leaseMs < 30_000 || input.leaseMs > 300_000) {
      throw new RangeError('leaseMs must be between 30000 and 300000');
    }
    const expiresAt = input.now
      ? new Date(Date.parse(input.now) + input.leaseMs).toISOString()
      : null;
    return this.client.begin(async (tx) => {
      await tx.unsafe(
        `UPDATE pro_route_analyses SET status='failed',error_message=COALESCE(error_message,'Worker lease expired after maximum attempts'),
          lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,completed_at=COALESCE($1::timestamptz,now()),updated_at=COALESCE($1::timestamptz,now())
         WHERE status='running' AND lease_expires_at <= COALESCE($1::timestamptz,now()) AND attempts >= max_attempts`,
        [now],
      );
      const rows = await tx.unsafe<ClaimedRow[]>(
        `WITH candidate AS (
          SELECT id FROM pro_route_analyses
          WHERE attempts < max_attempts AND (
            (status='queued' AND available_at <= COALESCE($1::timestamptz,now()))
            OR (status='running' AND lease_expires_at <= COALESCE($1::timestamptz,now()))
          )
          AND ($5::uuid IS NULL OR id=$5::uuid)
          ORDER BY available_at,created_at,id
          LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE pro_route_analyses a SET status='running',attempts=a.attempts+1,
          lease_token=$2::uuid,lease_owner=$3,
          lease_expires_at=COALESCE($4::timestamptz,COALESCE($1::timestamptz,now())+($6::int*interval '1 millisecond')),
          started_at=COALESCE(a.started_at,COALESCE($1::timestamptz,now())),
          updated_at=COALESCE($1::timestamptz,now())
        FROM candidate c,projects p
        WHERE a.id=c.id AND p.id=a.project_id
        RETURNING ${SELECT_COLUMNS},a.lease_token`,
        [now, randomUUID(), input.workerId, expiresAt, input.analysisId ?? null, input.leaseMs],
      );
      if (!rows[0]) return null;
      return { analysis: mapRow(rows[0]), leaseToken: rows[0].lease_token };
    });
  }

  /** Atomically consumes one IP-scoped fixed-window enqueue quota. */
  async consumeEnqueueQuota(input: {
    ipHash: string;
    limit?: number;
    windowMs?: number;
    now?: string;
  }): Promise<{ allowed: boolean; remaining: number; retryAfterSeconds: number }> {
    const limit = input.limit ?? 10;
    const windowMs = input.windowMs ?? 900_000;
    const now = input.now ?? new Date().toISOString();
    if (!/^[a-f0-9]{64}$/.test(input.ipHash)) throw new TypeError('ipHash must be a SHA-256 hex digest');
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('limit must be between 1 and 100');
    if (!Number.isInteger(windowMs) || windowMs < 60_000 || windowMs > 86_400_000) {
      throw new RangeError('windowMs must be between 60000 and 86400000');
    }
    const rows = await this.client.unsafe<Array<{ request_count: number; window_started_at: Date | string }>>(
      `INSERT INTO pro_route_enqueue_limits (ip_hash,window_started_at,request_count,updated_at)
       VALUES ($1,$2::timestamptz,1,$2::timestamptz)
       ON CONFLICT (ip_hash) DO UPDATE SET
         window_started_at=CASE
           WHEN pro_route_enqueue_limits.window_started_at <= $2::timestamptz - ($3::int * interval '1 millisecond')
           THEN $2::timestamptz ELSE pro_route_enqueue_limits.window_started_at END,
         request_count=CASE
           WHEN pro_route_enqueue_limits.window_started_at <= $2::timestamptz - ($3::int * interval '1 millisecond')
           THEN 1 ELSE pro_route_enqueue_limits.request_count+1 END,
         updated_at=$2::timestamptz
       RETURNING request_count,window_started_at`,
      [input.ipHash, now, windowMs],
    );
    const row = rows[0];
    if (!row) throw new Error('Unable to consume Pro enqueue quota');
    const retryAfterSeconds = Math.max(1, Math.ceil(
      (Date.parse(String(row.window_started_at)) + windowMs - Date.parse(now)) / 1000,
    ));
    return {
      allowed: row.request_count <= limit,
      remaining: Math.max(0, limit - row.request_count),
      retryAfterSeconds,
    };
  }

  async pruneEnqueueLimits(retentionMs = 86_400_000): Promise<number> {
    const rows = await this.client.unsafe<Array<{ ip_hash: string }>>(
      `DELETE FROM pro_route_enqueue_limits
       WHERE updated_at < now() - ($1::int * interval '1 millisecond')
       RETURNING ip_hash`,
      [retentionMs],
    );
    return rows.length;
  }

  async isLeaseActive(id: string, leaseToken: string): Promise<boolean> {
    const rows = await this.client.unsafe<Array<{ active: boolean }>>(
      `SELECT EXISTS (SELECT 1 FROM pro_route_analyses
        WHERE id=$1::uuid AND status='running' AND lease_token=$2::uuid
          AND lease_expires_at > now()) AS active`,
      [id, leaseToken],
    );
    return rows[0]?.active === true;
  }

  async complete(id: string, leaseToken: string, report: Record<string, unknown>): Promise<ProRouteAnalysisRecord> {
    const request = report.request as Record<string, unknown> | undefined;
    const summary = report.summary as Record<string, unknown> | undefined;
    const reportStatus = report.status;
    const status: ProRouteAnalysisStatus =
      reportStatus === 'blocked' ? 'blocked' : reportStatus === 'partial' ? 'partial' : 'completed';
    const rows = await this.client.unsafe<AnalysisRow[]>(
      `UPDATE pro_route_analyses SET status=$1::pro_route_analysis_status,
        primary_origin=$2,normalized_terminal_url=$3,report=$4::text::jsonb,
        summary=$5::text::jsonb,checkpoint=NULL,error_message=NULL,lease_token=NULL,lease_owner=NULL,
        lease_expires_at=NULL,completed_at=now(),updated_at=now()
       WHERE id=$6::uuid AND status='running' AND lease_token=$7::uuid
       RETURNING id,project_id,(SELECT p.domain FROM projects p WHERE p.id=pro_route_analyses.project_id) AS domain,
         submitted_url,primary_origin,normalized_terminal_url,status::text AS status,
         schema_version,engine_version,report,checkpoint,summary,error_message,attempts,max_attempts,
         available_at,started_at,completed_at,created_at,updated_at`,
      [status, typeof request?.primaryOrigin === 'string' ? request.primaryOrigin : null,
        typeof request?.normalizedTerminalUrl === 'string' ? request.normalizedTerminalUrl : null,
        JSON.stringify(report), JSON.stringify(summary ?? {}), id, leaseToken],
    );
    if (!rows[0]) throw new Error('Pro route analysis lease is no longer valid');
    return mapRow(rows[0]);
  }

  /** Saves a bounded traversal slice and releases the lease for the next scheduled invocation. */
  async saveCheckpoint(
    id: string,
    leaseToken: string,
    checkpoint: Record<string, unknown>,
    report: Record<string, unknown>,
  ): Promise<ProRouteAnalysisRecord> {
    const request = report.request as Record<string, unknown> | undefined;
    const summary = report.summary as Record<string, unknown> | undefined;
    const rows = await this.client.unsafe<AnalysisRow[]>(
      `UPDATE pro_route_analyses SET
        status=CASE WHEN attempts >= max_attempts THEN 'partial'::pro_route_analysis_status ELSE 'queued'::pro_route_analysis_status END,
        primary_origin=$1,normalized_terminal_url=$2,
        checkpoint=CASE WHEN attempts >= max_attempts THEN NULL ELSE $3::text::jsonb END,
        report=CASE WHEN attempts >= max_attempts THEN
          jsonb_set(
            $4::text::jsonb,
            '{execution,stopReasons}',
            COALESCE($4::text::jsonb #> '{execution,stopReasons}', '[]'::jsonb)
              || '["Maximum worker slice limit reached"]'::jsonb,
            true
          )
          ELSE $4::text::jsonb END,
        summary=$5::text::jsonb,error_message=NULL,available_at=now(),
        lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,
        completed_at=CASE WHEN attempts >= max_attempts THEN now() ELSE NULL END,updated_at=now()
       WHERE id=$6::uuid AND status='running' AND lease_token=$7::uuid
       RETURNING id,project_id,(SELECT p.domain FROM projects p WHERE p.id=pro_route_analyses.project_id) AS domain,
         submitted_url,primary_origin,normalized_terminal_url,status::text AS status,
         schema_version,engine_version,report,checkpoint,summary,error_message,attempts,max_attempts,
         available_at,started_at,completed_at,created_at,updated_at`,
      [typeof request?.primaryOrigin === 'string' ? request.primaryOrigin : null,
        typeof request?.normalizedTerminalUrl === 'string' ? request.normalizedTerminalUrl : null,
        JSON.stringify(checkpoint), JSON.stringify(report), JSON.stringify(summary ?? {}), id, leaseToken],
    );
    if (!rows[0]) throw new Error('Pro route analysis lease is no longer valid');
    return mapRow(rows[0]);
  }

  async fail(id: string, leaseToken: string, error: string, retryDelayMs = 30_000): Promise<boolean> {
    if (!Number.isInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 3_600_000) {
      throw new RangeError('retryDelayMs must be between 0 and 3600000');
    }
    const rows = await this.client.unsafe<Array<{ id: string }>>(
      `UPDATE pro_route_analyses SET
        status=CASE WHEN attempts < max_attempts THEN 'queued'::pro_route_analysis_status ELSE 'failed'::pro_route_analysis_status END,
        available_at=CASE WHEN attempts < max_attempts THEN now()+($1::int * interval '1 millisecond') ELSE available_at END,
        error_message=$2,checkpoint=CASE WHEN attempts < max_attempts THEN checkpoint ELSE NULL END,
        lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,
        completed_at=CASE WHEN attempts < max_attempts THEN NULL ELSE now() END,updated_at=now()
       WHERE id=$3::uuid AND status='running' AND lease_token=$4::uuid
       RETURNING id`,
      [retryDelayMs, error.slice(0, 1000), id, leaseToken],
    );
    return rows.length > 0;
  }

  async cancel(id: string): Promise<boolean> {
    const rows = await this.client.unsafe<Array<{ id: string }>>(
      `UPDATE pro_route_analyses SET status='cancelled',error_message='Cancelled by user',checkpoint=NULL,
        lease_token=NULL,lease_owner=NULL,lease_expires_at=NULL,completed_at=now(),updated_at=now()
       WHERE id=$1::uuid AND status IN ('queued','running') RETURNING id`, [id],
    );
    return rows.length > 0;
  }

  async appendEvent(input: {
    analysisId: string;
    invocationId: string;
    event: string;
    level?: 'info' | 'warning' | 'error';
    message: string;
    details?: Record<string, unknown>;
    durationMs?: number;
  }): Promise<void> {
    try {
      await this.client.unsafe(
        `INSERT INTO pro_route_analysis_events
          (analysis_id, invocation_id, event, level, message, details, duration_ms, created_at)
         VALUES ($1::uuid, $2, $3, $4, $5, $6::text::jsonb, $7, now())`,
        [input.analysisId, input.invocationId, input.event, input.level ?? 'info',
         input.message.slice(0, 500), JSON.stringify(input.details ?? {}),
         input.durationMs ?? null],
      );
    } catch (error) {
      // Observability must never turn a successful crawl slice into a failed job.
      console.error('[pro-route-events] unable to persist event', {
        analysisId: input.analysisId, invocationId: input.invocationId,
        event: input.event, errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  async listEvents(analysisId: string, limit = 200): Promise<Array<{
    id: number; invocationId: string; event: string; level: string; message: string;
    details: Record<string, unknown>; durationMs: number | null; createdAt: Date | string;
  }>> {
    return this.client.unsafe(
      `SELECT id, "invocationId", event, level, message, details, "durationMs", "createdAt"
       FROM (
         SELECT id, invocation_id AS "invocationId", event, level, message, details,
           duration_ms AS "durationMs", created_at AS "createdAt"
         FROM pro_route_analysis_events
         WHERE analysis_id=$1::uuid
         ORDER BY id DESC
         LIMIT $2
       ) recent_events
       ORDER BY id ASC`,
      [analysisId, Math.max(1, Math.min(500, Math.trunc(limit)))],
    );
  }

  async get(id: string): Promise<ProRouteAnalysisRecord | null> {
    const rows = await this.client.unsafe<AnalysisRow[]>(
      `SELECT ${REPORT_COLUMNS} FROM pro_route_analyses a JOIN projects p ON p.id=a.project_id
       WHERE a.id=$1::uuid LIMIT 1`, [id],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async list(domain: string, limit = 50): Promise<ProRouteAnalysisRecord[]> {
    const normalizedDomain = domain.toLowerCase().replace(/^www\./, '');
    const rows = await this.client.unsafe<AnalysisRow[]>(
      `SELECT ${HISTORY_COLUMNS} FROM pro_route_analyses a JOIN projects p ON p.id=a.project_id
       WHERE p.domain=$1 ORDER BY a.created_at DESC,a.id DESC LIMIT $2`,
      [normalizedDomain, Math.max(1, Math.min(100, Math.trunc(limit)))],
    );
    return rows.map(mapRow);
  }
}
