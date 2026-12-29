import { createPostgresClient, PostgresProRouteAnalysisRepository } from '@seo-inspector/database';
import { isSameOriginRequest } from '@/lib/audit-request';

export const runtime = 'nodejs';

export async function POST(request: Request, context: { params: Promise<{ analysisId: string }> }): Promise<Response> {
  if (!isSameOriginRequest(request)) return Response.json({ error: 'Requests must originate from this application' }, { status: 403 });
  const { analysisId } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(analysisId)) {
    return Response.json({ error: 'Invalid analysis ID' }, { status: 400 });
  }
  const client = createPostgresClient();
  try {
    const repository = new PostgresProRouteAnalysisRepository(client);
    const cancelled = await repository.cancel(analysisId);
    const analysis = await repository.get(analysisId);
    if (!analysis) return Response.json({ error: 'Pro route analysis not found' }, { status: 404 });
    if (!cancelled && analysis.status !== 'cancelled') {
      return Response.json({ error: 'Analysis is already terminal', analysis }, { status: 409 });
    }
    return Response.json({ analysis });
  } finally {
    await client.end({ timeout: 5 });
  }
}
