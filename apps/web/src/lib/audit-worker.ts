import { randomUUID } from 'node:crypto';
import { PostgresPageObservationRepository, type createPostgresClient } from '@seo-inspector/database';
import { AuditJobRunner, createCrawlBatchHandler, PostgresAuditFinalizer, PostgresAuditJobRepository, runPostgresAuditWorkerOnce } from '@seo-inspector/audit-orchestrator';
import type { CrawlPersistenceOutput } from '@seo-inspector/audit-orchestrator';
import { initializeCrawl, normalizeUrl, processCrawlBatch, validateSitemapPageLimit, type CrawlMode, type CrawlSessionState, type CrawlRunnerOptions, SitemapPageLimitError } from '@seo-inspector/crawler';
import { enqueueCrawlSession, createAuditScopedPageFetcher, collectSiteDiagnostics } from '@seo-inspector/audit-orchestrator';
import { parseCreateAuditRequest } from './audit-request.js';
import { resolveSafeCrawlBatchSize } from './crawl-batch-config.js';

function positiveInteger(value: string | undefined, fallback: number, maximum: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) return fallback;
  return parsed;
}


interface UninitializedAuditRow {
  id: string;
  start_url: string;
  mode: string;
  configuration: Record<string, unknown> | string;
  created_at: Date | string;
}

function requestedMode(mode: string): 'combined' | 'sitemap' | 'crawl' | null {
  if (mode === 'sitemap_only') return 'sitemap';
  if (mode === 'crawl_only') return 'crawl';
  if (mode === 'combined') return 'combined';
  return null;
}

export async function initializeRecoveredCrawl(options: CrawlRunnerOptions): Promise<CrawlSessionState> {
  const state = await initializeCrawl(options);
  if (state.sitemap) validateSitemapPageLimit(state.sitemap, undefined, options.startUrl);
  return state;
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : 'Unknown audit initialization error').slice(0, 1_000);
}

/**
 * Recovers audits committed before their first durable crawl job was enqueued.
 * At most one is recovered per invocation because initialization performs
 * bounded but potentially slow robots/sitemap network discovery.
 */
export async function recoverUninitializedAudits(client: ReturnType<typeof createPostgresClient>, limit = 1): Promise<number> {
  const rows = await client.unsafe<UninitializedAuditRow[]>(`SELECT a.id,a.start_url,a.mode::text AS mode,a.configuration,a.created_at
    FROM audits a WHERE a.status='queued'
      AND (a.initialization_attempted_at IS NULL OR a.initialization_attempted_at < now() - interval '15 minutes')
      AND NOT EXISTS (SELECT 1 FROM crawl_jobs j WHERE j.audit_id=a.id)
      AND NOT EXISTS (SELECT 1 FROM audit_crawl_sessions s WHERE s.audit_id=a.id)
      AND NOT (a.configuration ? 'auditType' OR (jsonb_typeof(a.configuration) = 'string' AND (a.configuration #>> '{}') ~ '"auditType"[[:space:]]*:'))
    ORDER BY a.initialization_attempted_at NULLS FIRST,a.created_at,a.id LIMIT $1`, [limit]);
  let recovered = 0;
  const repository = new PostgresAuditJobRepository<CrawlSessionState, CrawlPersistenceOutput>(client);
  for (const row of rows) {
    const claimed = await client.unsafe<Array<{ id: string }>>(
      `UPDATE audits SET initialization_attempted_at=now()
       WHERE id=$1::uuid AND status='queued'
         AND (initialization_attempted_at IS NULL OR initialization_attempted_at < now() - interval '15 minutes')
         AND NOT EXISTS (SELECT 1 FROM crawl_jobs WHERE audit_id=$1::uuid)
         AND NOT EXISTS (SELECT 1 FROM audit_crawl_sessions WHERE audit_id=$1::uuid)
         AND NOT (configuration ? 'auditType' OR (jsonb_typeof(configuration) = 'string' AND (configuration #>> '{}') ~ '"auditType"[[:space:]]*:'))
       RETURNING id`,
      [row.id],
    );
    // The conditional UPDATE is the atomic claim: another worker may have
    // selected this row too, but only one can pass the 15-minute eligibility
    // check after PostgreSQL serializes the concurrent row updates.
    if (!claimed[0]) continue;
    let crawlOptions: {
      startUrl: string;
      mode: CrawlMode;
      includeSubdomains: boolean;
      maxPages?: number;
      concurrency?: number;
      timeoutMs?: number;
      maxHtmlBytes?: number;
      maxDepth?: number;
      maxRedirects?: number;
      templateDeepAudit?: boolean;
      followRelationshipTargets?: boolean;
    };
    try {
      let configuration: unknown = row.configuration;
      if (typeof configuration === 'string') configuration = JSON.parse(configuration);
      if (typeof configuration !== 'object' || configuration === null || Array.isArray(configuration)) throw new Error('Stored audit configuration is invalid');
      const mode = requestedMode(row.mode);
      if (!mode) throw new Error('Stored audit mode is unsupported');
      const parsed = parseCreateAuditRequest({ siteUrl: row.start_url, mode, ...(configuration as Record<string, unknown>) });
      if (!parsed.ok) throw new Error('Stored audit configuration cannot be recovered: ' + parsed.error);
      crawlOptions = {
        startUrl: normalizeUrl(parsed.value.siteUrl),
        mode: parsed.value.mode as CrawlMode,
        includeSubdomains: parsed.value.includeSubdomains,
        ...(parsed.value.maxPages !== undefined ? { maxPages: parsed.value.maxPages } : {}),
        ...(parsed.value.concurrency !== undefined ? { concurrency: parsed.value.concurrency } : {}),
        ...(parsed.value.timeoutMs !== undefined ? { timeoutMs: parsed.value.timeoutMs } : {}),
        ...(parsed.value.maxHtmlBytes !== undefined ? { maxHtmlBytes: parsed.value.maxHtmlBytes } : {}),
        ...(parsed.value.maxDepth !== undefined ? { maxDepth: parsed.value.maxDepth } : {}),
        ...(parsed.value.maxRedirects !== undefined ? { maxRedirects: parsed.value.maxRedirects } : {}),
        ...(parsed.value.auditType === 'template_deep' ? { templateDeepAudit: true, followRelationshipTargets: true } : {}),
      };
    } catch (error) {
      await client.unsafe(
        `UPDATE audits SET status='failed',completed_at=now(),error_message=$1
         WHERE id=$2::uuid AND status='queued'
           AND NOT EXISTS (SELECT 1 FROM crawl_jobs WHERE audit_id=$2::uuid)
           AND NOT EXISTS (SELECT 1 FROM audit_crawl_sessions WHERE audit_id=$2::uuid)
           AND NOT (configuration ? 'auditType' OR (jsonb_typeof(configuration) = 'string' AND (configuration #>> '{}') ~ '"auditType"[[:space:]]*:'))`,
        [errorMessage(error), row.id],
      );
      continue;
    }

    try {
      await enqueueCrawlSession(repository, { auditId: row.id, crawlOptions, initialize: initializeRecoveredCrawl });
      recovered += 1;
    } catch (error) {
      if (error instanceof SitemapPageLimitError) {
        // This is a deterministic product-limit violation, not a transient
        // discovery failure. Retrying the same sitemap cannot make this audit valid.
        await client.unsafe(
          `UPDATE audits SET status='failed',completed_at=now(),error_message=$1
           WHERE id=$2::uuid AND status='queued'
             AND NOT EXISTS (SELECT 1 FROM crawl_jobs WHERE audit_id=$2::uuid)
             AND NOT EXISTS (SELECT 1 FROM audit_crawl_sessions WHERE audit_id=$2::uuid)
             AND NOT (configuration ? 'auditType' OR (jsonb_typeof(configuration) = 'string' AND (configuration #>> '{}') ~ '"auditType"[[:space:]]*:'))`,
          [errorMessage(error), row.id],
        );
        continue;
      }
      // Network and other potentially transient initialization failures remain
      // queued so a later worker invocation can retry them.
      console.warn('Unable to recover queued audit; it will be retried', {
        auditId: row.id,
        error: errorMessage(error),
      });
    }
  }
  return recovered;
}
/**
 * Executes one durable crawl batch and finalizes ready audits using an existing
 * PostgreSQL connection. The caller owns and must close that connection.
 */
export async function executeAuditWorkerOnce(
  client: ReturnType<typeof createPostgresClient>,
): Promise<{ status: string }> {
  await recoverUninitializedAudits(client);
  const repository = new PostgresAuditJobRepository<CrawlSessionState, CrawlPersistenceOutput>(client);
  const pageObservationRepository = new PostgresPageObservationRepository(client);
  const runner = new AuditJobRunner<CrawlSessionState, CrawlPersistenceOutput>({
    repository,
    processBatch: createCrawlBatchHandler({
      batchSize: positiveInteger(process.env.CRAWL_BATCH_SIZE, 25, 250),
      fetchDocumentForAudit: (auditId) => createAuditScopedPageFetcher({
        auditId,
        repository: pageObservationRepository,
      }),
      processBatch: (state, configuredBatchSize, fetchDocument, signal) => processCrawlBatch(
        state,
        resolveSafeCrawlBatchSize(
          configuredBatchSize,
          state.options.concurrency,
          state.options.timeoutMs,
        ),
        fetchDocument,
        signal,
      ),
    }),
    workerId: `vercel-${randomUUID()}`,
    leaseMs: 120_000,
    heartbeatIntervalMs: 30_000,
  });
  const finalizer = new PostgresAuditFinalizer(client, collectSiteDiagnostics);
  const outcome = await runPostgresAuditWorkerOnce({
    runner,
    finalizer,
    finalizationLimit: positiveInteger(process.env.AUDIT_FINALIZATION_LIMIT, 2, 2),
  });
  return { status: outcome.status };
}
