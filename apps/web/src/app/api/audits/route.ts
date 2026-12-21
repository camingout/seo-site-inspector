import { randomUUID } from 'node:crypto';
import { createPostgresClient } from '@seo-inspector/database';
import {
  enqueueCrawlSession,
  PostgresAuditJobRepository,
} from '@seo-inspector/audit-orchestrator';
import type { CrawlPersistenceOutput } from '@seo-inspector/audit-orchestrator';
import { initializeCrawl, normalizeUrl, validateSitemapPageLimit, type CrawlMode, type CrawlSessionState } from '@seo-inspector/crawler';

import { executeAuditWorkerOnce } from '@/lib/audit-worker';
import { checkDomainVersions } from '@/lib/domain-version-check';
import { isSameOriginRequest, parseCreateAuditRequest } from '@/lib/audit-request';

export const runtime = 'nodejs';
export const maxDuration = 300;

function databaseMode(mode: CrawlMode): 'combined' | 'sitemap_only' | 'crawl_only' {
  if (mode === 'sitemap') return 'sitemap_only';
  if (mode === 'crawl') return 'crawl_only';
  return 'combined';
}

function projectDomain(siteUrl: string): string {
  const hostname = new URL(siteUrl).hostname.toLowerCase();
  return hostname.startsWith('www.') ? hostname.slice(4) : hostname;
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : 'Unknown audit initialization error').slice(0, 1_000);
}

/**
 * Creates a durable audit, initializes robots/sitemap discovery, enqueues its
 * first batch, then immediately executes one batch before returning.
 */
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

  const parsed = parseCreateAuditRequest(body);
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });

  let siteUrl: string;
  try {
    siteUrl = normalizeUrl(parsed.value.siteUrl);
  } catch {
    return Response.json({ error: 'siteUrl is not a valid crawl target URL' }, { status: 400 });
  }

  let domainCheck: Awaited<ReturnType<typeof checkDomainVersions>>;
  try {
    domainCheck = await checkDomainVersions(siteUrl, parsed.value.primaryUrl);
  } catch (error) {
    return Response.json({ error: errorMessage(error) }, { status: 422 });
  }
  if (!domainCheck.ready) {
    return Response.json({
      error: 'Перевірка основної адреси не пройдена. Виправ перенаправлення та перевір ще раз.',
      domainCheck,
    }, { status: 409 });
  }
  siteUrl = domainCheck.primaryUrl ?? domainCheck.suggestedPrimaryUrl ?? siteUrl;

  const mode: CrawlMode = parsed.value.mode;
  const crawlOptions = {
    startUrl: siteUrl,
    mode,
    includeSubdomains: parsed.value.includeSubdomains,
    ...(parsed.value.maxPages !== undefined ? { maxPages: parsed.value.maxPages } : {}),
    ...(parsed.value.concurrency !== undefined ? { concurrency: parsed.value.concurrency } : {}),
    ...(parsed.value.timeoutMs !== undefined ? { timeoutMs: parsed.value.timeoutMs } : {}),
    ...(parsed.value.maxHtmlBytes !== undefined ? { maxHtmlBytes: parsed.value.maxHtmlBytes } : {}),
    ...(parsed.value.maxDepth !== undefined ? { maxDepth: parsed.value.maxDepth } : {}),
    ...(parsed.value.maxRedirects !== undefined ? { maxRedirects: parsed.value.maxRedirects } : {}),
  };
  let initialState: CrawlSessionState;
  try {
    initialState = await initializeCrawl(crawlOptions);
    if (initialState.sitemap && !initialState.auditScope) validateSitemapPageLimit(initialState.sitemap, undefined, siteUrl);
  } catch (error) {
    return Response.json({ error: errorMessage(error) }, { status: 422 });
  }

  const auditId = randomUUID();
  const createdAt = new Date().toISOString();
  const domain = projectDomain(siteUrl);

  const client = createPostgresClient();
  try {
    await client.begin(async (tx) => {
      // Serialize project lookup/create for this domain to avoid duplicate projects
      // when two audits for the same site are submitted concurrently.
      await tx.unsafe('SELECT pg_advisory_xact_lock(hashtext($1))', [domain]);
      const existingProjects = await tx.unsafe<Array<{ id: string }>>(
        'SELECT id FROM projects WHERE domain=$1 ORDER BY created_at,id LIMIT 1 FOR UPDATE',
        [domain],
      );
      let projectId = existingProjects[0]?.id;
      if (!projectId) {
        const projects = await tx.unsafe<Array<{ id: string }>>(
          'INSERT INTO projects (name,domain) VALUES ($1,$2) RETURNING id',
          [domain, domain],
        );
        projectId = projects[0]?.id;
      }
      if (!projectId) throw new Error('Unable to create or locate the site project');

      await tx.unsafe(
        'INSERT INTO audits (id,project_id,start_url,mode,status,configuration,created_at) ' +
        'VALUES ($1::uuid,$2::uuid,$3,$4::audit_mode,\'queued\',$5::jsonb,$6::timestamptz)',
        [auditId, projectId, siteUrl, databaseMode(mode), JSON.stringify(crawlOptions), createdAt],
      );
    });

    const repository = new PostgresAuditJobRepository<CrawlSessionState, CrawlPersistenceOutput>(client);
    try {
      await enqueueCrawlSession(repository, {
        auditId,
        crawlOptions,
        createdAt,
        initialize: async () => initialState,
      });
    } catch (error) {
      await client.unsafe(
        "UPDATE audits SET status='failed',completed_at=$1::timestamptz,error_message=$2 WHERE id=$3::uuid AND status IN ('queued','running') AND NOT EXISTS (SELECT 1 FROM crawl_jobs WHERE audit_id=$3::uuid)",
        [new Date().toISOString(), errorMessage(error), auditId],
      );
      const current = await client.unsafe<Array<{ status: string }>>(
        'SELECT status::text AS status FROM audits WHERE id=$1::uuid LIMIT 1',
        [auditId],
      );
      if (current[0]?.status === 'queued' || current[0]?.status === 'running') {
        return Response.json({ auditId, status: current[0].status, worker: 'deferred' }, { status: 202 });
      }
      return Response.json({ auditId, status: 'failed', error: 'Audit initialization failed' }, { status: 502 });
    }

    // The durable job is already committed. A transient immediate-run failure
    // must not discard it: the scheduled worker will recover it on its next run.
    let workerStatus = 'deferred';
    try {
      workerStatus = (await executeAuditWorkerOnce(client)).status;
    } catch {
      workerStatus = 'deferred';
    }

    const auditRows = await client.unsafe<Array<{ status: string }>>(
      'SELECT status FROM audits WHERE id=$1::uuid LIMIT 1',
      [auditId],
    );
    return Response.json({
      auditId,
      status: auditRows[0]?.status ?? 'unknown',
      worker: workerStatus,
    }, { status: 202 });
  } catch {
    return Response.json({ error: 'Unable to create audit' }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
