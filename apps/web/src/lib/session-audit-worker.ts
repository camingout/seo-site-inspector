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
import { performance } from 'node:perf_hooks';
import { resolveSafeCrawlBatchSize } from './crawl-batch-config.js';

export interface CrawlSessionWorkerOptions {
  /** Deterministic batch adapter for integration tests; production uses the crawler. */
  processBatch?: (
    state: CrawlSessionState,
    batchSize: number,
    fetchDocument?: (url: string, options: HttpFetcherOptions) => Promise<HttpFetchResult>,
    signal?: AbortSignal,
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
): Promise<{
  express: string;
  full: string;
  provisionalReports: number;
  finalReports: number;
  timingsMs: {
    expressQueue: number;
    expressFinalization: number;
    fullQueue: number;
    fullFinalization: number;
    total: number;
  };
}> {
  const workerStartedAt = performance.now();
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
        processBatch: (state, configuredBatchSize, fetchDocument, signal) =>
          (options.processBatch ?? processCrawlBatch)(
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
  ): Promise<{ status: string; durationMs: number }> => {
    const startedAt = performance.now();
    try {
      const outcome = await runner.runNextBatch();
      return { ...outcome, durationMs: Math.round((performance.now() - startedAt) * 100) / 100 };
    } catch (error) {
      console.error(`Unable to process ${kind} crawl session queue.`, error);
      return { status: 'deferred', durationMs: Math.round((performance.now() - startedAt) * 100) / 100 };
    }
  };
  const expressOutcome = await runQueue(expressRunner, 'express');

  const expressFinalizationStartedAt = performance.now();
  const provisionalFinalizer = new PostgresCrawlSessionFinalizer(client, collectSiteDiagnostics);
  const fullFinalizer = new PostgresAuditFinalizer(client, collectSiteDiagnostics);
  const finalizationLimit = positiveInteger(process.env.AUDIT_FINALIZATION_LIMIT, 2, 2);
  let provisionalReports = 0;
  try {
    const readyExpress = await client.unsafe<Array<{ id: string; audit_id: string }>>(
      `SELECT s.id,s.audit_id
       FROM audit_crawl_sessions s
       WHERE s.kind='express' AND s.status='completed'
         AND NOT EXISTS (
           SELECT 1 FROM audit_provisional_reports r
           WHERE r.audit_id=s.audit_id AND r.session_id=s.id
         )
       ORDER BY s.completed_at NULLS LAST,s.created_at,s.id
       LIMIT $1`,
      [finalizationLimit],
    );
    for (const session of readyExpress) {
      try {
        await provisionalFinalizer.finalizeExpress(session.audit_id);
        provisionalReports += 1;
      } catch (error) {
        console.error(`Unable to finalize Express crawl session ${session.id}.`, error);
      }
    }
  } catch (error) {
    // The database claim gate keeps matching Full sessions queued until their
    // provisional report exists, while unrelated audits can still progress.
    console.error('Unable to query completed Express sessions for finalization.', error);
  }

  const expressFinalizationMs = Math.round((performance.now() - expressFinalizationStartedAt) * 100) / 100;

  // Finalize Express before claiming Full work so the provisional report is
  // durable and visible before the corresponding Full audit starts.
  const fullOutcome = await runQueue(fullRunner, 'full');
  const fullFinalizationStartedAt = performance.now();
  let finalReports = 0;
  try {
    const readyFull = await client.unsafe<Array<{ id: string; audit_id: string }>>(
      `SELECT s.id,s.audit_id
       FROM audit_crawl_sessions s
       WHERE s.kind='full' AND s.status='completed'
         AND NOT EXISTS (
           SELECT 1 FROM audit_reports r WHERE r.audit_id=s.audit_id
         )
       ORDER BY s.completed_at NULLS LAST,s.created_at,s.id
       LIMIT $1`,
      [finalizationLimit],
    );
    for (const session of readyFull) {
      try {
        await fullFinalizer.finalizeFullSession(session.audit_id, session.id);
        finalReports += 1;
      } catch (error) {
        // A single malformed/contended audit must not prevent other ready sessions
        // from being finalized on this worker invocation.
        console.error(`Unable to finalize Full crawl session ${session.id}.`, error);
      }
    }
  } catch (error) {
    console.error('Unable to query completed Full sessions for finalization.', error);
  }

  const fullFinalizationMs = Math.round((performance.now() - fullFinalizationStartedAt) * 100) / 100;
  return {
    express: expressOutcome.status,
    full: fullOutcome.status,
    provisionalReports,
    finalReports,
    timingsMs: {
      expressQueue: expressOutcome.durationMs,
      expressFinalization: expressFinalizationMs,
      fullQueue: fullOutcome.durationMs,
      fullFinalization: fullFinalizationMs,
      total: Math.round((performance.now() - workerStartedAt) * 100) / 100,
    },
  };
}
