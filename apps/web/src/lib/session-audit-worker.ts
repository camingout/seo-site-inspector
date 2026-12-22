import { PostgresPageObservationRepository, type createPostgresClient } from '@seo-inspector/database';
import {
  AuditJobRunner,
  createCrawlBatchHandler,
  createPostgresCrawlSessionJobRepositories,
  createPostgresCrawlSessionRepository,
  createAuditScopedPageFetcher,
  PostgresAuditFinalizer,
  PostgresCrawlSessionFinalizer,
  collectSiteDiagnostics,
} from '@seo-inspector/audit-orchestrator';
import type { CrawlPersistenceOutput } from '@seo-inspector/audit-orchestrator';
import type { CrawlBatchResult, CrawlSessionState, HttpFetcherOptions, HttpFetchResult } from '@seo-inspector/crawler';
import { processCrawlBatch } from '@seo-inspector/crawler';
import { randomUUID } from 'node:crypto';
import { resolveSafeCrawlBatchSize } from './crawl-batch-config.js';

export interface CrawlSessionWorkerOptions {
  /** Deterministic batch adapter for integration tests; production uses the crawler. */
  processBatch?: (
    state: CrawlSessionState,
    batchSize: number,
    fetchDocument?: (url: string, options: HttpFetcherOptions) => Promise<HttpFetchResult>,
  ) => Promise<CrawlBatchResult>;
}

function positiveInteger(value: string | undefined, fallback: number, maximum: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= maximum ? parsed : fallback;
}

/**
 * Executes at most one batch from each independent session queue, then persists
 * any newly completed provisional/final reports. Legacy crawl_jobs processing
 * remains separate during the staged API migration.
 */
export async function executeCrawlSessionWorkersOnce(
  client: ReturnType<typeof createPostgresClient>,
  options: CrawlSessionWorkerOptions = {},
): Promise<{ express: string; full: string; provisionalReports: number; finalReports: number }> {
  const sessions = createPostgresCrawlSessionRepository(client);
  const repositories = createPostgresCrawlSessionJobRepositories(sessions);
  const observations = new PostgresPageObservationRepository(client);
  const batchSize = positiveInteger(process.env.CRAWL_BATCH_SIZE, 25, 250);
  const createRunner = (repository: typeof repositories.express, kind: 'express' | 'full') =>
    new AuditJobRunner<CrawlSessionState, CrawlPersistenceOutput>({
      repository,
      processBatch: createCrawlBatchHandler({
        batchSize,
        fetchDocumentForAudit: (auditId) => createAuditScopedPageFetcher({
          auditId,
          repository: observations,
        }),
        processBatch: (state, configuredBatchSize, fetchDocument) =>
          (options.processBatch ?? processCrawlBatch)(
            state,
            resolveSafeCrawlBatchSize(
              configuredBatchSize,
              state.options.concurrency,
              state.options.timeoutMs,
            ),
            fetchDocument,
          ),
      }),
      workerId: `vercel-${kind}-${randomUUID()}`,
      leaseMs: 120_000,
      heartbeatIntervalMs: 30_000,
    });

  const expressRunner = createRunner(repositories.express, 'express');
  const fullRunner = createRunner(repositories.full, 'full');
  // The two queues are independent: an unexpected runner/repository error in
  // one must not prevent the other session kind from making progress.
  const runQueue = async (
    runner: { runNextBatch: () => Promise<{ status: string }> },
    kind: 'express' | 'full',
  ): Promise<{ status: string }> => {
    try {
      return await runner.runNextBatch();
    } catch (error) {
      console.error(`Unable to process ${kind} crawl session queue.`, error);
      return { status: 'deferred' };
    }
  };
  const expressOutcome = await runQueue(expressRunner, 'express');
  // Do not start any Full session while an Express session is still queued or
  // running. This guarantees that large-site audits can publish their bounded
  // provisional result before the corresponding Full work begins.
  const pendingExpress = await client.unsafe<Array<{ pending: boolean }>>(
    `SELECT EXISTS (
       SELECT 1 FROM audit_crawl_sessions
       WHERE kind='express' AND status IN ('queued','running')
     ) AS pending`,
  );
  const fullOutcome = pendingExpress[0]?.pending
    ? { status: 'waiting_for_express' }
    : await runQueue(fullRunner, 'full');

  const provisionalFinalizer = new PostgresCrawlSessionFinalizer(client, collectSiteDiagnostics);
  const fullFinalizer = new PostgresAuditFinalizer(client, collectSiteDiagnostics);
  const ready = await client.unsafe<Array<{ id: string; audit_id: string; kind: 'express' | 'full' }>>(
    `SELECT s.id,s.audit_id,s.kind
     FROM audit_crawl_sessions s
     WHERE s.status='completed'
       AND ((s.kind='express' AND NOT EXISTS (
         SELECT 1 FROM audit_provisional_reports r WHERE r.audit_id=s.audit_id AND r.session_id=s.id
       )) OR (s.kind='full' AND NOT EXISTS (
         SELECT 1 FROM audit_reports r WHERE r.audit_id=s.audit_id
       )))
     ORDER BY s.completed_at NULLS LAST,s.created_at,s.id
     LIMIT $1`,
    [positiveInteger(process.env.AUDIT_FINALIZATION_LIMIT, 10, 100)],
  );

  let provisionalReports = 0;
  let finalReports = 0;
  for (const session of ready) {
    try {
      if (session.kind === 'express') {
        await provisionalFinalizer.finalizeExpress(session.audit_id);
        provisionalReports += 1;
      } else {
        await fullFinalizer.finalizeFullSession(session.audit_id, session.id);
        finalReports += 1;
      }
    } catch (error) {
      // A single malformed/contended audit must not prevent other ready sessions
      // from being finalized on this worker invocation.
      console.error(`Unable to finalize ${session.kind} crawl session ${session.id}.`, error);
    }
  }

  return {
    express: expressOutcome.status,
    full: fullOutcome.status,
    provisionalReports,
    finalReports,
  };
}
