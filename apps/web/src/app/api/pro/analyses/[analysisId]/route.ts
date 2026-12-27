import { createPostgresClient, PostgresProRouteAnalysisRepository } from '@seo-inspector/database';

export const runtime = 'nodejs';

function validId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

/** Returns the durable Pro report, including the full route graph snapshot. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ analysisId: string }> },
): Promise<Response> {
  const { analysisId } = await context.params;
  if (!validId(analysisId)) return Response.json({ error: 'Invalid analysis ID' }, { status: 400 });

  const client = createPostgresClient();
  try {
    const analysis = await new PostgresProRouteAnalysisRepository(client).get(analysisId);
    if (!analysis) return Response.json({ error: 'Pro route analysis not found' }, { status: 404 });
    return Response.json({ analysis });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : 'Unable to load Pro route analysis' }, { status: 500 });
  }
}
