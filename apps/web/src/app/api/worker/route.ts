import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createPostgresClient, PostgresProRouteAnalysisRepository } from '@seo-inspector/database';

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

    // Alternate the full-budget priority every 15-minute schedule slot.
    // A busy Pro graph gets a dedicated slot; Express/Full get the next one.
    // This prevents either queue from being starved by the other queue's runtime.
    const proPrioritySlot = Math.floor(Date.now() / 900_000) % 2 === 0;

    const runAuditStages = async (): Promise<void> => {
      stage = 'legacy';
      const legacyStartedAt = performance.now();
      try {
        const legacyOutcome = await executeAuditWorkerOnce(client!);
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
        sessionMetrics = await executeCrawlSessionWorkersOnce(client!);
      } catch (error) {
        sessionError =
          error instanceof Error ? error.message.slice(0, 300) : 'Unknown session worker error';
        console.error('[audit-worker] session queue stage failed', {
          invocationId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
      }
      timingsMs.sessions = elapsedMs(sessionsStartedAt);
    };

    if (proPrioritySlot) {
      stage = 'pro_route';
      const proRouteStartedAt = performance.now();
      try {
        proRoute = await executeProRouteWorkerOnce(client, invocationId, 240_000);
      } catch (error) {
        proRouteError =
          error instanceof Error ? error.message.slice(0, 300) : 'Unknown Pro worker error';
        console.error('[audit-worker] Pro queue stage failed', {
          invocationId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
      }
      timingsMs.pro_route = elapsedMs(proRouteStartedAt);

      // If Pro is idle or finishes quickly, spend the remaining slot on ordinary audits.
      if (proRoute?.status === 'idle' || elapsedMs(proRouteStartedAt) <= 30_000) {
        await runAuditStages();
      } else {
        legacyStatus = 'deferred_fairness_slot';
        sessionError = 'Express/Full work deferred because Pro used this full-budget priority slot';
      }
    } else {
      await runAuditStages();
      // Checkpointing lets Pro use a shorter safe slice when the audit queues
      // finish early, rather than requiring a fresh 240-second window.
      const remainingBudgetMs = 285_000 - elapsedMs(invocationStartedAt);
      const proBudgetMs = Math.min(180_000, remainingBudgetMs - 15_000);
      if (proBudgetMs >= 30_000) {
        stage = 'pro_route';
        const proRouteStartedAt = performance.now();
        try {
          proRoute = await executeProRouteWorkerOnce(client, invocationId, proBudgetMs);
        } catch (error) {
          proRouteError =
            error instanceof Error ? error.message.slice(0, 300) : 'Unknown Pro worker error';
          console.error('[audit-worker] Pro queue stage failed', {
            invocationId,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          });
        }
        timingsMs.pro_route = elapsedMs(proRouteStartedAt);
      } else {
        proRoute = { status: 'deferred_no_budget', elapsedMs: 0 };
      }
    }

    stage = 'retention';
    const retentionStartedAt = performance.now();
    try {
      retention = await pruneAuditHistory(client);
      await new PostgresProRouteAnalysisRepository(client).pruneEnqueueLimits();
    } catch {
      // Cleanup is retried on the next scheduled worker run; completed audits stay valid.
    }
    timingsMs.retention = elapsedMs(retentionStartedAt);

    response = Response.json({
      scheduling: { priority: proPrioritySlot ? 'pro' : 'express_full' },
      legacy: legacyStatus,
      sessions: sessionMetrics
        ? {
            express: sessionMetrics.express,
            full: sessionMetrics.full,
            provisionalReports: sessionMetrics.provisionalReports,
            finalReports: sessionMetrics.finalReports,
            timingsMs: sessionMetrics.timingsMs,
          }
        : { status: legacyStatus === 'deferred_fairness_slot' ? 'deferred_fairness_slot' : 'error', error: sessionError },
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
