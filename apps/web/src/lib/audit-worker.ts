import { randomUUID } from 'node:crypto';
import type { createPostgresClient } from '@seo-inspector/database';
import { AuditJobRunner, createCrawlBatchHandler, PostgresAuditFinalizer, PostgresAuditJobRepository, runPostgresAuditWorkerOnce } from '@seo-inspector/audit-orchestrator';
import type { CrawlPersistenceOutput } from '@seo-inspector/audit-orchestrator';
import type { CrawlSessionState } from '@seo-inspector/crawler';

function positiveInteger(value: string | undefined, fallback: number, maximum: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) return fallback;
  return parsed;
}

/**
 * Executes one durable crawl batch and finalizes ready audits using an existing
 * PostgreSQL connection. The caller owns and must close that connection.
 */
export async function executeAuditWorkerOnce(
  client: ReturnType<typeof createPostgresClient>,
): Promise<{ status: string }> {
  const repository = new PostgresAuditJobRepository<CrawlSessionState, CrawlPersistenceOutput>(client);
  const runner = new AuditJobRunner<CrawlSessionState, CrawlPersistenceOutput>({
    repository,
    processBatch: createCrawlBatchHandler({
      batchSize: positiveInteger(process.env.CRAWL_BATCH_SIZE, 25, 250),
    }),
    workerId: `vercel-${randomUUID()}`,
    leaseMs: 120_000,
    heartbeatIntervalMs: 30_000,
  });
  const finalizer = new PostgresAuditFinalizer(client);
  const outcome = await runPostgresAuditWorkerOnce({
    runner,
    finalizer,
    finalizationLimit: positiveInteger(process.env.AUDIT_FINALIZATION_LIMIT, 10, 100),
  });
  return { status: outcome.status };
}
