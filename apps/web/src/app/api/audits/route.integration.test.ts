import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  createPostgresClient,
} from '@seo-inspector/database';
import {
  UrlQueue,
  type CrawlBatchResult,
  type CrawlRunnerOptions,
  type CrawlSessionState,
} from '@seo-inspector/crawler';

const mocks = vi.hoisted(() => ({
  checkDomainVersions: vi.fn(),
  initializeCrawl: vi.fn(),
  processCrawlBatch: vi.fn(),
  executeCrawlSessionWorkersOnce: vi.fn(),
}));

vi.mock('@/lib/domain-version-check', () => ({
  checkDomainVersions: mocks.checkDomainVersions,
}));

vi.mock('@seo-inspector/crawler', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@seo-inspector/crawler')>();
  return {
    ...actual,
    initializeCrawl: mocks.initializeCrawl,
  };
});

vi.mock('@/lib/session-audit-worker', () => ({
  executeCrawlSessionWorkersOnce: mocks.executeCrawlSessionWorkersOnce,
}));

import { POST } from './route.js';
import { GET as getProgress } from './[auditId]/route.js';
import { GET as getReport } from './[auditId]/report/route.js';

function createState(
  startUrl: string,
  express: boolean,
  reason: 'robots_missing_and_sitemap_missing' | 'sitemap_inventory_incomplete' | 'site_exceeds_express_threshold' = 'site_exceeds_express_threshold',
): CrawlSessionState {
  const maxPages = express ? 25 : 500;
  const maxDepth = express ? 1 : 2;
  const queue = new UrlQueue({ maxPages, maxDepth });
  queue.enqueue(startUrl, 0, 'start_url');
  const robots = {
    url: new URL('/robots.txt', startUrl).toString(),
    finalUrl: null,
    httpStatus: 404,
    status: 'not_found' as const,
    parsed: null,
    sitemapUrls: [],
    failureReason: null,
  };

  return {
    version: 1,
    options: {
      startUrl,
      mode: 'combined',
      includeSubdomains: false,
      maxPages,
      concurrency: 1,
      timeoutMs: 5_000,
      maxHtmlBytes: 1_048_576,
      maxDepth,
      maxRedirects: 3,
      userAgent: 'SEO-Site-Inspector integration test',
    },
    robots,
    robotsByOrigin: { [new URL(startUrl).origin]: robots },
    sitemap: null,
    pages: [],
    queueSnapshot: queue.snapshot(),
    crawlBlockedReason: null,
    ...(express ? {
      auditScope: {
        kind: 'express' as const,
        reason,
        maxPages: 25 as const,
        maxDepth: 1 as const,
        selectionStrategy: 'homepage_then_first_unique_in_scope_links_in_document_order' as const,
        message: 'Deterministic Express integration fixture.',
      },
    } : {}),
  };
}

function nextBatch(state: CrawlSessionState): CrawlBatchResult {
  const queue = new UrlQueue(
    { maxPages: state.options.maxPages, maxDepth: state.options.maxDepth },
    state.queueSnapshot,
  );
  const item = queue.claimBatch(1)[0];
  if (!item) throw new Error('Expected a queued page in the integration fixture');

  const path = new URL(item.url).pathname;
  const discoveries: Array<{ url: string; source: 'internal_link' }> = [];
  if (path === '/') {
    const url = new URL('/child', item.url).toString();
    if (queue.enqueue(url, item.depth + 1, 'internal_link').status === 'queued') {
      discoveries.push({ url, source: 'internal_link' });
    }
  } else if (path === '/child' && state.options.maxDepth >= 2) {
    const url = new URL('/grandchild', item.url).toString();
    if (queue.enqueue(url, item.depth + 1, 'internal_link').status === 'queued') {
      discoveries.push({ url, source: 'internal_link' });
    }
  }
  queue.complete(item.url);

  const page = {
    requestedUrl: item.url,
    finalUrl: item.url,
    depth: item.depth,
    status: 200,
    contentType: 'text/html',
    redirectChain: [],
    parsed: null,
    error: null,
    skipReason: null,
  };
  const nextState: CrawlSessionState = {
    ...state,
    pages: [...state.pages, page],
    queueSnapshot: queue.snapshot(),
  };

  return {
    state: nextState,
    processedPages: [page],
    changedQueueItems: queue.snapshot().items,
    newDiscoverySources: discoveries,
    processed: 1,
    hasMore: queue.counts().queued > 0,
  };
}

function sameOriginRequest(siteUrl: string): Request {
  return new Request('https://inspector.integration.test/api/audits', {
    method: 'POST',
    headers: {
      origin: 'https://inspector.integration.test',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ siteUrl }),
  });
}

const databaseAvailable = Boolean(process.env.DATABASE_URL);

describe('POST audit to independent session reports (PostgreSQL E2E)', () => {
  it.skipIf(!databaseAvailable)(
    'serves Express provisionally, then promotes the Full report after durable batches finish',
    async () => {
      const domain = `e2e-${randomUUID()}.example`;
      const siteUrl = `https://${domain}/`;
      const database = createPostgresClient();

      mocks.checkDomainVersions.mockResolvedValue({
        domain,
        primaryUrl: siteUrl,
        suggestedPrimaryUrl: siteUrl,
        ready: true,
        duplicateHosts: false,
        requiresPrimaryChoice: false,
        probes: [],
        warnings: [],
        issues: [],
      });
      mocks.initializeCrawl.mockImplementation(async (options: CrawlRunnerOptions) =>
        createState(options.startUrl, options.allowExpressFallback !== false));
      mocks.processCrawlBatch.mockImplementation(async (state: CrawlSessionState) =>
        nextBatch(state));
      // Simulate a transient immediate-worker deferral; the durable queues must
      // remain resumable and complete on the next scheduled worker invocations.
      mocks.executeCrawlSessionWorkersOnce.mockResolvedValue('deferred');

      const actualWorker = await vi.importActual<typeof import('@/lib/session-audit-worker')>(
        '@/lib/session-audit-worker',
      );

      let auditId: string | undefined;
      try {
        const created = await POST(sameOriginRequest(siteUrl));
        const createdPayload = await created.json() as {
          auditId: string;
          status: string;
          worker: 'deferred' | { express: string; full: string };
        };
        expect(created.status).toBe(202);
        expect(createdPayload.status).toBe('running');
        expect(createdPayload.worker).toBe('deferred');
        expect(mocks.executeCrawlSessionWorkersOnce).toHaveBeenCalledTimes(1);
        const createdAuditId = createdPayload.auditId;
        auditId = createdAuditId;

        const projects = await database.unsafe<Array<{ id: string }>>(
          'SELECT id FROM projects WHERE domain=$1',
          [domain],
        );
        expect(projects[0]?.id).toBeTruthy();

        const workerOptions = { processBatch: mocks.processCrawlBatch };
        const firstBatchWorker = await actualWorker.executeCrawlSessionWorkersOnce(database, workerOptions);
        // Express keeps processing its bounded scope; the matching Full
        // session must wait until the provisional report has been persisted.
        expect(firstBatchWorker).toMatchObject({
          express: 'completed',
          full: 'idle',
          provisionalReports: 0,
          finalReports: 0,
        });

        // Express finishes its remaining batch and publishes its report before Full starts.
        const provisionalWorker = await actualWorker.executeCrawlSessionWorkersOnce(database, workerOptions);
        expect(provisionalWorker).toMatchObject({
          express: 'completed',
          full: 'completed',
          provisionalReports: 1,
          finalReports: 0,
        });

        const progressWhileFullRuns = await getProgress(
          new Request(`https://inspector.integration.test/api/audits/${auditId}`),
          { params: Promise.resolve({ auditId: createdAuditId }) },
        );
        const progressPayload = await progressWhileFullRuns.json() as {
          audit: { status: string };
          reportKind: string | null;
          sessions: { express: { status: string }; full: { status: string } };
        };
        expect(progressPayload.audit.status).toBe('running');
        expect(progressPayload.reportKind).toBe('provisional_express');
        expect(progressPayload.sessions).toMatchObject({
          express: { status: 'completed' },
          full: { status: 'running' },
        });

        const provisionalResponse = await getReport(
          new Request(`https://inspector.integration.test/api/audits/${auditId}/report`),
          { params: Promise.resolve({ auditId }) },
        );
        const provisionalPayload = await provisionalResponse.json() as { reportKind: string };
        expect(provisionalResponse.status).toBe(200);
        expect(provisionalPayload.reportKind).toBe('provisional_express');

        // Full continues through its remaining durable batches.
        const continuingFullWorker = await actualWorker.executeCrawlSessionWorkersOnce(database, workerOptions);
        expect(continuingFullWorker).toMatchObject({
          express: 'idle',
          full: 'completed',
          provisionalReports: 0,
          finalReports: 0,
        });

        // The last Full batch completes; finalization supersedes the provisional report.
        const finalWorker = await actualWorker.executeCrawlSessionWorkersOnce(database, workerOptions);
        expect(finalWorker).toMatchObject({
          express: 'idle',
          full: 'completed',
          provisionalReports: 0,
          finalReports: 1,
        });

        const finalProgressResponse = await getProgress(
          new Request(`https://inspector.integration.test/api/audits/${auditId}`),
          { params: Promise.resolve({ auditId }) },
        );
        const finalProgress = await finalProgressResponse.json() as {
          audit: { status: string };
          reportKind: string | null;
          sessions: { express: { status: string }; full: { status: string } };
        };
        expect(finalProgress.audit.status).toBe('completed');
        expect(finalProgress.reportKind).toBe('final_full');
        expect(finalProgress.sessions).toMatchObject({
          express: { status: 'completed' },
          full: { status: 'completed' },
        });

        const finalReportResponse = await getReport(
          new Request(`https://inspector.integration.test/api/audits/${auditId}/report`),
          { params: Promise.resolve({ auditId }) },
        );
        const finalReport = await finalReportResponse.json() as {
          reportKind: string;
          audit: { totalPages: number };
        };
        expect(finalReportResponse.status).toBe(200);
        expect(finalReport.reportKind).toBe('final_full');
        expect(finalReport.audit.totalPages).toBe(3);

        const persisted = await database.unsafe<Array<{
          audit_status: string;
          express_status: string;
          full_status: string;
          express_batches: number;
          full_batches: number;
          express_pages: number;
          full_pages: number;
          provisional_reports: number;
          final_reports: number;
          check_runs: number;
          health_scores: number;
        }>>(
          `SELECT
            a.status::text AS audit_status,
            (SELECT status::text FROM audit_crawl_sessions WHERE audit_id=a.id AND kind='express') AS express_status,
            (SELECT status::text FROM audit_crawl_sessions WHERE audit_id=a.id AND kind='full') AS full_status,
            (SELECT count(*)::int FROM crawl_session_jobs j JOIN audit_crawl_sessions s ON s.id=j.session_id WHERE s.audit_id=a.id AND s.kind='express' AND j.status='completed') AS express_batches,
            (SELECT count(*)::int FROM crawl_session_jobs j JOIN audit_crawl_sessions s ON s.id=j.session_id WHERE s.audit_id=a.id AND s.kind='full' AND j.status='completed') AS full_batches,
            (SELECT count(*)::int FROM crawl_session_pages p JOIN audit_crawl_sessions s ON s.id=p.session_id WHERE s.audit_id=a.id AND s.kind='express' AND p.queue_status='completed') AS express_pages,
            (SELECT count(*)::int FROM crawl_session_pages p JOIN audit_crawl_sessions s ON s.id=p.session_id WHERE s.audit_id=a.id AND s.kind='full' AND p.queue_status='completed') AS full_pages,
            (SELECT count(*)::int FROM audit_provisional_reports WHERE audit_id=a.id) AS provisional_reports,
            (SELECT count(*)::int FROM audit_reports WHERE audit_id=a.id) AS final_reports,
            (SELECT count(*)::int FROM check_runs WHERE audit_id=a.id) AS check_runs,
            (SELECT count(*)::int FROM health_scores WHERE audit_id=a.id) AS health_scores
           FROM audits a WHERE a.id=$1::uuid`,
          [auditId],
        );
        expect(persisted[0]).toEqual({
          audit_status: 'completed',
          express_status: 'completed',
          full_status: 'completed',
          express_batches: 2,
          full_batches: 3,
          express_pages: 2,
          full_pages: 3,
          provisional_reports: 1,
          final_reports: 1,
          check_runs: 1,
          health_scores: 1,
        });
      } finally {
        await database.unsafe('DELETE FROM projects WHERE domain=$1', [domain]);
        await database.end();
      }
    },
  );

  it.skipIf(!databaseAvailable)(
    'keeps the Express report available when the Full session exhausts its retries',
    async () => {
      const domain = `e2e-full-failure-${randomUUID()}.example`;
      const siteUrl = `https://${domain}/`;
      const database = createPostgresClient();

      mocks.checkDomainVersions.mockResolvedValue({
        domain,
        primaryUrl: siteUrl,
        suggestedPrimaryUrl: siteUrl,
        ready: true,
        duplicateHosts: false,
        requiresPrimaryChoice: false,
        probes: [],
        warnings: [],
        issues: [],
      });
      mocks.initializeCrawl.mockImplementation(async (options: CrawlRunnerOptions) =>
        createState(options.startUrl, options.allowExpressFallback !== false));
      mocks.processCrawlBatch.mockImplementation(async (state: CrawlSessionState) => {
        if (state.options.maxDepth >= 2) throw new Error('Deterministic Full-session failure');
        return nextBatch(state);
      });
      mocks.executeCrawlSessionWorkersOnce.mockResolvedValue('deferred');

      const actualWorker = await vi.importActual<typeof import('@/lib/session-audit-worker')>(
        '@/lib/session-audit-worker',
      );

      let auditId: string | undefined;
      try {
        const created = await POST(sameOriginRequest(siteUrl));
        const payload = await created.json() as { auditId: string };
        expect(created.status).toBe(202);
        auditId = payload.auditId;

        // Force the Full queue's first failed attempt to be terminal, without
        // changing production retry policy or waiting for exponential backoff.
        await database.unsafe(
          `UPDATE crawl_session_jobs j SET max_attempts=1
           FROM audit_crawl_sessions s
           WHERE j.session_id=s.id AND s.audit_id=$1::uuid AND s.kind='full'`,
          [auditId],
        );

        const workerOptions = { processBatch: mocks.processCrawlBatch };
        const first = await actualWorker.executeCrawlSessionWorkersOnce(database, workerOptions);
        expect(first).toMatchObject({
          express: 'completed',
          full: 'idle',
          provisionalReports: 0,
        });

        // Once Express is finalized, Full can run and fail independently.
        const second = await actualWorker.executeCrawlSessionWorkersOnce(database, workerOptions);
        expect(second).toMatchObject({
          express: 'completed',
          full: 'failed',
          provisionalReports: 1,
        });

        const progressResponse = await getProgress(
          new Request(`https://inspector.integration.test/api/audits/${auditId}`),
          { params: Promise.resolve({ auditId }) },
        );
        const progress = await progressResponse.json() as {
          audit: { status: string };
          reportKind: string | null;
          sessions: { express: { status: string }; full: { status: string } };
        };
        expect(progress.audit.status).toBe('failed');
        expect(progress.reportKind).toBe('provisional_express');
        expect(progress.sessions).toMatchObject({
          express: { status: 'completed' },
          full: { status: 'failed' },
        });

        const reportResponse = await getReport(
          new Request(`https://inspector.integration.test/api/audits/${auditId}/report`),
          { params: Promise.resolve({ auditId }) },
        );
        const report = await reportResponse.json() as { reportKind: string; audit: { totalPages: number } };
        expect(reportResponse.status).toBe(200);
        expect(report.reportKind).toBe('provisional_express');
        expect(report.audit.totalPages).toBe(2);

        const persisted = await database.unsafe<Array<{
          audit_status: string; express_status: string; full_status: string;
          provisional_reports: number; final_reports: number;
        }>>(
          `SELECT a.status::text AS audit_status,
            (SELECT status::text FROM audit_crawl_sessions WHERE audit_id=a.id AND kind='express') AS express_status,
            (SELECT status::text FROM audit_crawl_sessions WHERE audit_id=a.id AND kind='full') AS full_status,
            (SELECT count(*)::int FROM audit_provisional_reports WHERE audit_id=a.id) AS provisional_reports,
            (SELECT count(*)::int FROM audit_reports WHERE audit_id=a.id) AS final_reports
           FROM audits a WHERE a.id=$1::uuid`,
          [auditId],
        );
        expect(persisted[0]).toEqual({
          audit_status: 'failed',
          express_status: 'completed',
          full_status: 'failed',
          provisional_reports: 1,
          final_reports: 0,
        });
      } finally {
        await database.unsafe('DELETE FROM projects WHERE domain=$1', [domain]);
        await database.end();
      }
    },
  );


  it.skipIf(!databaseAvailable)(
    'continues the Full session and publishes its final report when Express fails',
    async () => {
      const domain = `e2e-express-failure-${randomUUID()}.example`;
      const siteUrl = `https://${domain}/`;
      const database = createPostgresClient();

      mocks.checkDomainVersions.mockResolvedValue({
        domain,
        primaryUrl: siteUrl,
        suggestedPrimaryUrl: siteUrl,
        ready: true,
        duplicateHosts: false,
        requiresPrimaryChoice: false,
        probes: [],
        warnings: [],
        issues: [],
      });
      mocks.initializeCrawl.mockImplementation(async (options: CrawlRunnerOptions) =>
        createState(options.startUrl, options.allowExpressFallback !== false));
      mocks.processCrawlBatch.mockImplementation(async (state: CrawlSessionState) => {
        if (state.options.maxDepth === 1) throw new Error('Deterministic Express-session failure');
        return nextBatch(state);
      });
      mocks.executeCrawlSessionWorkersOnce.mockResolvedValue('deferred');

      const actualWorker = await vi.importActual<typeof import('@/lib/session-audit-worker')>(
        '@/lib/session-audit-worker',
      );

      let auditId: string | undefined;
      try {
        const created = await POST(sameOriginRequest(siteUrl));
        const payload = await created.json() as { auditId: string };
        expect(created.status).toBe(202);
        auditId = payload.auditId;

        // Make Express failure terminal immediately; keep Full's production retry policy intact.
        await database.unsafe(
          `UPDATE crawl_session_jobs j SET max_attempts=1
           FROM audit_crawl_sessions s
           WHERE j.session_id=s.id AND s.audit_id=$1::uuid AND s.kind='express'`,
          [auditId],
        );

        const workerOptions = { processBatch: mocks.processCrawlBatch };
        const first = await actualWorker.executeCrawlSessionWorkersOnce(database, workerOptions);
        expect(first).toMatchObject({ express: 'failed', full: 'completed' });

        const progressDuringFull = await getProgress(
          new Request(`https://inspector.integration.test/api/audits/${auditId}`),
          { params: Promise.resolve({ auditId }) },
        );
        const progress = await progressDuringFull.json() as {
          audit: { status: string };
          reportKind: string | null;
          sessions: { express: { status: string }; full: { status: string } };
        };
        expect(progress.audit.status).toBe('running');
        expect(progress.reportKind).toBeNull();
        expect(progress.sessions).toMatchObject({
          express: { status: 'failed' },
          full: { status: 'running' },
        });

        const second = await actualWorker.executeCrawlSessionWorkersOnce(database, workerOptions);
        expect(second).toMatchObject({ express: 'idle', full: 'completed', finalReports: 0 });

        const third = await actualWorker.executeCrawlSessionWorkersOnce(database, workerOptions);
        expect(third).toMatchObject({ express: 'idle', full: 'completed', finalReports: 1 });

        const finalProgressResponse = await getProgress(
          new Request(`https://inspector.integration.test/api/audits/${auditId}`),
          { params: Promise.resolve({ auditId }) },
        );
        const finalProgress = await finalProgressResponse.json() as {
          audit: { status: string };
          reportKind: string | null;
          sessions: { express: { status: string }; full: { status: string } };
        };
        expect(finalProgress.audit.status).toBe('completed');
        expect(finalProgress.reportKind).toBe('final_full');
        expect(finalProgress.sessions).toMatchObject({
          express: { status: 'failed' },
          full: { status: 'completed' },
        });

        const reportResponse = await getReport(
          new Request(`https://inspector.integration.test/api/audits/${auditId}/report`),
          { params: Promise.resolve({ auditId }) },
        );
        const report = await reportResponse.json() as {
          reportKind: string;
          audit: { totalPages: number };
        };
        expect(reportResponse.status).toBe(200);
        expect(report.reportKind).toBe('final_full');
        expect(report.audit.totalPages).toBe(3);

        const persisted = await database.unsafe<Array<{
          audit_status: string;
          express_status: string;
          full_status: string;
          provisional_reports: number;
          final_reports: number;
        }>>(
          `SELECT a.status::text AS audit_status,
            (SELECT status::text FROM audit_crawl_sessions WHERE audit_id=a.id AND kind='express') AS express_status,
            (SELECT status::text FROM audit_crawl_sessions WHERE audit_id=a.id AND kind='full') AS full_status,
            (SELECT count(*)::int FROM audit_provisional_reports WHERE audit_id=a.id) AS provisional_reports,
            (SELECT count(*)::int FROM audit_reports WHERE audit_id=a.id) AS final_reports
           FROM audits a WHERE a.id=$1::uuid`,
          [auditId],
        );
        expect(persisted[0]).toEqual({
          audit_status: 'completed',
          express_status: 'failed',
          full_status: 'completed',
          provisional_reports: 0,
          final_reports: 1,
        });
      } finally {
        await database.unsafe('DELETE FROM projects WHERE domain=$1', [domain]);
        await database.end();
      }
    },
  );


  it.skipIf(!databaseAvailable)(
    'completes a bounded Express-only report when robots.txt and sitemap are both missing',
    async () => {
      const domain = `e2e-express-only-${randomUUID()}.example`;
      const siteUrl = `https://${domain}/`;
      const database = createPostgresClient();

      mocks.initializeCrawl.mockClear();
      mocks.checkDomainVersions.mockResolvedValue({
        domain,
        primaryUrl: siteUrl,
        suggestedPrimaryUrl: siteUrl,
        ready: true,
        duplicateHosts: false,
        requiresPrimaryChoice: false,
        probes: [],
        warnings: [],
        issues: [],
      });
      mocks.initializeCrawl.mockImplementation(async (options: CrawlRunnerOptions) =>
        createState(options.startUrl, true, 'robots_missing_and_sitemap_missing'));
      mocks.processCrawlBatch.mockImplementation(async (state: CrawlSessionState) => nextBatch(state));
      mocks.executeCrawlSessionWorkersOnce.mockResolvedValue('deferred');

      const actualWorker = await vi.importActual<typeof import('@/lib/session-audit-worker')>(
        '@/lib/session-audit-worker',
      );

      let auditId: string | undefined;
      try {
        const created = await POST(sameOriginRequest(siteUrl));
        const createdPayload = await created.json() as {
          auditId: string;
          auditScope: { reason: string; maxPages: number; maxDepth: number };
        };
        expect(created.status).toBe(202);
        expect(createdPayload.auditScope).toMatchObject({
          reason: 'robots_missing_and_sitemap_missing',
          maxPages: 25,
          maxDepth: 1,
        });
        expect(mocks.initializeCrawl).toHaveBeenCalledTimes(1);
        auditId = createdPayload.auditId;

        const sessions = await database.unsafe<Array<{ kind: string }>>(
          'SELECT kind::text AS kind FROM audit_crawl_sessions WHERE audit_id=$1::uuid ORDER BY kind',
          [auditId],
        );
        expect(sessions).toEqual([{ kind: 'full' }]);

        const workerOptions = { processBatch: mocks.processCrawlBatch };
        const first = await actualWorker.executeCrawlSessionWorkersOnce(database, workerOptions);
        expect(first).toMatchObject({
          express: 'idle',
          full: 'completed',
          provisionalReports: 0,
          finalReports: 0,
        });

        // The worker outcome describes the completed batch, while the session
        // remains running until its queued continuation has been processed.
        const progressDuringFull = await getProgress(
          new Request(`https://inspector.integration.test/api/audits/${auditId}`),
          { params: Promise.resolve({ auditId }) },
        );
        const progressPayload = await progressDuringFull.json() as {
          audit: { status: string };
          reportKind: string | null;
          sessions: { express: { status: string } | null; full: { status: string } | null };
        };
        expect(progressPayload.audit.status).toBe('running');
        expect(progressPayload.reportKind).toBeNull();
        expect(progressPayload.sessions.express).toBeNull();
        expect(progressPayload.sessions.full).toMatchObject({ status: 'running' });

        const second = await actualWorker.executeCrawlSessionWorkersOnce(database, workerOptions);
        expect(second).toMatchObject({
          express: 'idle',
          full: 'completed',
          provisionalReports: 0,
          finalReports: 1,
        });

        const progressResponse = await getProgress(
          new Request(`https://inspector.integration.test/api/audits/${auditId}`),
          { params: Promise.resolve({ auditId }) },
        );
        const progress = await progressResponse.json() as {
          audit: { status: string };
          reportKind: string | null;
          sessions: { express: { status: string } | null; full: { status: string } | null };
        };
        expect(progress.audit.status).toBe('completed');
        expect(progress.reportKind).toBe('final_full');
        expect(progress.sessions.express).toBeNull();
        expect(progress.sessions.full).toMatchObject({ status: 'completed' });

        const reportResponse = await getReport(
          new Request(`https://inspector.integration.test/api/audits/${auditId}/report`),
          { params: Promise.resolve({ auditId }) },
        );
        const report = await reportResponse.json() as {
          reportKind: string;
          audit: {
            totalPages: number;
            auditScope: { reason: string; maxPages: number; maxDepth: number };
          };
        };
        expect(reportResponse.status).toBe(200);
        expect(report.reportKind).toBe('final_full');
        expect(report.audit.totalPages).toBe(2);
        expect(report.audit.auditScope).toMatchObject({
          reason: 'robots_missing_and_sitemap_missing',
          maxPages: 25,
          maxDepth: 1,
        });

        const persisted = await database.unsafe<Array<{
          audit_status: string;
          session_count: number;
          express_sessions: number;
          full_pages: number;
          provisional_reports: number;
          final_reports: number;
        }>>(
          `SELECT a.status::text AS audit_status,
            (SELECT count(*)::int FROM audit_crawl_sessions WHERE audit_id=a.id) AS session_count,
            (SELECT count(*)::int FROM audit_crawl_sessions WHERE audit_id=a.id AND kind='express') AS express_sessions,
            (SELECT count(*)::int FROM crawl_session_pages p JOIN audit_crawl_sessions s ON s.id=p.session_id WHERE s.audit_id=a.id AND s.kind='full' AND p.queue_status='completed') AS full_pages,
            (SELECT count(*)::int FROM audit_provisional_reports WHERE audit_id=a.id) AS provisional_reports,
            (SELECT count(*)::int FROM audit_reports WHERE audit_id=a.id) AS final_reports
           FROM audits a WHERE a.id=$1::uuid`,
          [auditId],
        );
        expect(persisted[0]).toEqual({
          audit_status: 'completed',
          session_count: 1,
          express_sessions: 0,
          full_pages: 2,
          provisional_reports: 0,
          final_reports: 1,
        });
      } finally {
        await database.unsafe('DELETE FROM projects WHERE domain=$1', [domain]);
        await database.end();
      }
    },
  );
});
