import { randomUUID } from 'node:crypto';
import { createPostgresClient, PostgresProRouteAnalysisRepository } from '@seo-inspector/database';
import { toProRouteAnalysisReport } from '@seo-inspector/pro-analysis';

import { runSiteProRouteAnalysis } from '@/lib/pro-preflight';
import { isSameOriginRequest } from '@/lib/audit-request';

export const runtime = 'nodejs';
export const maxDuration = 300;

const ENGINE_VERSION = '0.1.0';

function message(error: unknown): string {
  return (error instanceof Error ? error.message : 'Unknown Pro route analysis error').slice(0, 1000);
}

function validTarget(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 4096) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') &&
      !url.username && !url.password && !url.hash;
  } catch {
    return false;
  }
}

/** Starts a durable Pro run and stores its complete versioned report in Neon. */
export async function POST(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request)) {
    return Response.json({ error: 'Requests must originate from this application' }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Request body must contain valid JSON' }, { status: 400 });
  }
  const submittedUrl = (body as { submittedUrl?: unknown } | null)?.submittedUrl;
  if (!validTarget(submittedUrl)) {
    return Response.json({ error: 'submittedUrl must be a valid HTTP(S) URL without credentials or a fragment' }, { status: 400 });
  }

  const client = createPostgresClient();
  const repository = new PostgresProRouteAnalysisRepository(client);
  const id = randomUUID();
  try {
    const created = await repository.create({ id, submittedUrl, engineVersion: ENGINE_VERSION });
    await repository.markRunning(id);

    try {
      const result = await runSiteProRouteAnalysis(submittedUrl, { signal: request.signal });
      const report = toProRouteAnalysisReport(result);
      const saved = await repository.complete(id, report as unknown as Record<string, unknown>);
      return Response.json({ analysis: saved }, { status: 201 });
    } catch (error) {
      const cancelled = request.signal.aborted ||
        (error instanceof Error && error.name === 'AbortError');
      const errorText = cancelled ? 'Analysis was cancelled before completion' : message(error);
      await repository.fail(id, errorText, cancelled ? 'cancelled' : 'failed');
      const failed = await repository.get(id);
      return Response.json({ analysis: failed, error: errorText }, { status: cancelled ? 408 : 500 });
    }
  } catch (error) {
    return Response.json({ error: message(error) }, { status: 500 });
  }
}

/** Lists recent Pro runs for a normalized site domain. */
export async function GET(request: Request): Promise<Response> {
  const domain = new URL(request.url).searchParams.get('domain');
  if (!domain || domain.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(domain)) {
    return Response.json({ error: 'A valid domain query parameter is required' }, { status: 400 });
  }
  const limitValue = Number(new URL(request.url).searchParams.get('limit') ?? 50);
  const client = createPostgresClient();
  try {
    const analyses = await new PostgresProRouteAnalysisRepository(client).list(domain, Number.isFinite(limitValue) ? limitValue : 50);
    return Response.json({ analyses });
  } catch (error) {
    return Response.json({ error: message(error) }, { status: 500 });
  }
}
