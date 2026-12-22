import { createPostgresClient } from '@seo-inspector/database';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const expectedTables = [
  'projects',
  'audits',
  'crawl_jobs',
  'page_observations',
  'audit_crawl_sessions',
  'crawl_session_jobs',
  'crawl_session_pages',
  'audit_provisional_reports',
  'urls',
  'url_discoveries',
  'sitemap_entries',
  'sitemap_diagnostics',
  'page_snapshots',
  'links',
  'check_runs',
  'check_results',
  'health_scores',
  'audit_reports',
  'module_scores',
] as const;

export async function GET(): Promise<Response> {
  if (!process.env.DATABASE_URL) {
    return Response.json(
      { connection: 'unavailable', reason: 'DATABASE_URL is not configured' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const client = createPostgresClient(process.env.DATABASE_URL);

  try {
    await client.unsafe('SELECT 1');
    const rows = await client.unsafe<Array<{ table_name: string }>>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    const existingTables = new Set(rows.map((row) => row.table_name));
    const missingTables = expectedTables.filter((table) => !existingTables.has(table));
    const foundTables = expectedTables.length - missingTables.length;
    const schemaStatus =
      missingTables.length === 0 ? 'ready' : foundTables === 0 ? 'missing' : 'partial';

    return Response.json(
      {
        connection: 'ok',
        schema: schemaStatus,
        expectedTables: expectedTables.length,
        foundTables,
        missingTables,
        readOnly: true,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return Response.json(
      { connection: 'failed', reason: 'Unable to connect to or inspect the database' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  } finally {
    await client.end({ timeout: 5 });
  }
}
