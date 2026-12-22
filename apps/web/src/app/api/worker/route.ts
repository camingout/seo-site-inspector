import { createPostgresClient } from '@seo-inspector/database';

import { isAuthorizedCronRequest } from '@/lib/cron-auth';
import { executeAuditWorkerOnce } from '@/lib/audit-worker';
import { executeCrawlSessionWorkersOnce } from '@/lib/session-audit-worker';
import { pruneAuditHistory } from '@/lib/audit-retention';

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
    // Keep legacy jobs serviceable while the API transitions to independent
    // Express/Full session queues. Both workers share the same DB connection.
    const legacyOutcome = await executeAuditWorkerOnce(client);
    const sessionOutcome = await executeCrawlSessionWorkersOnce(client);
    let retention = null;
    try {
      retention = await pruneAuditHistory(client);
    } catch {
      // Cleanup is retried on the next scheduled worker run; completed audits stay valid.
    }
    return Response.json({
      legacy: legacyOutcome.status,
      sessions: sessionOutcome,
      retention,
    });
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
