import { performance } from 'node:perf_hooks';
import { createPostgresClient, PostgresProRouteAnalysisRepository } from '@seo-inspector/database';
import {
  toProRouteAnalysisReport,
  type ProRouteGraphCheckpoint,
} from '@seo-inspector/pro-analysis';
import { runSiteProRouteAnalysis } from '@/lib/pro-preflight';

export interface ProRouteWorkerResult {
  status:
    | 'idle'
    | 'completed'
    | 'checkpoint_saved'
    | 'deferred_fairness_slot'
    | 'retry_scheduled_or_failed'
    | 'deferred_no_budget';
  analysisId?: string;
  analysisStatus?: string;
  attempts?: number;
  elapsedMs: number;
}

/** Claims at most one durable Pro job using the caller's shared database client. */
// prettier-ignore
export async function executeProRouteWorkerOnce(
  client: ReturnType<typeof createPostgresClient>,
  invocationId: string,
  maxDurationMs = 240_000,
): Promise<ProRouteWorkerResult> {
  const startedAt = performance.now();
  const repository = new PostgresProRouteAnalysisRepository(client);
  const claim = await repository.claimNext({
    workerId: 'shared-worker-' + invocationId,
    leaseMs: 285_000,
  });
  if (!claim) return { status: 'idle', elapsedMs: Math.round(performance.now() - startedAt) };

  const controller = new AbortController();
  const leaseMonitor = setInterval(() => {
    void repository.isLeaseActive(claim.analysis.id, claim.leaseToken)
      .then((active) => {
        if (!active) controller.abort(new Error('Pro route analysis lease was revoked'));
      })
      .catch(() => controller.abort(new Error('Unable to verify Pro route analysis lease')));
  }, 5_000);

  try {
    const result = await runSiteProRouteAnalysis(claim.analysis.submittedUrl, {
      signal: controller.signal,
      maxDurationMs,
      checkpoint: claim.analysis.checkpoint as unknown as ProRouteGraphCheckpoint | null,
    });
    const report = toProRouteAnalysisReport(result);
    const checkpoint = result.graph?.checkpoint;
    const saved = checkpoint?.resumable
      ? await repository.saveCheckpoint(
          claim.analysis.id,
          claim.leaseToken,
          checkpoint as unknown as Record<string, unknown>,
          report as unknown as Record<string, unknown>,
        )
      : await repository.complete(
          claim.analysis.id,
          claim.leaseToken,
          report as unknown as Record<string, unknown>,
        );
    return {
      status: checkpoint?.resumable ? 'checkpoint_saved' : 'completed',
      analysisId: saved.id,
      analysisStatus: saved.status,
      attempts: saved.attempts,
      elapsedMs: Math.round(performance.now() - startedAt),
    };
  } catch (error) {
    const errorMessage = (
      error instanceof Error ? error.message : 'Unknown Pro route worker error'
    ).slice(0, 1000);
    await repository.fail(claim.analysis.id, claim.leaseToken, errorMessage);
    console.error('[pro-route-worker] analysis failed', {
      invocationId,
      analysisId: claim.analysis.id,
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    return {
      status: 'retry_scheduled_or_failed',
      analysisId: claim.analysis.id,
      attempts: claim.analysis.attempts,
      elapsedMs: Math.round(performance.now() - startedAt),
    };
  } finally {
    clearInterval(leaseMonitor);
  }
}
