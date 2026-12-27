import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createPostgresClient } from '@seo-inspector/database';

import { isAuthorizedCronRequest } from '@/lib/cron-auth';
import { executeAuditWorkerOnce } from '@/lib/audit-worker';
import { executeCrawlSessionWorkersOnce } from '@/lib/session-audit-worker';
import { pruneAuditHistory } from '@/lib/audit-retention';
import { executeProRouteWorkerOnce } from '@/lib/pro-route-worker';

export const runtime = 'nodejs';
export const maxDuration = 300;

// prettier-ignore
type WorkerStage =
  | 'database_setup'
  | 'legacy'
  | 'sessions'
  | 'pro_route'
  | 'retention'
  | 'database_close';

// prettier-ignore
function elapsedMs(startedAt: number): number {
  return Math.round((performance.now() - startedAt) * 100) / 100;
}

// prettier-ignore
async function handleWorkerRequest(request: Request): Promise<Response> {
  if (!isAuthorizedCronRequest(request, process.env.CRON_SECRET)) {
    return Response.json(
      { error: process.env.CRON_SECRET ? 'Unauthorized' : 'Worker is not configured' },
      { status: process.env.CRON_SECRET ? 401 : 503 },
    );
  }

  const invocationId = randomUUID();
  const invocationStartedAt = performance.now();
  const timingsMs: Partial<Record<WorkerStage, number>> = {};
  let stage: WorkerStage = 'database_setup';
  let failedStage: WorkerStage | null = null;
  let client: ReturnType<typeof createPostgresClient> | undefined;
  let legacyStatus = 'not_started';
  let sessionMetrics: Awaited<ReturnType<typeof executeCrawlSessionWorkersOnce>> | undefined;
  let proRoute: Awaited<ReturnType<typeof executeProRouteWorkerOnce>> | null = null;
  let proRouteError: string | null = null;
  let sessionError: string | null = null;
  let retention: Awaited<ReturnType<typeof pruneAuditHistory>> | null = null;
  let response: Response;

  try {
    const setupStartedAt = performance.now();
    client = createPostgresClient();
    timingsMs.database_setup = elapsedMs(setupStartedAt);

    // Keep legacy jobs serviceable while the API transitions to independent
    // Express/Full session queues. Both workers share the same DB connection.
    stage = 'legacy';
    const legacyStartedAt = performance.now();
    try {
      const legacyOutcome = await executeAuditWorkerOnce(client);
      legacyStatus = legacyOutcome.status;
    } catch (error) {
      legacyStatus = 'error';
      console.error('[audit-worker] legacy queue stage failed', {
        invocationId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
    timingsMs.legacy = elapsedMs(legacyStartedAt);

    stage = 'sessions';
    const sessionsStartedAt = performance.now();
    try {
      sessionMetrics = await executeCrawlSessionWorkersOnce(client);
    } catch (error) {
      sessionError =
        error instanceof Error ? error.message.slice(0, 300) : 'Unknown session worker error';
      console.error('[audit-worker] session queue stage failed', {
        invocationId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
    timingsMs.sessions = elapsedMs(sessionsStartedAt);

    // Pro shares this invocation, database connection, and compute budget with
    // Express/Full. Claim at most one Pro analysis per scheduled run.
    stage = 'pro_route';
    const proRouteStartedAt = performance.now();
    try {
      // Keep a safety margin below Vercel's 300-second function ceiling.
      // If Express/Full already consumed the budget, leave Pro queued for the
      // next shared Schedule instead of risking a hard function timeout.
      const remainingBudgetMs = 285_000 - elapsedMs(invocationStartedAt);
      const proBudgetMs = Math.min(240_000, remainingBudgetMs - 15_000);
      proRoute =
        proBudgetMs >= 60_000
          ? await executeProRouteWorkerOnce(client, invocationId, proBudgetMs)
          : { status: 'deferred_no_budget', elapsedMs: 0 };
    } catch (error) {
      proRouteError =
        error instanceof Error ? error.message.slice(0, 300) : 'Unknown Pro worker error';
      console.error('[audit-worker] Pro queue stage failed', {
        invocationId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
    timingsMs.pro_route = elapsedMs(proRouteStartedAt);

    stage = 'retention';
    const retentionStartedAt = performance.now();
    try {
      retention = await pruneAuditHistory(client);
    } catch {
      // Cleanup is retried on the next scheduled worker run; completed audits stay valid.
    }
    timingsMs.retention = elapsedMs(retentionStartedAt);

    response = Response.json({
      legacy: legacyStatus,
      sessions: sessionMetrics
        ? {
            express: sessionMetrics.express,
            full: sessionMetrics.full,
            provisionalReports: sessionMetrics.provisionalReports,
            finalReports: sessionMetrics.finalReports,
            timingsMs: sessionMetrics.timingsMs,
          }
        : { status: 'error', error: sessionError },
      proRoute: proRoute ? { ...proRoute } : { status: 'error', error: proRouteError },
      retention,
      timingsMs: {
        ...timingsMs,
        sessionStages: sessionMetrics?.timingsMs ?? null,
        elapsedBeforeClose: elapsedMs(invocationStartedAt),
      },
    });
  } catch (error) {
    failedStage = stage;
    response = Response.json({ error: 'Worker execution failed' }, { status: 500 });
    console.error('[audit-worker] invocation failed', {
      invocationId,
      stage,
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
  } finally {
    if (client) {
      stage = 'database_close';
      const closeStartedAt = performance.now();
      try {
        await client.end({ timeout: 5 });
      } catch (error) {
        console.error('[audit-worker] database close failed', {
          invocationId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
      }
      timingsMs.database_close = elapsedMs(closeStartedAt);
    }

    // One structured record per authorized invocation makes the full Vercel
    // Function duration observable, independently of individual crawl batches.
    console.info('[audit-worker] invocation timing', {
      invocationId,
      outcome: response!.status,
      failedStage,
      timingsMs,
      totalMs: elapsedMs(invocationStartedAt),
      legacyStatus,
      sessionStatuses: sessionMetrics
        ? { express: sessionMetrics.express, full: sessionMetrics.full }
        : null,
      sessionStagesMs: sessionMetrics?.timingsMs ?? null,
      proRouteStatus: proRoute?.status ?? (proRouteError ? 'error' : null),
    });
  }

  return response!;
}

/** Vercel Cron invokes this endpoint with Authorization: Bearer CRON_SECRET. */
// prettier-ignore
export async function GET(request: Request): Promise<Response> {
  return handleWorkerRequest(request);
}

/** Also allow authenticated manual invocations from operational tooling. */
// prettier-ignore
export async function POST(request: Request): Promise<Response> {
  return handleWorkerRequest(request);
}
