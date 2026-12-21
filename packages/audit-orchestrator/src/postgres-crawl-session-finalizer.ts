import { analyzeCrawlResult } from '@seo-inspector/analysis-engine';
import { PostgresCrawlSessionRepository } from '@seo-inspector/database';
import type { Sql, TransactionSql } from 'postgres';
import type { SeoAuditReport } from '@seo-inspector/report-engine';
import { deriveAuditLifecycle, deriveSiteDiagnosticInsights, siteDiagnosticsSchema } from '@seo-inspector/shared';
import type { SiteDiagnosticsCollector } from './site-diagnostics.js';
import { toCrawlRunnerResult, restoreCrawlSessionState, type CrawlPersistenceOutput } from './crawl-persistence.js';

interface AuditRow {
  id: string;
  start_url: string;
  started_at: Date | string | null;
  created_at: Date | string;
}
interface SessionOutputRow {
  batch_number: number;
  status: string;
  output: unknown[] | string;
}
interface ProvisionalReportRow {
  report: SeoAuditReport | string;
}
interface LifecycleRow {
  express_status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | null;
  full_status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | null;
  provisional_report: boolean;
  final_report: boolean;
}

function iso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('Database returned an invalid audit timestamp');
  return date.toISOString();
}
function parseJson<T>(value: T | string): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T;
}
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return '{' + Object.keys(record).sort().map((key) =>
      JSON.stringify(key) + ':' + stableJson(record[key]),
    ).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}
function historyFromRows(rows: SessionOutputRow[]): CrawlPersistenceOutput[] {
  if (rows.length === 0) throw new Error('Cannot finalize an Express session without crawl jobs');
  return rows.flatMap((row, index) => {
    if (row.batch_number !== index + 1 || row.status !== 'completed') {
      throw new Error('Express crawl history must contain contiguous completed batches starting at 1');
    }
    const output = parseJson<unknown>(row.output);
    if (!Array.isArray(output)) throw new Error('Persisted crawl session output must be a JSON array');
    return output as CrawlPersistenceOutput[];
  });
}
async function reconcileLifecycle(tx: TransactionSql, auditId: string, now: string): Promise<void> {
  const rows = await tx.unsafe<LifecycleRow[]>(
    `SELECT
      (SELECT status FROM audit_crawl_sessions WHERE audit_id=$1::uuid AND kind='express') AS express_status,
      (SELECT status FROM audit_crawl_sessions WHERE audit_id=$1::uuid AND kind='full') AS full_status,
      EXISTS (SELECT 1 FROM audit_provisional_reports WHERE audit_id=$1::uuid) AS provisional_report,
      EXISTS (SELECT 1 FROM audit_reports WHERE audit_id=$1::uuid) AS final_report`,
    [auditId],
  );
  const row = rows[0];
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

/**
 * Persists an Express-only provisional report. It deliberately does not write
 * check runs, health scores, or the final audit_reports row. Full Audit remains
 * the sole owner of the parent audit's terminal state and final report.
 */
export class PostgresCrawlSessionFinalizer {
  private readonly sessions: PostgresCrawlSessionRepository;

  constructor(
    private readonly client: Sql,
    private readonly collectDiagnostics?: SiteDiagnosticsCollector,
  ) {
    this.sessions = new PostgresCrawlSessionRepository(client);
  }

  async finalizeExpress(auditId: string, generatedAt = new Date().toISOString()): Promise<SeoAuditReport> {
    if (!auditId.trim()) throw new TypeError('auditId must be non-empty');
    const timestamp = iso(generatedAt);
    const sessionRows = await this.client.unsafe<Array<{
      id: string; kind: string; status: string; audit_id: string;
    }>>(
      "SELECT id,kind,status,audit_id FROM audit_crawl_sessions WHERE audit_id=$1::uuid AND kind='express'",
      [auditId],
    );
    const session = sessionRows[0];
    if (!session) throw new Error('Express crawl session does not exist');
    if (session.status !== 'completed') {
      throw new Error('Express crawl session cannot be finalized from status ' + session.status);
    }

    const existing = await this.client.unsafe<ProvisionalReportRow[]>(
      'SELECT report FROM audit_provisional_reports WHERE audit_id=$1::uuid AND session_id=$2::uuid',
      [auditId, session.id],
    );
    if (existing[0]) {
      const report = parseJson<SeoAuditReport>(existing[0].report);
      await this.sessions.reconcileAuditLifecycle(auditId, timestamp);
      return report;
    }

    const jobs = await this.client.unsafe<SessionOutputRow[]>(
      'SELECT batch_number,status,output FROM crawl_session_jobs WHERE session_id=$1::uuid ORDER BY batch_number',
      [session.id],
    );
    const history = historyFromRows(jobs);
    const state = restoreCrawlSessionState(history);
    const crawl = toCrawlRunnerResult(state);
    const audits = await this.client.unsafe<AuditRow[]>(
      'SELECT id,start_url,started_at,created_at FROM audits WHERE id=$1::uuid',
      [auditId],
    );
    const audit = audits[0];
    if (!audit) throw new Error('Audit does not exist');
    const analysis = analyzeCrawlResult({
      audit: {
        id: audit.id,
        siteUrl: audit.start_url,
        startedAt: iso(audit.started_at ?? audit.created_at),
        completedAt: timestamp,
        totalPages: 0,
        discoveredUrls: 0,
        crawledPages: 0,
      },
      generatedAt: timestamp,
      crawl,
    });
    const diagnostics = this.collectDiagnostics ? await this.collectDiagnostics({
      siteUrl: audit.start_url,
      generatedAt: timestamp,
      ...(analysis.report.sitemapProfile ? { sitemapProfile: analysis.report.sitemapProfile } : {}),
    }) : undefined;
    const report: SeoAuditReport = diagnostics ? {
      ...analysis.report,
      siteDiagnostics: siteDiagnosticsSchema.parse({
        ...diagnostics,
        insights: deriveSiteDiagnosticInsights(diagnostics.signals, timestamp),
      }),
    } : analysis.report;

    const persisted = await this.client.begin(async (tx) => {
      const lockedAudits = await tx.unsafe<AuditRow[]>(
        'SELECT id,start_url,started_at,created_at FROM audits WHERE id=$1::uuid FOR UPDATE',
        [auditId],
      );
      if (!lockedAudits[0]) throw new Error('Audit does not exist');
      const lockedSessions = await tx.unsafe<Array<{ status: string }>>(
        'SELECT status FROM audit_crawl_sessions WHERE id=$1::uuid AND audit_id=$2::uuid AND kind=\'express\' FOR UPDATE',
        [session.id, auditId],
      );
      if (lockedSessions[0]?.status !== 'completed') {
        throw new Error('Express crawl session changed before provisional report persistence');
      }
      const currentJobs = await tx.unsafe<SessionOutputRow[]>(
        'SELECT batch_number,status,output FROM crawl_session_jobs WHERE session_id=$1::uuid ORDER BY batch_number',
        [session.id],
      );
      const currentHistory = historyFromRows(currentJobs);
      if (stableJson(currentHistory) !== stableJson(history)) {
        throw new Error('Express crawl history changed while the provisional report was being analyzed');
      }
      const prior = await tx.unsafe<ProvisionalReportRow[]>(
        'SELECT report FROM audit_provisional_reports WHERE audit_id=$1::uuid AND session_id=$2::uuid',
        [auditId, session.id],
      );
      if (prior[0]) return parseJson<SeoAuditReport>(prior[0].report);

      await tx.unsafe(
        'INSERT INTO audit_provisional_reports (audit_id,session_id,schema_version,report,generated_at) VALUES ($1::uuid,$2::uuid,$3,$4::jsonb,$5::timestamptz)',
        [auditId, session.id, report.schemaVersion, JSON.stringify(report), timestamp],
      );
      await reconcileLifecycle(tx, auditId, timestamp);
      return report;
    });
    // Also reconcile the idempotent/concurrent-existing path after commit.
    await this.sessions.reconcileAuditLifecycle(auditId, timestamp);
    return persisted;
  }
}
