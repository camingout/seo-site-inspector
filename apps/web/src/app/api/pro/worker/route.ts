import { randomUUID } from 'node:crypto';
import { createPostgresClient } from '@seo-inspector/database';
import { isAuthorizedCronRequest } from '@/lib/cron-auth';
import { executeProRouteWorkerOnce } from '@/lib/pro-route-worker';

export const runtime = 'nodejs';
export const maxDuration = 300;

/** Authenticated manual/diagnostic entry point; production scheduling uses /api/worker. */
export async function GET(request: Request): Promise<Response> {
  if (!isAuthorizedCronRequest(request, process.env.CRON_SECRET)) {
    return Response.json(
      { error: process.env.CRON_SECRET ? 'Unauthorized' : 'Worker is not configured' },
      { status: process.env.CRON_SECRET ? 401 : 503 },
    );
  }

  const invocationId = randomUUID();
  const client = createPostgresClient();
  try {
    const result = await executeProRouteWorkerOnce(client, invocationId);
    return Response.json({ ...result, invocationId });
  } catch (error) {
    console.error('[pro-route-worker] invocation failed', {
      invocationId,
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    return Response.json(
      { error: 'Pro route worker execution failed', invocationId },
      { status: 500 },
    );
  } finally {
    await client.end({ timeout: 5 });
  }
}

/** Manual operational invocation is also authenticated by CRON_SECRET. */
export async function POST(request: Request): Promise<Response> {
  return GET(request);
}
