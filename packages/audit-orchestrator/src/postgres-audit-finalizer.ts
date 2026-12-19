import { createHash, randomUUID } from 'node:crypto';
import type { Sql } from 'postgres';
import { analyzeCrawlResult, type AuditAnalysisResult } from '@seo-inspector/analysis-engine';
import { normalizeUrl, type CrawlSessionState } from '@seo-inspector/crawler';
import type { SeoAuditReport } from '@seo-inspector/report-engine';
import { restoreCrawlSessionState, toCrawlRunnerResult, type CrawlPersistenceOutput } from './crawl-persistence.js';

interface AuditRow {
  id: string;
  start_url: string;
  status: string;
  started_at: Date | string | null;
  created_at: Date | string;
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

function fingerprint(result: AuditAnalysisResult['checkResults'][number], normalizedUrl: string): string {
  return createHash('sha256').update(stableJson([
    result.check, result.category, result.scope, result.severity, result.status,
    normalizedUrl, result.message, result.recommendation, result.evidence, result.ruleVersion,
  ])).digest('hex');
}

function checkRows(results: AuditAnalysisResult['checkResults'], urlIds: Map<string, string>) {
  return results.map((result) => {
    let normalizedUrl: string | null = null;
    try { normalizedUrl = normalizeUrl(result.url); } catch { /* Keep non-URL diagnostics unlinked. */ }
    return {
      check_id: result.check,
      category: result.category,
      scope: result.scope,
      severity: result.severity,
      status: result.status,
      url_id: normalizedUrl ? urlIds.get(normalizedUrl) ?? null : null,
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
  constructor(private readonly client: Sql) {}

  async finalize(auditId: string, generatedAt = new Date().toISOString()): Promise<SeoAuditReport> {
    if (!auditId.trim()) throw new TypeError('auditId must be non-empty');
    const timestamp = iso(generatedAt);

    const auditRows = await this.client.unsafe<AuditRow[]>(
      'SELECT id,start_url,status,started_at,created_at FROM audits WHERE id=$1::uuid',
      [auditId],
    );
    const audit = auditRows[0];
    if (!audit) throw new Error('Audit does not exist');
    if (audit.status === 'completed') return this.readReport(auditId);
    if (audit.status !== 'running') throw new Error(`Audit cannot be finalized from status ${audit.status}`);

    const jobs = await this.client.unsafe<CrawlJobRow[]>(
      'SELECT batch_number,status,output FROM crawl_jobs WHERE audit_id=$1::uuid ORDER BY batch_number',
      [auditId],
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

    return this.client.begin(async (tx) => {
      const lockedRows = await tx.unsafe<AuditRow[]>(
        'SELECT id,start_url,status,started_at,created_at FROM audits WHERE id=$1::uuid FOR UPDATE',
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
      if (locked.status !== 'running') throw new Error(`Audit cannot be finalized from status ${locked.status}`);

      const currentJobs = await tx.unsafe<CrawlJobRow[]>(
        'SELECT batch_number,status,output FROM crawl_jobs WHERE audit_id=$1::uuid ORDER BY batch_number',
        [auditId],
      );
      this.assertCompletedJobs(currentJobs);
      if (currentJobs.length !== jobs.length) {
        throw new Error('Crawl job history changed while the audit was being analyzed');
      }

      const urls = await tx.unsafe<UrlRow[]>(
        'SELECT id,normalized_url FROM urls WHERE audit_id=$1::uuid',
        [auditId],
      );
      const urlIds = new Map(urls.map((url) => [url.normalized_url, url.id]));
      const checkRunId = randomUUID();
      const healthScoreId = randomUUID();
      const checkVersions = [...new Set(analysis.checkResults.map((result) =>
        `${result.check}@${result.ruleVersion}`,
      ))].sort().join(',');
      await tx.unsafe(
        `INSERT INTO check_runs (id,audit_id,checks_version,configuration,status,started_at,completed_at)
         VALUES ($1::uuid,$2::uuid,$3,'{}'::jsonb,'completed',$4::timestamptz,$5::timestamptz)`,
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
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return '(' + [
            '$1::uuid', '
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + start, '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return '(' + [
            '$1::uuid', '$' + start, '$' + (start + 1), '$' + (start + 2),
            '$' + (start + 3), '$' + (start + 4), '$' + (start + 5), '$' + (start + 6),
            '$' + (start + 7), '$' + (start + 8),
            '$' + (start + 9) + '::module_score_status', '$' + (start + 10) + '::jsonb',
          ].join(',') + ')';
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 1),
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 2) + '::check_scope', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 3) + '::check_severity',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 4) + '::check_result_status', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 5) + '::uuid',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 6), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 7), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 8) + '::jsonb',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 9), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 10), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 11),
          ].join(',') + ')';
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + start, '
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + start, '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 1),
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 2) + '::check_scope', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 3) + '::check_severity',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 4) + '::check_result_status', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 5) + '::uuid',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 6), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 7), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 8) + '::jsonb',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 9), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 10), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 11),
          ].join(',') + ')';
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 1), '
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + start, '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 1),
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 2) + '::check_scope', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 3) + '::check_severity',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 4) + '::check_result_status', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 5) + '::uuid',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 6), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 7), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 8) + '::jsonb',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 9), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 10), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 11),
          ].join(',') + ')';
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 2),
            '
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + start, '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 1),
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 2) + '::check_scope', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 3) + '::check_severity',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 4) + '::check_result_status', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 5) + '::uuid',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 6), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 7), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 8) + '::jsonb',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 9), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 10), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 11),
          ].join(',') + ')';
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 3), '
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + start, '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 1),
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 2) + '::check_scope', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 3) + '::check_severity',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 4) + '::check_result_status', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 5) + '::uuid',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 6), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 7), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 8) + '::jsonb',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 9), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 10), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 11),
          ].join(',') + ')';
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 4), '
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + start, '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 1),
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 2) + '::check_scope', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 3) + '::check_severity',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 4) + '::check_result_status', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 5) + '::uuid',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 6), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 7), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 8) + '::jsonb',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 9), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 10), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 11),
          ].join(',') + ')';
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 5), '
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + start, '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 1),
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 2) + '::check_scope', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 3) + '::check_severity',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 4) + '::check_result_status', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 5) + '::uuid',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 6), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 7), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 8) + '::jsonb',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 9), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 10), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 11),
          ].join(',') + ')';
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 6),
            '
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + start, '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 1),
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 2) + '::check_scope', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 3) + '::check_severity',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 4) + '::check_result_status', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 5) + '::uuid',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 6), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 7), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 8) + '::jsonb',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 9), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 10), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 11),
          ].join(',') + ')';
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 7), '
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + start, '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 1),
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 2) + '::check_scope', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 3) + '::check_severity',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 4) + '::check_result_status', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 5) + '::uuid',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 6), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 7), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 8) + '::jsonb',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 9), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 10), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 11),
          ].join(',') + ')';
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 8),
            '
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + start, '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 1),
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 2) + '::check_scope', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 3) + '::check_severity',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 4) + '::check_result_status', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 5) + '::uuid',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 6), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 7), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 8) + '::jsonb',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 9), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 10), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 11),
          ].join(',') + ')';
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 9) + '::module_score_status', '
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + start, '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 1),
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 2) + '::check_scope', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 3) + '::check_severity',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 4) + '::check_result_status', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 5) + '::uuid',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 6), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 7), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 8) + '::jsonb',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 9), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 10), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 11),
          ].join(',') + ')';
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 10) + '::jsonb',
          ].join(',') + ')';
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + start, '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 1),
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 2) + '::check_scope', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 3) + '::check_severity',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 4) + '::check_result_status', '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 5) + '::uuid',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 6), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 7), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 8) + '::jsonb',
            '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 9), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 10), '
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
 + (start + 11),
          ].join(',') + ')';
        });
        await tx.unsafe(
          `INSERT INTO check_results
           (audit_id,check_run_id,check_id,category,scope,severity,status,url_id,message,recommendation,evidence,affected_count,checked_count,fingerprint)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      const score = analysis.report.healthScore;
      await tx.unsafe(
        `INSERT INTO health_scores
         (id,audit_id,check_run_id,scoring_version,overall_score,coverage,applicable_weight,tested_weight,critical_issues,configuration)
         VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
        [
          healthScoreId, auditId, checkRunId, score.version, score.overallScore,
          score.coverage, score.applicableWeight, score.testedWeight, score.criticalIssues,
          JSON.stringify({ explanation: score.explanation }),
        ],
      );
      const modules = score.modules.map((module) => ({
        module_id: module.module,
        weight: module.weight,
        score: module.score,
        total_checks: module.totalChecks,
        tested_checks: module.testedChecks,
        insufficient_data_checks: module.insufficientDataChecks,
        skipped_checks: module.skippedChecks,
        issues_count: module.failedChecks,
        affected_pages: module.affectedPages,
        status: module.status,
        details: { penalty: module.penalty, explanation: module.explanation },
      }));
      for (let offset = 0; offset < modules.length; offset += 500) {
        const chunk = modules.slice(offset, offset + 500);
        const parameters: Array<string | number | null> = [healthScoreId];
        const values = chunk.map((module) => {
          const start = parameters.length + 1;
          parameters.push(
            module.module_id, module.weight, module.score, module.total_checks, module.tested_checks,
            module.insufficient_data_checks, module.skipped_checks, module.issues_count,
            module.affected_pages, module.status, JSON.stringify(module.details),
          );
          return `($1::uuid,${start},${start + 1},${start + 2},${start + 3},${start + 4},
            ${start + 5},${start + 6},${start + 7},${start + 8},
            ${start + 9}::module_score_status,${start + 10}::jsonb)`;
        });
        await tx.unsafe(
          `INSERT INTO module_scores
           (health_score_id,module_id,weight,score,total_checks,tested_checks,insufficient_data_checks,skipped_checks,issues_count,affected_pages,status,details)
           VALUES ${values.join(',')}`,
          parameters,
        );
      }

      await tx.unsafe(
        'INSERT INTO audit_reports (audit_id,schema_version,report,generated_at) VALUES ($1::uuid,$2,$3::jsonb,$4::timestamptz)',
        [auditId, analysis.report.schemaVersion, JSON.stringify(analysis.report), timestamp],
      );
      await tx.unsafe(
        `UPDATE audits SET status='completed',completed_at=$1::timestamptz,error_message=NULL
         WHERE id=$2::uuid AND status='running'`,
        [timestamp, auditId],
      );
      return analysis.report;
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
