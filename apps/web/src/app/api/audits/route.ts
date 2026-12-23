import { randomUUID } from 'node:crypto';
import { createPostgresClient } from '@seo-inspector/database';
import {
  createPostgresCrawlSessionJobRepositories,
  createPostgresCrawlSessionRepository,
  enqueueCrawlSession,
} from '@seo-inspector/audit-orchestrator';
import { createTemplateAuditPlan, initializeCrawl, normalizeUrl, MAX_TEMPLATE_AUDIT_PAGES, TEMPLATE_AUDIT_UNSELECTED_REASON, validateSitemapPageLimit, type CrawlMode, type CrawlSessionState, type TemplateAuditPlan } from '@seo-inspector/crawler';

import { executeCrawlSessionWorkersOnce } from '@/lib/session-audit-worker';
import { pruneAuditHistory } from '@/lib/audit-retention';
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
 * Creates a durable audit with independent Express/Full sessions, then
 * immediately executes one bounded batch from each available session queue.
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
    ...(parsed.value.auditType === 'template_deep' ? { followRelationshipTargets: true, includeSitemapSeeds: true } : {}),
    ...(parsed.value.maxPages !== undefined ? { maxPages: parsed.value.maxPages } : {}),
    ...(parsed.value.concurrency !== undefined ? { concurrency: parsed.value.concurrency } : {}),
    ...(parsed.value.timeoutMs !== undefined ? { timeoutMs: parsed.value.timeoutMs } : {}),
    ...(parsed.value.maxHtmlBytes !== undefined ? { maxHtmlBytes: parsed.value.maxHtmlBytes } : {}),
    ...(parsed.value.maxDepth !== undefined ? { maxDepth: parsed.value.maxDepth } : {}),
    ...(parsed.value.maxRedirects !== undefined ? { maxRedirects: parsed.value.maxRedirects } : {}),
  };

  let initialState: CrawlSessionState;
  let fullState: CrawlSessionState;
  let templateAuditPlan: TemplateAuditPlan | undefined;
  try {
    initialState = await initializeCrawl({
      ...crawlOptions,
      ...(parsed.value.auditType === 'template_deep' ? { allowExpressFallback: false } : {}),
    });
    if (initialState.sitemap && !initialState.auditScope) {
      validateSitemapPageLimit(initialState.sitemap, undefined, siteUrl);
    }
    if (parsed.value.auditType === 'template_deep') {
      if (!initialState.sitemap || initialState.sitemap.entries.length === 0) {
        throw new Error('Для глибокого аудиту шаблонів потрібен доступний sitemap із URL сторінок.');
      }
      const discoveryMaxPages = Math.min(MAX_TEMPLATE_AUDIT_PAGES, initialState.options.maxPages);
      templateAuditPlan = createTemplateAuditPlan(initialState.sitemap.entries, siteUrl, discoveryMaxPages);
      if (templateAuditPlan.inventoryUrlCount === 0 || templateAuditPlan.selectedUrlCount === 0) {
        throw new Error('У sitemap не знайдено придатних URL у межах основного домену.');
      }
      const selectedUrls = new Set(templateAuditPlan.templates.flatMap((group) => group.selectedUrls));
      const selectedOrder = new Map<string, number>(
        templateAuditPlan.templates.flatMap((group) => group.selectedUrls).map((url, index) => [url, index] as const),
      );
      const discoveryQueueItems = initialState.queueSnapshot.items.map((item) => {
        if (selectedUrls.has(item.url)) {
          const order = selectedOrder.get(item.url);
          if (order === undefined) return item;
          if (item.status === 'skipped' && item.skipReason === 'Maximum page count reached') {
            const promoted = {
              ...item,
              status: 'queued' as const,
              discoveredAt: order,
              updatedAt: Math.max(item.updatedAt, order),
            };
            delete promoted.skipReason;
            return promoted;
          }
          return {
            ...item,
            discoveredAt: order,
            updatedAt: Math.max(item.updatedAt, order),
          };
        }
        if (item.status !== 'queued') return item;
        return {
          ...item,
          status: 'skipped' as const,
          skipReason: TEMPLATE_AUDIT_UNSELECTED_REASON,
          updatedAt: Date.now(),
        };
      });
      // Sitemap-only mode does not normally seed the start URL. Template
      // discovery nevertheless always inspects the audited homepage first.
      if (!discoveryQueueItems.some((item) => item.url === siteUrl)) {
        discoveryQueueItems.push({
          url: siteUrl,
          depth: 0,
          status: 'queued',
          sources: ['start_url'],
          discoveredAt: 0,
          updatedAt: Date.now(),
          attempts: 0,
        });
      }
      discoveryQueueItems.sort((a, b) =>
        (selectedOrder.get(a.url) ?? Number.MAX_SAFE_INTEGER) -
        (selectedOrder.get(b.url) ?? Number.MAX_SAFE_INTEGER) ||
        a.url.localeCompare(b.url),
      );
      initialState = {
        ...initialState,
        queueSnapshot: {
          ...initialState.queueSnapshot,
          items: discoveryQueueItems,
        },
        templateAudit: {
          phase: 'discovery',
          plan: templateAuditPlan,
          discoveryMaxPages,
          fullAuditMaxPages: initialState.options.maxPages,
        },
      };
    }
    // Missing robots.txt + missing sitemap is deliberately Express-only:
    // keep the bounded homepage/direct-links state as the final Full-owned
    // session so this scenario never expands into a broad 500-page crawl.
    // Other Express fallbacks (large/incomplete sitemap inventories) retain
    // the normal Express provisional -> independently initialized Full flow.
    const expressOnly = initialState.auditScope?.reason === 'robots_missing_and_sitemap_missing';
    fullState = parsed.value.auditType === 'template_deep'
      ? initialState
      : initialState.auditScope && !expressOnly
        ? await initializeCrawl({ ...crawlOptions, allowExpressFallback: false })
        : initialState;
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
        [auditId, projectId, siteUrl, databaseMode(mode), JSON.stringify({ ...crawlOptions, auditType: parsed.value.auditType, ...(templateAuditPlan ? { templateAudit: templateAuditPlan } : {}) }), createdAt],
      );
    });

    const sessions = createPostgresCrawlSessionRepository(client);
    const repositories = createPostgresCrawlSessionJobRepositories(sessions);
    try {
      // Create Full first: it owns the parent audit lifecycle and final report.
      await enqueueCrawlSession(repositories.full, {
        auditId,
        crawlOptions: { ...crawlOptions, allowExpressFallback: false },
        createdAt,
        initialize: async () => fullState,
      });
      if (initialState.auditScope && initialState.auditScope.reason !== 'robots_missing_and_sitemap_missing') {
        await enqueueCrawlSession(repositories.express, {
          auditId,
          crawlOptions,
          createdAt,
          initialize: async () => initialState,
        });
      }
    } catch (error) {
      await client.unsafe(
        `UPDATE audits SET status='failed',completed_at=$1::timestamptz,error_message=$2
         WHERE id=$3::uuid AND status IN ('queued','running')
           AND NOT EXISTS (SELECT 1 FROM crawl_jobs WHERE audit_id=$3::uuid)
           AND NOT EXISTS (
             SELECT 1 FROM crawl_session_jobs j
             JOIN audit_crawl_sessions s ON s.id=j.session_id
             WHERE s.audit_id=$3::uuid
           )`,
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

    // The durable sessions are committed. A transient immediate-run failure
    // must not discard them; the scheduled worker will resume on its next run.
    let worker: { express: string; full: string; provisionalReports: number; finalReports: number } | 'deferred' = 'deferred';
    try {
      worker = await executeCrawlSessionWorkersOnce(client);
    } catch {
      worker = 'deferred';
    }
    try {
      await pruneAuditHistory(client);
    } catch {
      // Retention is retried by the scheduled worker and must not invalidate the audit.
    }

    const auditRows = await client.unsafe<Array<{ status: string }>>(
      'SELECT status FROM audits WHERE id=$1::uuid LIMIT 1',
      [auditId],
    );
    return Response.json({
      auditId,
      status: auditRows[0]?.status ?? 'unknown',
      worker,
      ...(initialState.auditScope ? { auditScope: initialState.auditScope } : {}),
      ...(templateAuditPlan ? { templateAudit: { inventoryUrlCount: templateAuditPlan.inventoryUrlCount, selectedUrlCount: templateAuditPlan.selectedUrlCount, templateCount: templateAuditPlan.templates.length } } : {}),
    }, { status: 202 });
  } catch {
    return Response.json({ error: 'Unable to create audit' }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
