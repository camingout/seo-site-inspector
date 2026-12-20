import { createPostgresClient } from '@seo-inspector/database';

import { isAuthorizedCronRequest } from '@/lib/cron-auth';
import { executeAuditWorkerOnce } from '@/lib/audit-worker';

export const runtime = 'nodejs';
export const maxDuration = 300;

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
    const outcome = await executeAuditWorkerOnce(client);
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
