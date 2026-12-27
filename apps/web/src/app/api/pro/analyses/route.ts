import { createHash, randomUUID } from 'node:crypto';
import { createPostgresClient, PostgresProRouteAnalysisRepository } from '@seo-inspector/database';
import { isSameOriginRequest } from '@/lib/audit-request';

export const runtime = 'nodejs';

const ENGINE_VERSION = '0.1.0';

function message(error: unknown): string {
  return (error instanceof Error ? error.message : 'Unable to create Pro route analysis').slice(
    0,
    1000,
  );
}
function validTarget(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 4096) return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
    );
  } catch {
    return false;
  }
}

/** Enqueues a durable Pro analysis. A separate leased worker performs the crawl. */
export async function POST(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request))
    return Response.json(
      { error: 'Requests must originate from this application' },
      { status: 403 },
    );
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Request body must contain valid JSON' }, { status: 400 });
  }
  const submittedUrl = (body as { submittedUrl?: unknown } | null)?.submittedUrl;
  if (!validTarget(submittedUrl)) {
    return Response.json(
      { error: 'submittedUrl must be a valid HTTP(S) URL without credentials' },
      { status: 400 },
    );
  }

  const clientAddress =
    request.headers.get('x-real-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() ||
    (process.env.NODE_ENV !== 'production' ? 'local-development' : null);
  if (!clientAddress) {
    return Response.json(
      { error: 'Unable to determine the request network for abuse protection' },
      { status: 503 },
    );
  }

  const client = createPostgresClient();
  try {
    const repository = new PostgresProRouteAnalysisRepository(client);
    const ipHash = createHash('sha256').update(clientAddress).digest('hex');
    const quota = await repository.consumeEnqueueQuota({ ipHash, limit: 10, windowMs: 900_000 });
    if (!quota.allowed) {
      return Response.json(
        { error: 'Too many Pro analyses requested. Try again after the rate limit window resets.' },
        { status: 429, headers: { 'Retry-After': String(quota.retryAfterSeconds) } },
      );
    }
    const analysis = await repository.create({
      id: randomUUID(),
      submittedUrl,
      engineVersion: ENGINE_VERSION,
    });
    await repository.appendEvent({
      analysisId: analysis.id,
      invocationId: 'enqueue-' + analysis.id,
      event: 'analysis_created',
      message: 'Pro-аналіз створено та додано до черги',
      details: { domain: analysis.domain, engineVersion: analysis.engineVersion },
    });
    return Response.json({ analysis }, { status: 202 });
  } catch (error) {
    return Response.json({ error: message(error) }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}

/** Lists recent durable Pro runs for a normalized site domain. */
export async function GET(request: Request): Promise<Response> {
  const domain = new URL(request.url).searchParams.get('domain');
  if (
    !domain ||
    domain.length > 253 ||
    domain.includes('/') ||
    domain.includes(':') ||
    domain.includes('@')
  ) {
    return Response.json({ error: 'A valid domain query parameter is required' }, { status: 400 });
  }
  const limitValue = Number(new URL(request.url).searchParams.get('limit') ?? 50);
  const client = createPostgresClient();
  try {
    const analyses = await new PostgresProRouteAnalysisRepository(client).list(
      domain,
      Number.isFinite(limitValue) ? limitValue : 50,
    );
    return Response.json({ analyses });
  } catch (error) {
    return Response.json({ error: message(error) }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
