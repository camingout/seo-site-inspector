import type postgres from 'postgres';

export type ProRouteAnalysisStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'partial'
  | 'blocked'
  | 'failed'
  | 'cancelled';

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
  summary: Record<string, unknown>;
  errorMessage: string | null;
  startedAt: Date | string | null;
  completedAt: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

type Sql = ReturnType<typeof postgres>;

interface AnalysisRow {
  id: string;
  project_id: string;
  domain: string;
  submitted_url: string;
  primary_origin: string | null;
  normalized_terminal_url: string | null;
  status: ProRouteAnalysisStatus;
  schema_version: string;
  engine_version: string;
  report: Record<string, unknown> | null;
  summary: Record<string, unknown>;
  error_message: string | null;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function mapRow(row: AnalysisRow): ProRouteAnalysisRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    domain: row.domain,
    submittedUrl: row.submitted_url,
    primaryOrigin: row.primary_origin,
    normalizedTerminalUrl: row.normalized_terminal_url,
    status: row.status,
    schemaVersion: row.schema_version,
    engineVersion: row.engine_version,
    report: row.report,
    summary: row.summary ?? {},
    errorMessage: row.error_message,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function projectDomain(submittedUrl: string): string {
  const hostname = new URL(submittedUrl).hostname.toLowerCase();
  return hostname.startsWith('www.') ? hostname.slice(4) : hostname;
}

export class PostgresProRouteAnalysisRepository {
  constructor(private readonly client: Sql) {}

  async create(input: { id: string; submittedUrl: string; engineVersion: string }): Promise<ProRouteAnalysisRecord> {
    const domain = projectDomain(input.submittedUrl);
    return this.client.begin(async (tx) => {
      await tx.unsafe('SELECT pg_advisory_xact_lock(hashtext($1))', [domain]);
      const existing = await tx.unsafe<Array<{ id: string }>>(
        'SELECT id FROM projects WHERE domain=$1 ORDER BY created_at,id LIMIT 1 FOR UPDATE',
        [domain],
      );
      let projectId = existing[0]?.id;
      if (!projectId) {
        const created = await tx.unsafe<Array<{ id: string }>>(
          'INSERT INTO projects (name,domain) VALUES ($1,$2) RETURNING id',
          [domain, domain],
        );
        projectId = created[0]?.id;
      }
      if (!projectId) throw new Error('Unable to create or locate the site project');

      const rows = await tx.unsafe<AnalysisRow[]>(
        `INSERT INTO pro_route_analyses
          (id,project_id,submitted_url,engine_version,status,created_at,updated_at)
         VALUES ($1::uuid,$2::uuid,$3,$4,'queued',now(),now())
         RETURNING id,project_id,(SELECT p.domain FROM projects p WHERE p.id=pro_route_analyses.project_id) AS domain,submitted_url,primary_origin,
           normalized_terminal_url,status::text AS status,schema_version,engine_version,
           report,summary,error_message,started_at,completed_at,created_at,updated_at`,
        [input.id, projectId, input.submittedUrl, input.engineVersion],
      );
      if (!rows[0]) throw new Error('Unable to persist Pro route analysis');
      return mapRow(rows[0]);
    });
  }

  async markRunning(id: string): Promise<void> {
    const rows = await this.client.unsafe<Array<{ id: string }>>(
      `UPDATE pro_route_analyses SET status='running',started_at=COALESCE(started_at,now()),
        updated_at=now() WHERE id=$1::uuid AND status='queued' RETURNING id`,
      [id],
    );
    if (!rows[0]) throw new Error('Pro route analysis is not in the queued state');
  }

  async complete(id: string, report: Record<string, unknown>): Promise<ProRouteAnalysisRecord> {
    const request = report.request as Record<string, unknown> | undefined;
    const summary = report.summary as Record<string, unknown> | undefined;
    const reportStatus = report.status;
    const status: ProRouteAnalysisStatus =
      reportStatus === 'blocked' ? 'blocked' : reportStatus === 'partial' ? 'partial' : 'completed';
    const rows = await this.client.unsafe<AnalysisRow[]>(
      `UPDATE pro_route_analyses SET status=$1::pro_route_analysis_status,
        primary_origin=$2,normalized_terminal_url=$3,report=$4::text::jsonb,
        summary=$5::text::jsonb,error_message=NULL,completed_at=now(),updated_at=now()
       WHERE id=$6::uuid AND status='running'
       RETURNING id,project_id,(SELECT p.domain FROM projects p WHERE p.id=pro_route_analyses.project_id) AS domain,
         submitted_url,primary_origin,normalized_terminal_url,status::text AS status,
         schema_version,engine_version,report,summary,error_message,started_at,
         completed_at,created_at,updated_at`,
      [
        status,
        typeof request?.primaryOrigin === 'string' ? request.primaryOrigin : null,
        typeof request?.normalizedTerminalUrl === 'string' ? request.normalizedTerminalUrl : null,
        JSON.stringify(report),
        JSON.stringify(summary ?? {}),
        id,
      ],
    );
    if (!rows[0]) throw new Error('Unable to finalize Pro route analysis');
    return mapRow(rows[0]);
  }

  async fail(id: string, error: string, status: 'failed' | 'cancelled' = 'failed'): Promise<void> {
    await this.client.unsafe(
      `UPDATE pro_route_analyses SET status=$1::pro_route_analysis_status,
        error_message=$2,completed_at=now(),updated_at=now()
       WHERE id=$3::uuid AND status IN ('queued','running')`,
      [status, error.slice(0, 1000), id],
    );
  }

  async get(id: string): Promise<ProRouteAnalysisRecord | null> {
    const rows = await this.client.unsafe<AnalysisRow[]>(
      `SELECT a.id,a.project_id,p.domain,a.submitted_url,a.primary_origin,
        a.normalized_terminal_url,a.status::text AS status,a.schema_version,
        a.engine_version,a.report,a.summary,a.error_message,a.started_at,
        a.completed_at,a.created_at,a.updated_at
       FROM pro_route_analyses a JOIN projects p ON p.id=a.project_id
       WHERE a.id=$1::uuid LIMIT 1`,
      [id],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async list(domain: string, limit = 50): Promise<ProRouteAnalysisRecord[]> {
    const normalizedDomain = domain.toLowerCase().replace(/^www\./, '');
    const rows = await this.client.unsafe<AnalysisRow[]>(
      `SELECT a.id,a.project_id,p.domain,a.submitted_url,a.primary_origin,
        a.normalized_terminal_url,a.status::text AS status,a.schema_version,
        a.engine_version,a.report,a.summary,a.error_message,a.started_at,
        a.completed_at,a.created_at,a.updated_at
       FROM pro_route_analyses a JOIN projects p ON p.id=a.project_id
       WHERE p.domain=$1 ORDER BY a.created_at DESC,a.id DESC LIMIT $2`,
      [normalizedDomain, Math.max(1, Math.min(100, Math.trunc(limit)))],
    );
    return rows.map(mapRow);
  }
}
