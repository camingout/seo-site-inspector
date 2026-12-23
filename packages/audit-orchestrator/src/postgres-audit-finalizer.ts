import { createHash, randomUUID } from 'node:crypto';
import type { Sql } from 'postgres';
import { analyzeCrawlResult, type AuditAnalysisResult } from '@seo-inspector/analysis-engine';
import { normalizeUrl, TEMPLATE_AUDIT_UNSELECTED_REASON, type CrawlSessionState } from '@seo-inspector/crawler';
import type { SeoAuditReport } from '@seo-inspector/report-engine';
import { deriveSiteDiagnosticInsights, siteDiagnosticsSchema } from '@seo-inspector/shared';
import type { SiteDiagnosticsCollector } from './site-diagnostics.js';
import { restoreCrawlSessionState, toCrawlRunnerResult, type CrawlPersistenceOutput } from './crawl-persistence.js';

interface AuditRow {
  id: string;
  start_url: string;
  status: string;
  started_at: Date | string | null;
  created_at: Date | string;
  configuration?: Record<string, unknown> | string;
}

interface CrawlJobRow {
  batch_number: number;
  status: string;
  output: unknown[] | string;
}

interface UrlRow {
  id: string;
  normalized_url: string;
}

interface ReportRow {
  report: SeoAuditReport | string;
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

function fingerprint(
  result: AuditAnalysisResult['checkResults'][number],
  normalizedUrl: string,
): string {
  return createHash('sha256').update(stableJson([
    result.check, result.category, result.scope, result.severity, result.status,
    normalizedUrl, result.message, result.recommendation, result.evidence, result.ruleVersion,
  ])).digest('hex');
}

function checkRows(
  results: AuditAnalysisResult['checkResults'],
  urlIds: Map<string, string>,
) {
  return results.map((result) => {
    let normalizedUrl: string | null = null;
    try {
      normalizedUrl = normalizeUrl(result.url);
    } catch {
      // Site-level diagnostics without a crawlable URL remain unlinked.
    }
    return {
      check_id: result.check,
      category: result.category,
      scope: result.scope,
      severity: result.severity,
      status: result.status,
      url_id: result.scope === 'site' || !normalizedUrl ? null : urlIds.get(normalizedUrl) ?? null,
      message: result.message,
      recommendation: result.recommendation,
      evidence: result.evidence,
      affected_count: result.status === 'failed' ? 1 : 0,
      checked_count: result.status === 'passed' || result.status === 'failed' ? 1 : 0,
      fingerprint: fingerprint(result, normalizedUrl ?? result.url),
    };
  });
}

function asReport(value: SeoAuditReport | string): SeoAuditReport {
  return parseJson<SeoAuditReport>(value);
}

/**
 * Finalizes a durable crawl exactly once. Crawl output is replayed and analyzed
 * outside the write transaction; the audit row is then locked and job completion
 * is revalidated before all report rows and the terminal status are committed.
 */
export class PostgresAuditFinalizer {
  constructor(
    private readonly client: Sql,
    private readonly collectDiagnostics?: SiteDiagnosticsCollector,
  ) {}

  async finalizeReadyAudits(
    generatedAt = new Date().toISOString(),
    limit = 10,
  ): Promise<SeoAuditReport[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError('limit must be an integer between 1 and 100');
    }
    const ready = await this.client.unsafe<Array<{ id: string }>>(
      "SELECT a.id FROM audits a " +
      "WHERE a.status='running' " +
      "AND EXISTS (SELECT 1 FROM crawl_jobs j WHERE j.audit_id=a.id) " +
      "AND NOT EXISTS (SELECT 1 FROM crawl_jobs j WHERE j.audit_id=a.id AND j.status <> 'completed') " +
      "AND (a.finalization_attempted_at IS NULL OR a.finalization_attempted_at <= now() - interval '5 minutes') " +
      "ORDER BY a.finalization_attempted_at NULLS FIRST,a.started_at NULLS FIRST,a.created_at,a.id LIMIT $1",
      [limit],
    );
    const reports: SeoAuditReport[] = [];
    for (const audit of ready) {
      try {
        reports.push(await this.finalize(audit.id, generatedAt));
      } catch (error) {
        // Back off failed finalization attempts so an old broken audit cannot
        // occupy every limited ready-audit query on subsequent worker runs.
        try {
          await this.client.unsafe(
            'UPDATE audits SET finalization_attempted_at=now() WHERE id=$1::uuid AND status=\'running\'',
            [audit.id],
          );
        } catch (recordError) {
          console.error(`Unable to record finalization retry time for audit ${audit.id}.`, recordError);
        }
        console.error(`Failed to finalize audit ${audit.id}; it will be retried after the backoff window.`, error);
      }
    }
    return reports;
  }

  async finalize(auditId: string, generatedAt = new Date().toISOString()): Promise<SeoAuditReport> {
    return this.finalizeFromSource(auditId, generatedAt, null);
  }

  /**
   * Finalizes a completed Full crawl session using its independent batch history.
   * Express sessions are intentionally rejected as a source of the final report.
   */
  async finalizeFullSession(
    auditId: string,
    sessionId: string,
    generatedAt = new Date().toISOString(),
  ): Promise<SeoAuditReport> {
    if (!sessionId.trim()) throw new TypeError('sessionId must be non-empty');
    return this.finalizeFromSource(auditId, generatedAt, sessionId);
  }

  private async finalizeFromSource(
    auditId: string,
    generatedAt: string,
    sessionId: string | null,
  ): Promise<SeoAuditReport> {
    if (!auditId.trim()) throw new TypeError('auditId must be non-empty');
    const timestamp = iso(generatedAt);

    const auditRows = await this.client.unsafe<AuditRow[]>(
      'SELECT id,start_url,status,started_at,created_at,configuration FROM audits WHERE id=$1::uuid',
      [auditId],
    );
    const audit = auditRows[0];
    if (!audit) throw new Error('Audit does not exist');
    if (audit.status === 'completed') return this.readReport(auditId);
    if (audit.status !== 'running') {
      throw new Error('Audit cannot be finalized from status ' + audit.status);
    }

    if (sessionId) {
      const sessions = await this.client.unsafe<Array<{ kind: string; status: string }>>(
        'SELECT kind,status FROM audit_crawl_sessions WHERE id=$1::uuid AND audit_id=$2::uuid',
        [sessionId, auditId],
      );
      if (sessions[0]?.kind !== 'full' || sessions[0]?.status !== 'completed') {
        throw new Error('Full crawl session must exist and be completed before finalization');
      }
    }
    const jobs = await this.client.unsafe<CrawlJobRow[]>(
      sessionId
        ? 'SELECT batch_number,status,output FROM crawl_session_jobs WHERE session_id=$1::uuid ORDER BY batch_number'
        : 'SELECT batch_number,status,output FROM crawl_jobs WHERE audit_id=$1::uuid ORDER BY batch_number',
      [sessionId ?? auditId],
    );
    this.assertCompletedJobs(jobs);

    const history: CrawlPersistenceOutput[] = jobs.flatMap((job, index) => {
      if (job.batch_number !== index + 1) {
        throw new Error('Persisted crawl job history must contain contiguous batch numbers starting at 1');
      }
      const output = parseJson<unknown>(job.output);
      if (!Array.isArray(output)) throw new Error('Persisted crawl job output must be a JSON array');
      return output as CrawlPersistenceOutput[];
    });

    const state: CrawlSessionState = restoreCrawlSessionState(history);
    const crawl = toCrawlRunnerResult(state);
    const analysis: AuditAnalysisResult = analyzeCrawlResult({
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
    const configuration = audit.configuration
      ? parseJson<Record<string, unknown>>(audit.configuration)
      : {};
    const rawTemplateAudit = configuration.templateAudit && typeof configuration.templateAudit === 'object'
      ? configuration.templateAudit as Omit<NonNullable<SeoAuditReport['audit']['templateAudit']>, 'checkedUrlCount' | 'templates'> & {
        templates: Array<Omit<NonNullable<SeoAuditReport['audit']['templateAudit']>['templates'][number], 'checkedUrls' | 'checkedUrlCount'>>;
      }
      : undefined;
    const checkedTemplateUrls = new Set(state.pages
      .filter((page) => page.parsed !== null)
      .map((page) => page.requestedUrl));
    const queueItemsByUrl = new Map(state.queueSnapshot.items.map((item) => [item.url, item]));
    const templateAudit = rawTemplateAudit ? {
      ...rawTemplateAudit,
      templates: rawTemplateAudit.templates.map((template) => {
        const candidateUrls = (template as typeof template & { candidateUrls?: string[] }).candidateUrls
          ?? template.selectedUrls;
        const selectedUrls = candidateUrls.filter((url) =>
          queueItemsByUrl.has(url) && queueItemsByUrl.get(url)?.skipReason !== TEMPLATE_AUDIT_UNSELECTED_REASON,
        );
        const publicTemplate = Object.fromEntries(
          Object.entries(template).filter(([key]) => key !== 'candidateUrls'),
        ) as typeof template;
        const checkedUrls = selectedUrls.filter((url) => checkedTemplateUrls.has(url));
        return { ...publicTemplate, selectedUrls, checkedUrls, checkedUrlCount: checkedUrls.length };
      }),
      selectedUrlCount: rawTemplateAudit.templates.reduce((total, template) => {
        const candidateUrls = (template as typeof template & { candidateUrls?: string[] }).candidateUrls
          ?? template.selectedUrls;
        return total + candidateUrls.filter((url) =>
          queueItemsByUrl.get(url)?.skipReason !== TEMPLATE_AUDIT_UNSELECTED_REASON,
        ).length;
      }, 0),
      checkedUrlCount: rawTemplateAudit.templates.reduce((total, template) => {
        const candidateUrls = (template as typeof template & { candidateUrls?: string[] }).candidateUrls
          ?? template.selectedUrls;
        return total + candidateUrls.filter((url) =>
          queueItemsByUrl.has(url) && queueItemsByUrl.get(url)?.skipReason !== TEMPLATE_AUDIT_UNSELECTED_REASON &&
          checkedTemplateUrls.has(url),
        ).length;
      }, 0),
    } : undefined;
    const reportBase: SeoAuditReport = {
      ...analysis.report,
      audit: {
        ...analysis.report.audit,
        auditType: configuration.auditType === 'template_deep' ? 'template_deep' : 'full',
        ...(templateAudit ? { templateAudit } : {}),
      },
    };
    const assessedReportBase: SeoAuditReport = templateAudit ? {
      ...reportBase,
      findings: reportBase.findings.map((finding) => {
        if (finding.scope !== 'page') return finding;
        const matches = templateAudit.templates.map((template) => ({
          template,
          urls: finding.affectedUrls.filter((url) => template.checkedUrls.includes(url)),
        })).filter((match) => match.urls.length > 0);
        if (matches.length === 0) return finding;
        const matchedUrls = new Set(matches.flatMap((match) => match.urls));
        const checkedUrls = new Set(matches.flatMap((match) => match.template.checkedUrls));
        const matchedRepresentativeCount = matchedUrls.size;
        const checkedRepresentativeCount = checkedUrls.size;
        const templateUrlCount = matches.reduce((total, match) => total + match.template.urlCount, 0);
        const classification = matches.some((match) => match.urls.length >= 2)
          ? 'confirmed_template_problem' as const
          : matches.some((match) => match.template.urlCount > match.urls.length)
            ? 'likely_systemic_problem' as const
            : 'individual_url_issue' as const;
        return {
          ...finding,
          templateAssessment: {
            classification,
            templateKeys: matches.map((match) => match.template.key),
            matchedRepresentativeCount,
            checkedRepresentativeCount,
            templateUrlCount,
          },
        };
      }),
    } : reportBase;
    const report: SeoAuditReport = diagnostics ? {
      ...assessedReportBase,
      siteDiagnostics: siteDiagnosticsSchema.parse({
        ...diagnostics,
        insights: deriveSiteDiagnosticInsights(diagnostics.signals, timestamp),
      }),
    } : assessedReportBase;

    return this.client.begin(async (tx) => {
      const lockedRows = await tx.unsafe<AuditRow[]>(
        'SELECT id,start_url,status,started_at,created_at,configuration FROM audits WHERE id=$1::uuid FOR UPDATE',
        [auditId],
      );
      const locked = lockedRows[0];
      if (!locked) throw new Error('Audit does not exist');
      if (locked.status === 'completed') {
        const existing = await tx.unsafe<ReportRow[]>(
          'SELECT report FROM audit_reports WHERE audit_id=$1::uuid',
          [auditId],
        );
        if (!existing[0]) throw new Error('Completed audit is missing its persisted report');
        return asReport(existing[0].report);
      }
      if (locked.status !== 'running') {
        throw new Error('Audit cannot be finalized from status ' + locked.status);
      }

      if (sessionId) {
        const lockedSession = await tx.unsafe<Array<{ kind: string; status: string }>>(
          'SELECT kind,status FROM audit_crawl_sessions WHERE id=$1::uuid AND audit_id=$2::uuid FOR UPDATE',
          [sessionId, auditId],
        );
        if (lockedSession[0]?.kind !== 'full' || lockedSession[0]?.status !== 'completed') {
          throw new Error('Full crawl session changed before final report persistence');
        }
      }
      const currentJobs = await tx.unsafe<CrawlJobRow[]>(
        sessionId
          ? 'SELECT batch_number,status,output FROM crawl_session_jobs WHERE session_id=$1::uuid ORDER BY batch_number'
          : 'SELECT batch_number,status,output FROM crawl_jobs WHERE audit_id=$1::uuid ORDER BY batch_number',
        [sessionId ?? auditId],
      );
      this.assertCompletedJobs(currentJobs);
      const sameJobHistory = currentJobs.length === jobs.length && currentJobs.every((current, index) => {
        const original = jobs[index];
        if (!original || current.batch_number !== original.batch_number || current.status !== original.status) {
          return false;
        }
        return stableJson(parseJson<unknown>(current.output)) === stableJson(parseJson<unknown>(original.output));
      });
      if (!sameJobHistory) {
        throw new Error(sessionId ? 'Full crawl session history changed while the audit was being analyzed' : 'Crawl job history changed while the audit was being analyzed');
      }

      const urls = await tx.unsafe<UrlRow[]>(
        'SELECT id,normalized_url FROM urls WHERE audit_id=$1::uuid',
        [auditId],
      );
      const urlIds = new Map(urls.map((url) => [url.normalized_url, url.id]));
      const checkRunId = randomUUID();
      const healthScoreId = randomUUID();
      const checkVersions = [...new Set(analysis.checkResults.map((result) =>
        result.check + '@' + result.ruleVersion,
      ))].sort().join(',');

      await tx.unsafe(
        "INSERT INTO check_runs (id,audit_id,checks_version,configuration,status,started_at,completed_at) " +
        "VALUES ($1::uuid,$2::uuid,$3,'{}'::jsonb,'completed',$4::timestamptz,$5::timestamptz)",
        [checkRunId, auditId, checkVersions || 'none', timestamp, timestamp],
      );

      const rows = checkRows(analysis.checkResults, urlIds);
      for (let offset = 0; offset < rows.length; offset += 500) {
        const chunk = rows.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [auditId, checkRunId];
        const values = chunk.map((row) => {
          const start = parameters.length + 1;
          parameters.push(
            row.check_id, row.category, row.scope, row.severity, row.status, row.url_id,
            row.message, row.recommendation, JSON.stringify(row.evidence),
            row.affected_count, row.checked_count, row.fingerprint,
          );
          return '(' + [
            '$1::uuid', '$2::uuid', '$' + start, '$' + (start + 1),
            '$' + (start + 2) + '::check_scope', '$' + (start + 3) + '::check_severity',
            '$' + (start + 4) + '::check_result_status', '$' + (start + 5) + '::uuid',
            '$' + (start + 6), '$' + (start + 7), '$' + (start + 8) + '::jsonb',
            '$' + (start + 9), '$' + (start + 10), '$' + (start + 11),
          ].join(',') + ')';
        });
        await tx.unsafe(
          'INSERT INTO check_results ' +
          '(audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint) ' +
          'VALUES ' + values.join(','),
          parameters,
        );
      }

      const score = report.healthScore;
      await tx.unsafe(
        'INSERT INTO health_scores ' +
        '(id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration) ' +
        'VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)',
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );

      for (const moduleScore of score.modules) {
        await tx.unsafe(
          'INSERT INTO module_scores ' +
          '(health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details) ' +
          'VALUES ($1::uuid,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::module_score_status,$12::jsonb)',
          [
            healthScoreId, moduleScore.module, moduleScore.weight, moduleScore.score, moduleScore.totalChecks,
            moduleScore.testedChecks, moduleScore.insufficientDataChecks, moduleScore.skippedChecks,
            moduleScore.failedChecks, moduleScore.affectedPages, moduleScore.status,
            JSON.stringify({ penalty: moduleScore.penalty, explanation: moduleScore.explanation }),
          ],
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(report), timestamp],
      );
      await tx.unsafe(
        "UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL " +
        "WHERE id=$2::uuid AND status='running'",
        [timestamp, auditId],
      );
      // Return the same enriched report that was persisted, including independent site diagnostics.
      return report;
    });
  }

  private assertCompletedJobs(jobs: CrawlJobRow[]): void {
    if (jobs.length === 0) throw new Error('Cannot finalize an audit without crawl jobs');
    if (jobs.some((job) => job.status !== 'completed')) {
      throw new Error('Cannot finalize an audit until every crawl job is completed');
    }
  }

  private async readReport(auditId: string): Promise<SeoAuditReport> {
    const rows = await this.client.unsafe<ReportRow[]>(
      'SELECT report FROM audit_reports WHERE audit_id=$1::uuid',
      [auditId],
    );
    if (!rows[0]) throw new Error('Completed audit is missing its persisted report');
    return asReport(rows[0].report);
  }
}
