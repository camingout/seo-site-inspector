import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPostgresClient, PostgresProRouteAnalysisRepository } from '@seo-inspector/database';
import type {
  ProFetchedRoutePage,
  ProGraphNode,
  ProRouteAnalysisResult,
  ProRouteGraphCheckpoint,
} from '@seo-inspector/pro-analysis';

const mocks = vi.hoisted(() => ({
  runSiteProRouteAnalysis: vi.fn(),
}));

vi.mock('@/lib/pro-preflight', () => ({
  runSiteProRouteAnalysis: mocks.runSiteProRouteAnalysis,
}));

import { executeProRouteWorkerOnce } from './pro-route-worker.js';

const client = process.env.DATABASE_URL ? createPostgresClient() : null;
const repository = client ? new PostgresProRouteAnalysisRepository(client) : null;

// prettier-ignore
function makeSliceResult(
  submittedUrl: string,
  primaryOrigin: string,
  resumable: boolean,
): ProRouteAnalysisResult {
  const terminalPage: ProFetchedRoutePage = {
    requestedUrl: submittedUrl,
    finalUrl: submittedUrl,
    status: 200,
    contentType: 'text/html; charset=utf-8',
    pageFacts: { sourceUrl: submittedUrl, title: 'Worker integration fixture' },
    pageAnalysis: {
      context: {
        url: submittedUrl,
        page: {
          title: 'Worker integration fixture',
          metaDescription: null,
          canonical: submittedUrl,
          metaRobots: null,
          htmlLang: 'uk',
          hreflang: [],
          headings: [],
          images: [],
          diagnostics: {
            duplicateTitleElements: 0,
            duplicateMetaDescriptions: 0,
            duplicateCanonicals: 0,
            duplicateH1: 0,
          },
        },
      },
      checkResults: [],
    },
    internalLinks: [],
    indexable: true,
    robotsAllowed: true,
    robotsStatus: 'not_found',
    robotsHttpStatus: 404,
    robotsMatchedRule: null,
    canonicalUrl: submittedUrl,
    redirectChain: [],
    failureReason: null,
  };
  const terminalNode: ProGraphNode = {
    url: submittedUrl,
    kind: 'terminal',
    requestedUrl: submittedUrl,
    finalUrl: submittedUrl,
    status: 200,
    contentType: 'text/html',
    title: 'Worker integration fixture',
    htmlLang: 'uk',
    indexable: true,
    robotsAllowed: true,
    robotsStatus: 'not_found',
    robotsHttpStatus: 404,
    robotsMatchedRule: null,
    canonicalUrl: submittedUrl,
    fetchState: 'verified',
    failureReason: null,
    redirectChain: [],
  };
  const checkpoint: ProRouteGraphCheckpoint = {
    version: 2,
    primaryOrigin,
    requestedTerminalUrl: submittedUrl,
    terminalUrl: submittedUrl,
    nodes: [terminalNode],
    edges: [],
    findings: [],
    queue: resumable
      ? [
          {
            url: primaryOrigin + '/catalog',
            kind: 'parent',
            from: submittedUrl,
            relation: 'breadcrumb_parent',
            source: 'breadcrumb',
            depth: 1,
          },
        ]
      : [],
    fetchedUrls: [submittedUrl],
    fetchedPages: [terminalPage],
    failedPages: 0,
    skippedDuplicates: 0,
    languagePages: 0,
    stopReasons: [],
    resumable,
  };

  return {
    preflight: {
      ok: true,
      submittedUrl,
      derivedRoot: primaryOrigin + '/',
      rootVariants: [],
      primaryOrigin,
      normalizedTerminalUrl: submittedUrl,
      terminalStatus: 200,
      terminalRedirectChain: [],
      finalTerminalUrl: submittedUrl,
      terminalPage,
    },
    graph: {
      primaryOrigin,
      requestedTerminalUrl: submittedUrl,
      terminalUrl: submittedUrl,
      nodes: [terminalNode],
      edges: [],
      findings: [],
      limits: { maxPages: 100, maxLanguagePages: 30, maxDurationMs: 60_000 },
      stats: {
        fetchedPages: 1,
        failedPages: 0,
        skippedDuplicates: 0,
        truncated: resumable,
      },
      stopReasons: resumable ? ['Execution time budget reached'] : [],
      checkpoint,
    },
  };
}

describe.skipIf(!repository)('Pro route worker PostgreSQL integration', () => {
  beforeEach(() => {
    mocks.runSiteProRouteAnalysis.mockReset();
  });

  afterAll(async () => {
    if (client) await client.end();
  });

  // prettier-ignore
  it(
    'persists a partial slice, resumes it in the next worker run and completes the report',
    async () => {
      const id = randomUUID();
      const domain = id + '.example';
      const submittedUrl = 'https://' + domain + '/product';
      const primaryOrigin = 'https://' + domain;
      const partialResult = makeSliceResult(submittedUrl, primaryOrigin, true);
      const completedResult = makeSliceResult(submittedUrl, primaryOrigin, false);

      mocks.runSiteProRouteAnalysis
        .mockResolvedValueOnce(partialResult)
        .mockResolvedValueOnce(completedResult);

      try {
        await repository!.create({
          id,
          submittedUrl,
          engineVersion: 'worker-integration-test',
        });

        const firstSlice = await executeProRouteWorkerOnce(client!, 'integration-slice-1', 60_000);
        expect(firstSlice).toMatchObject({
          status: 'checkpoint_saved',
          analysisId: id,
          analysisStatus: 'queued',
          attempts: 1,
        });

        const queued = await repository!.get(id);
        expect(queued).toMatchObject({
          id,
          status: 'queued',
          report: { status: 'partial' },
        });
        expect(queued?.checkpoint).toBeNull();

        const secondSlice = await executeProRouteWorkerOnce(client!, 'integration-slice-2', 60_000);
        expect(secondSlice).toMatchObject({
          status: 'completed',
          analysisId: id,
          analysisStatus: 'completed',
          attempts: 2,
        });
        expect(mocks.runSiteProRouteAnalysis).toHaveBeenNthCalledWith(
          2,
          submittedUrl,
          expect.objectContaining({
            checkpoint: expect.objectContaining({
              resumable: true,
              queue: [expect.objectContaining({ url: primaryOrigin + '/catalog' })],
            }),
          }),
        );

        const completed = await repository!.get(id);
        expect(completed).toMatchObject({
          id,
          status: 'completed',
          report: { status: 'completed' },
        });
        expect(completed?.checkpoint).toBeNull();
      } finally {
        if (client) {
          await client.unsafe('DELETE FROM projects WHERE domain=$1', [domain]);
        }
      }
    },
  );

  it('reports a terminal partial result when the resumable slice ceiling is reached', async () => {
    const id = randomUUID();
    const domain = id + '.example';
    const submittedUrl = 'https://' + domain + '/product';
    const primaryOrigin = 'https://' + domain;

    mocks.runSiteProRouteAnalysis.mockResolvedValueOnce(
      makeSliceResult(submittedUrl, primaryOrigin, true),
    );

    try {
      await repository!.create({
        id,
        submittedUrl,
        engineVersion: 'worker-slice-limit-test',
        maxAttempts: 1,
      });

      const result = await executeProRouteWorkerOnce(client!, 'integration-slice-limit', 60_000);

      expect(result).toMatchObject({
        status: 'completed',
        analysisId: id,
        analysisStatus: 'partial',
        attempts: 1,
      });
      expect(await repository!.get(id)).toMatchObject({
        id,
        status: 'partial',
        report: {
          status: 'partial',
          execution: {
            stopReasons: expect.arrayContaining([
              'Execution time budget reached',
              'Maximum worker slice limit reached',
            ]),
          },
        },
        checkpoint: null,
      });
      const events = await repository!.listEvents(id);
      expect(events.map((event) => event.event)).toContain('analysis_completed');
      expect(events.map((event) => event.event)).not.toContain('checkpoint_saved');
    } finally {
      if (client) {
        await client.unsafe('DELETE FROM projects WHERE domain=$1', [domain]);
      }
    }
  });

  it('records user cancellation without classifying it as a worker error or retrying it', async () => {
    const id = randomUUID();
    const domain = id + '.example';
    const submittedUrl = 'https://' + domain + '/product';
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    mocks.runSiteProRouteAnalysis.mockImplementationOnce(
      (_url: string, options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          markStarted();
          options.signal.addEventListener(
            'abort',
            () => reject(options.signal.reason ?? new Error('aborted')),
            { once: true },
          );
        }),
    );

    try {
      await repository!.create({
        id,
        submittedUrl,
        engineVersion: 'worker-cancellation-test',
      });
      const workerRun = executeProRouteWorkerOnce(client!, 'integration-cancel', 60_000);
      await started;
      expect(await repository!.cancel(id)).toBe(true);

      const result = await workerRun;
      expect(result).toMatchObject({
        status: 'cancelled',
        analysisId: id,
        analysisStatus: 'cancelled',
      });
      expect(await repository!.get(id)).toMatchObject({
        id,
        status: 'cancelled',
        checkpoint: null,
      });
      const events = await repository!.listEvents(id);
      expect(events.map((event) => event.event)).toContain('analysis_cancelled');
      expect(events.map((event) => event.event)).not.toContain('worker_error');
    } finally {
      if (client) await client.unsafe('DELETE FROM projects WHERE domain=$1', [domain]);
    }
  }, 15_000);
});
