import { checkDomainVersions } from '@/lib/domain-version-check';
import { isSameOriginRequest } from '@/lib/audit-request';

export const runtime = 'nodejs';
export const maxDuration = 60;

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
  if (typeof body !== 'object' || body === null || Array.isArray(body) ||
      typeof (body as Record<string, unknown>).siteUrl !== 'string' ||
      ((body as Record<string, unknown>).siteUrl as string).length > 2_048 ||
      ((body as Record<string, unknown>).primaryUrl !== undefined &&
        (typeof (body as Record<string, unknown>).primaryUrl !== 'string' ||
          ((body as Record<string, unknown>).primaryUrl as string).length > 2_048))) {
    return Response.json({ error: 'siteUrl and optional primaryUrl must be strings no longer than 2048 characters' }, { status: 400 });
  }
  try {
    const result = await checkDomainVersions(
      (body as { siteUrl: string }).siteUrl,
      (body as { primaryUrl?: string }).primaryUrl,
    );
    return Response.json(result);
  } catch (error) {
    return Response.json({
      error: error instanceof Error ? error.message : 'Не вдалося перевірити версії домену.',
    }, { status: 422 });
  }
}
