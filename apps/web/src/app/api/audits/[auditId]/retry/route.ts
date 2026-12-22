import { randomUUID } from 'node:crypto';
import { createPostgresClient } from '@seo-inspector/database';
import {
  enqueueCrawlSession,
  PostgresAuditJobRepository,
} from '@seo-inspector/audit-orchestrator';
import type { CrawlPersistenceOutput } from '@seo-inspector/audit-orchestrator';
import { createTemplateAuditPlan, initializeCrawl, normalizeUrl, TEMPLATE_AUDIT_UNSELECTED_REASON, validateSitemapPageLimit, type CrawlMode, type CrawlSessionState, type TemplateAuditPlan } from '@seo-inspector/crawler';

import { executeAuditWorkerOnce } from '@/lib/audit-worker';
import { isSameOriginRequest, parseCreateAuditRequest } from '@/lib/audit-request';
import { checkDomainVersions } from '@/lib/domain-version-check';
import { isAuditId } from '@/lib/audit-progress';

export const runtime = 'nodejs';
export const maxDuration = 300;

interface SourceAuditRow {
  id: string;
  project_id: string;
  start_url: string;
  mode: string;
  status: string;
  configuration: Record<string, unknown> | string;
}

function requestedMode(mode: string): 'combined' | 'sitemap' | 'crawl' | null {
  if (mode === 'sitemap_only') return 'sitemap';
  if (mode === 'crawl_only') return 'crawl';
  if (mode === 'combined') return 'combined';
  return null;
}

function databaseMode(mode: CrawlMode): 'combined' | 'sitemap_only' | 'crawl_only' {
  if (mode === 'sitemap') return 'sitemap_only';
  if (mode === 'crawl') return 'crawl_only';
  return 'combined';
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : 'Unknown audit initialization error').slice(0, 1_000);
}

/**
 * Creates one new audit from a failed audit's persisted configuration.
 * The source audit and all of its crawl/report data remain immutable.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ auditId: string }> },
): Promise<Response> {
  if (!isSameOriginRequest(request)) {
    return Response.json({ error: 'Requests must originate from this application' }, { status: 403 });
  }

  const { auditId: sourceAuditId } = await context.params;
  if (!isAuditId(sourceAuditId)) {
    return Response.json({ error: 'Invalid audit ID' }, { status: 400 });
  }

  const client = createPostgresClient();
  try {
    const retry = await client.begin(async (tx) => {
      // Serialize retries of the same source audit. The unique index is a second
      // line of defence against duplicate child audits.
      await tx.unsafe('SELECT pg_advisory_xact_lock(hashtext($1))', [sourceAuditId]);
      const sourceRows = await tx.unsafe<SourceAuditRow[]>(
        'SELECT id,project_id,start_url,mode::text AS mode,status::text AS status,configuration ' +
        'FROM audits WHERE id=$1::uuid FOR UPDATE',
        [sourceAuditId],
      );
      const source = sourceRows[0];
      if (!source) return { error: 'Audit not found', httpStatus: 404 as const };
      if (source.status !== 'failed') {
        return { error: 'Only failed audits can be retried', httpStatus: 409 as const };
      }

      const existingRows = await tx.unsafe<Array<{ id: string; status: string }>>(
        'SELECT id,status::text AS status FROM audits WHERE retry_of_audit_id=$1::uuid LIMIT 1',
        [sourceAuditId],
      );
      if (existingRows[0]) {
        return { auditId: existingRows[0].id, status: existingRows[0].status, reused: true as const };
      }

      let configuration: unknown = source.configuration;
      if (typeof configuration === 'string') {
        try {
          configuration = JSON.parse(configuration);
        } catch {
          return { error: 'Stored audit configuration is invalid', httpStatus: 409 as const };
        }
      }
      if (typeof configuration !== 'object' || configuration === null || Array.isArray(configuration)) {
        return { error: 'Stored audit configuration is invalid', httpStatus: 409 as const };
      }

      const stored = configuration as Record<string, unknown>;
      const mode = requestedMode(source.mode);
      if (!mode) return { error: 'Stored audit mode is unsupported', httpStatus: 409 as const };

      const parsed = parseCreateAuditRequest({
        siteUrl: source.start_url,
        mode,
        auditType: stored.auditType === 'template_deep' ? 'template_deep' : 'full',
        includeSubdomains: stored.includeSubdomains,
        maxPages: stored.maxPages,
        concurrency: stored.concurrency,
        timeoutMs: stored.timeoutMs,
        maxHtmlBytes: stored.maxHtmlBytes,
        maxDepth: stored.maxDepth,
        maxRedirects: stored.maxRedirects,
      });
      if (!parsed.ok) {
        return { error: 'Stored audit configuration cannot be retried: ' + parsed.error, httpStatus: 409 as const };
      }

      let siteUrl: string;
      try {
        siteUrl = normalizeUrl(parsed.value.siteUrl);
      } catch {
        return { error: 'Stored audit URL is invalid', httpStatus: 409 as const };
      }

      const crawlOptions = {
        startUrl: siteUrl,
        mode: parsed.value.mode,
        includeSubdomains: parsed.value.includeSubdomains,
        ...(parsed.value.auditType === 'template_deep' ? { followRelationshipTargets: true } : {}),
        ...(parsed.value.maxPages !== undefined ? { maxPages: parsed.value.maxPages } : {}),
        ...(parsed.value.concurrency !== undefined ? { concurrency: parsed.value.concurrency } : {}),
        ...(parsed.value.timeoutMs !== undefined ? { timeoutMs: parsed.value.timeoutMs } : {}),
        ...(parsed.value.maxHtmlBytes !== undefined ? { maxHtmlBytes: parsed.value.maxHtmlBytes } : {}),
        ...(parsed.value.maxDepth !== undefined ? { maxDepth: parsed.value.maxDepth } : {}),
        ...(parsed.value.maxRedirects !== undefined ? { maxRedirects: parsed.value.maxRedirects } : {}),
      };
      const newAuditId = randomUUID();
      const createdAt = new Date().toISOString();
      await tx.unsafe(
        'INSERT INTO audits (id,project_id,start_url,mode,status,configuration,retry_of_audit_id,created_at,initialization_attempted_at) ' +
        "VALUES ($1::uuid,$2::uuid,$3,$4::audit_mode,'queued',$5::jsonb,$6::uuid,$7::timestamptz,$7::timestamptz)",
        [
          newAuditId, source.project_id, siteUrl, databaseMode(parsed.value.mode),
          JSON.stringify({ ...crawlOptions, auditType: parsed.value.auditType }), sourceAuditId, createdAt,
        ],
      );
      return { auditId: newAuditId, status: 'queued', reused: false as const, crawlOptions, createdAt };
    });

    if ('httpStatus' in retry) return Response.json({ error: retry.error }, { status: retry.httpStatus });
    if (retry.reused === true) {
      return Response.json({ auditId: retry.auditId, status: retry.status, reused: true }, { status: 200 });
    }

    const retryPrimaryUrl = new URL(retry.crawlOptions.startUrl).origin + '/';
    const domainCheck = await checkDomainVersions(retryPrimaryUrl, retryPrimaryUrl);
    if (!domainCheck.ready) {
      await client.unsafe('DELETE FROM audits WHERE id=$1::uuid AND NOT EXISTS (SELECT 1 FROM crawl_jobs WHERE audit_id=$1::uuid)', [retry.auditId]);
      return Response.json({
        error: 'Повторний аудит зупинено: перевірка основної адреси більше не проходить. Перевір налаштування домену та створи новий аудит.',
        domainCheck,
      }, { status: 409 });
    }

    let initialState: CrawlSessionState;
    let templateAuditPlan: TemplateAuditPlan | undefined;
    try {
      initialState = await initializeCrawl({
        ...retry.crawlOptions,
        ...(retry.crawlOptions.followRelationshipTargets ? { allowExpressFallback: false } : {}),
      });
      if (initialState.sitemap) validateSitemapPageLimit(initialState.sitemap, undefined, retry.crawlOptions.startUrl);
      if (retry.crawlOptions.followRelationshipTargets) {
        if (!initialState.sitemap || initialState.sitemap.entries.length === 0) {
          throw new Error('Для повторного глибокого аудиту потрібен доступний sitemap.');
        }
        templateAuditPlan = createTemplateAuditPlan(initialState.sitemap.entries, retry.crawlOptions.startUrl);
        if (templateAuditPlan.inventoryUrlCount === 0 || templateAuditPlan.selectedUrlCount === 0) {
          throw new Error('У sitemap не знайдено придатних URL для повторного глибокого аудиту.');
        }
        const selectedUrls = new Set(templateAuditPlan.templates.flatMap((group) => group.selectedUrls));
        initialState = {
          ...initialState,
          queueSnapshot: {
            ...initialState.queueSnapshot,
            items: initialState.queueSnapshot.items.map((item) => {
              if (selectedUrls.has(item.url) || item.status !== 'queued') return item;
              return { ...item, status: 'skipped' as const, skipReason: TEMPLATE_AUDIT_UNSELECTED_REASON, updatedAt: Date.now() };
            }),
          },
        };
        await client.unsafe(
          'UPDATE audits SET configuration=configuration || $1::jsonb WHERE id=$2::uuid',
          [JSON.stringify({ templateAudit: templateAuditPlan }), retry.auditId],
        );
      }
    } catch (error) {
      await client.unsafe(
        'DELETE FROM audits WHERE id=$1::uuid AND NOT EXISTS (SELECT 1 FROM crawl_jobs WHERE audit_id=$1::uuid)',
        [retry.auditId],
      );
      return Response.json({ error: errorMessage(error) }, { status: 422 });
    }

    const repository = new PostgresAuditJobRepository<CrawlSessionState, CrawlPersistenceOutput>(client);
    try {
      await enqueueCrawlSession(repository, {
        auditId: retry.auditId,
        crawlOptions: retry.crawlOptions,
        createdAt: retry.createdAt,
        initialize: async () => initialState,
      });
    } catch (error) {
      await client.unsafe(
        "UPDATE audits SET status='failed',completed_at=$1::timestamptz,error_message=$2 WHERE id=$3::uuid AND status IN ('queued','running') AND NOT EXISTS (SELECT 1 FROM crawl_jobs WHERE audit_id=$3::uuid)",
        [new Date().toISOString(), errorMessage(error), retry.auditId],
      );
      const current = await client.unsafe<Array<{ status: string }>>(
        'SELECT status::text AS status FROM audits WHERE id=$1::uuid LIMIT 1',
        [retry.auditId],
      );
      if (current[0]?.status === 'queued' || current[0]?.status === 'running') {
        return Response.json({ auditId: retry.auditId, status: current[0].status, worker: 'deferred', reused: false }, { status: 202 });
      }
      return Response.json({ auditId: retry.auditId, status: 'failed', error: 'Audit initialization failed' }, { status: 502 });
    }

    let workerStatus = 'deferred';
    try {
      workerStatus = (await executeAuditWorkerOnce(client)).status;
    } catch {
      workerStatus = 'deferred';
    }

    const auditRows = await client.unsafe<Array<{ status: string }>>(
      'SELECT status::text AS status FROM audits WHERE id=$1::uuid LIMIT 1',
      [retry.auditId],
    );
    return Response.json({
      auditId: retry.auditId,
      status: auditRows[0]?.status ?? 'unknown',
      worker: workerStatus,
      reused: false,
    }, { status: 202 });
  } catch {
    return Response.json({ error: 'Unable to retry audit' }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
