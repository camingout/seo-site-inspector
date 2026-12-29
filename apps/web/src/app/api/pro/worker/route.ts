import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createPostgresClient, PostgresProRouteAnalysisRepository } from '@seo-inspector/database';
import { toProRouteAnalysisReport } from '@seo-inspector/pro-analysis';
import { runSiteProRouteAnalysis } from '@/lib/pro-preflight';
import { isAuthorizedCronRequest } from '@/lib/cron-auth';

export const runtime = 'nodejs';
export const maxDuration = 300;

/** Claims and executes one durable Pro job. Expired leases are safely reclaimed on later invocations. */
export async function GET(request: Request): Promise<Response> {
  if (!isAuthorizedCronRequest(request, process.env.CRON_SECRET)) {
    return Response.json({ error: process.env.CRON_SECRET ? 'Unauthorized' : 'Worker is not configured' },
      { status: process.env.CRON_SECRET ? 401 : 503 });
  }
  const invocationId = randomUUID();
  const startedAt = performance.now();
  const client = createPostgresClient();
  try {
    const repository = new PostgresProRouteAnalysisRepository(client);
    const claim = await repository.claimNext({
      workerId: 'pro-route-' + invocationId,
      leaseMs: 285_000,
    });
    if (!claim) return Response.json({ status: 'idle', invocationId });

    const controller = new AbortController();
    const leaseMonitor = setInterval(() => {
      void repository.isLeaseActive(claim.analysis.id, claim.leaseToken)
        .then((active) => { if (!active) controller.abort(new Error('Pro route analysis lease was revoked')); })
        .catch(() => controller.abort(new Error('Unable to verify Pro route analysis lease')));
    }, 5_000);
    try {
      const result = await runSiteProRouteAnalysis(claim.analysis.submittedUrl, { signal: controller.signal });
      const report = toProRouteAnalysisReport(result);
      const saved = await repository.complete(claim.analysis.id, claim.leaseToken,
        report as unknown as Record<string, unknown>);
      return Response.json({
        status: saved.status,
        analysisId: saved.id,
        attempts: saved.attempts,
        elapsedMs: Math.round(performance.now() - startedAt),
      });
    } catch (error) {
      const errorMessage = (error instanceof Error ? error.message : 'Unknown Pro route worker error').slice(0, 1000);
      await repository.fail(claim.analysis.id, claim.leaseToken, errorMessage);
      console.error('[pro-route-worker] analysis failed', {
        invocationId,
        analysisId: claim.analysis.id,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
      return Response.json({
        status: 'retry_scheduled_or_failed',
        analysisId: claim.analysis.id,
        attempts: claim.analysis.attempts,
      }, { status: 500 });
    } finally {
      clearInterval(leaseMonitor);
    }
  } catch (error) {
    console.error('[pro-route-worker] invocation failed', {
      invocationId,
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    return Response.json({ error: 'Pro route worker execution failed', invocationId }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}

/** Manual operational invocation is also authenticated by CRON_SECRET. */
export async function POST(request: Request): Promise<Response> {
  return GET(request);
}
