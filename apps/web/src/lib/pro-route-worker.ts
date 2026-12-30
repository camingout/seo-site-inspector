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
    | 'deferred_no_budget'
    | 'cancelled'
    | 'lease_lost';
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
  if (!claim) {
    console.info('[pro-route-worker] no queued Pro analysis', { invocationId });
    return { status: 'idle', elapsedMs: Math.round(performance.now() - startedAt) };
  }
  await repository.appendEvent({
    analysisId: claim.analysis.id, invocationId, event: 'worker_claimed',
    message: 'Worker забрав аналіз у роботу',
    details: { attempt: claim.analysis.attempts, maxAttempts: claim.analysis.maxAttempts },
  });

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
    const sliceElapsedMs = Math.round(performance.now() - startedAt);
    const report = toProRouteAnalysisReport(result);
    const graph = result.graph;
    await repository.appendEvent({
      analysisId: claim.analysis.id, invocationId, event: 'analysis_slice_finished',
      level: result.preflight.ok ? 'info' : 'warning',
      message: !result.preflight.ok
        ? 'Preflight завершився без запуску графа'
        : graph?.checkpoint?.resumable
          ? 'Ітерацію завершено: збереження продовження'
          : 'Обчислення графа завершено',
      durationMs: sliceElapsedMs,
      details: {
        preflightPassed: result.preflight.ok,
        preflightStopReason: result.preflight.ok ? null : result.preflight.stopReason,
        fetchedPages: graph?.stats.fetchedPages ?? 0,
        failedPages: graph?.stats.failedPages ?? 0,
        skippedDuplicates: graph?.stats.skippedDuplicates ?? 0,
        nodes: graph?.nodes.length ?? 0,
        edges: graph?.edges.length ?? 0,
        findings: graph?.findings.length ?? 0,
        remainingQueue: graph?.checkpoint?.queue.length ?? 0,
        resumable: graph?.checkpoint?.resumable ?? false,
        stopReasons: graph?.stopReasons ?? [],
      },
    });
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
    const resumable = saved.status === 'queued';
    await repository.appendEvent({
      analysisId: claim.analysis.id, invocationId,
      event: resumable ? 'checkpoint_saved' : 'analysis_completed',
      message: resumable
        ? 'Checkpoint збережено; аналіз продовжиться наступним Worker'
        : saved.status === 'partial'
          ? 'Pro-аналіз завершено з частковим результатом'
          : 'Pro-аналіз завершено',
      details: { status: saved.status, attempts: saved.attempts, nodes: (report.summary as Record<string, unknown> | undefined)?.nodes ?? 0 },
    });
    return {
      status: resumable ? 'checkpoint_saved' : 'completed',
      analysisId: saved.id,
      analysisStatus: saved.status,
      attempts: saved.attempts,
      elapsedMs: Math.round(performance.now() - startedAt),
    };
  } catch (error) {
    const errorMessage = (
      error instanceof Error ? error.message : 'Unknown Pro route worker error'
    ).slice(0, 1000);
    // The conditional transition is race-safe: cancellation may revoke the lease
    // while the analysis promise is still unwinding.
    const failed = await repository.fail(claim.analysis.id, claim.leaseToken, errorMessage);
    if (!failed) {
      const current = await repository.get(claim.analysis.id);
      const cancelled = current?.status === 'cancelled';
      await repository.appendEvent({
        analysisId: claim.analysis.id, invocationId,
        event: cancelled ? 'analysis_cancelled' : 'worker_lease_lost',
        level: cancelled ? 'info' : 'warning',
        message: cancelled
          ? 'Аудит скасовано користувачем'
          : 'Worker припинив роботу після втрати lease',
        details: { errorName: error instanceof Error ? error.name : 'UnknownError' },
        durationMs: Math.round(performance.now() - startedAt),
      });
      return {
        status: cancelled ? 'cancelled' : 'lease_lost',
        analysisId: claim.analysis.id,
        ...(current ? { analysisStatus: current.status } : {}),
        attempts: claim.analysis.attempts,
        elapsedMs: Math.round(performance.now() - startedAt),
      };
    }

    await repository.appendEvent({
      analysisId: claim.analysis.id, invocationId, event: 'worker_error', level: 'error',
      message: 'Помилка під час ітерації Pro',
      details: { errorName: error instanceof Error ? error.name : 'UnknownError', message: errorMessage },
      durationMs: Math.round(performance.now() - startedAt),
    });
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
