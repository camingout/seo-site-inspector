import { randomUUID } from 'node:crypto';
import { createPostgresClient } from '@seo-inspector/database';
import { AuditJobRunner, createCrawlBatchHandler, PostgresAuditFinalizer, PostgresAuditJobRepository, runPostgresAuditWorkerOnce } from '@seo-inspector/audit-orchestrator';
import type { CrawlPersistenceOutput } from '@seo-inspector/audit-orchestrator';
import type { CrawlSessionState } from '@seo-inspector/crawler';

import { isAuthorizedCronRequest } from '@/lib/cron-auth';

export const runtime = 'nodejs';
export const maxDuration = 300;

function positiveInteger(value: string | undefined, fallback: number, maximum: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) return fallback;
  return parsed;
}

async function handleWorkerRequest(request: Request): Promise<Response> {
  if (!isAuthorizedCronRequest(request, process.env.CRON_SECRET)) {
    return Response.json(
      { error: process.env.CRON_SECRET ? 'Unauthorized' : 'Worker is not configured' },
      { status: process.env.CRON_SECRET ? 401 : 503 },
    );
  }

  let client: ReturnType<typeof createPostgresClient> | undefined;
  try {
    client = createPostgresClient();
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

    return Response.json({ outcome: outcome.status });
  } catch {
    return Response.json({ error: 'Worker execution failed' }, { status: 500 });
  } finally {
    if (client) await client.end({ timeout: 5 });
  }
}

/** Vercel Cron invokes this endpoint with Authorization: Bearer CRON_SECRET. */
export async function GET(request: Request): Promise<Response> {
  return handleWorkerRequest(request);
}

/** Also allow authenticated manual invocations from operational tooling. */
export async function POST(request: Request): Promise<Response> {
  return handleWorkerRequest(request);
}
