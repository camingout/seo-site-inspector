import { randomUUID } from 'node:crypto';
import {
  initializeCrawl,
  processCrawlBatch,
  type CrawlBatchResult,
  type CrawlRunnerOptions,
  type CrawlSessionState,
  type HttpFetcherOptions,
  type HttpFetchResult,
} from '@seo-inspector/crawler';
import type { AuditJob, AuditJobRepository, AuditBatchHandler } from './job-types.js';
import {
  toCrawlBatchPersistenceOutput,
  toCrawlInitializationPersistenceOutput,
  type CrawlPersistenceOutput,
} from './crawl-persistence.js';

export interface CrawlBatchHandlerOptions {
  batchSize?: number;
  processBatch?: (
    state: CrawlSessionState,
    batchSize: number,
    fetchDocument?: (url: string, options: HttpFetcherOptions) => Promise<HttpFetchResult>,
    signal?: AbortSignal,
  ) => Promise<CrawlBatchResult>;
  fetchDocumentForAudit?: (auditId: string) =>
    (url: string, options: HttpFetcherOptions) => Promise<HttpFetchResult>;
}

/**
 * Adapts the crawler's resumable batch API to the generic lease-based job runner.
 * The complete next state is the continuation payload; only the delta is output.
 */
export function createCrawlBatchHandler(
  options: CrawlBatchHandlerOptions = {},
): AuditBatchHandler<CrawlSessionState, CrawlPersistenceOutput> {
  const batchSize = options.batchSize ?? 25;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1_000) {
    throw new RangeError('batchSize must be an integer between 1 and 1000');
  }
  const processBatch = options.processBatch ?? ((state, size, fetchDocument, signal) =>
    processCrawlBatch(state, size, fetchDocument, signal));

  return async ({ job, renewLease, signal }) => {
    await renewLease();
    const fetchDocument = options.fetchDocumentForAudit?.(job.auditId);
    const batch = fetchDocument
      ? await processBatch(job.payload, batchSize, fetchDocument, signal)
      : await processBatch(job.payload, batchSize, undefined, signal);
    return {
      done: !batch.hasMore,
      output: toCrawlBatchPersistenceOutput(batch),
      ...(batch.hasMore ? { nextPayload: batch.state } : {}),
    };
  };
}

export interface EnqueueCrawlSessionInput {
  auditId: string;
  crawlOptions: CrawlRunnerOptions;
  jobId?: string;
  createJobId?: () => string;
  maxAttempts?: number;
  availableAt?: string;
  createdAt?: string;
  initialize?: (options: CrawlRunnerOptions) => Promise<CrawlSessionState>;
}

export interface EnqueuedCrawlSession {
  job: AuditJob<CrawlSessionState>;
  state: CrawlSessionState;
}

/**
 * Runs one-time robots/sitemap initialization and atomically enqueues batch 1
 * together with the initialization envelope. Workers can then resume from the
 * serialized session payload without repeating discovery.
 */
export async function enqueueCrawlSession(
  repository: AuditJobRepository<CrawlSessionState, CrawlPersistenceOutput>,
  input: EnqueueCrawlSessionInput,
): Promise<EnqueuedCrawlSession> {
  if (!input.auditId.trim()) throw new TypeError('auditId must be non-empty');
  const initialize = input.initialize ?? ((crawlOptions) => initializeCrawl(crawlOptions));
  const initializedState = await initialize(input.crawlOptions);
  // A cancellation that races with successful initialization must still prevent
  // batch 1 from being persisted.
  input.crawlOptions.signal?.throwIfAborted();
  const job = await repository.enqueue({
    id: input.jobId ?? (input.createJobId ?? randomUUID)(),
    auditId: input.auditId,
    payload: initializedState,
    ...(input.maxAttempts !== undefined ? { maxAttempts: input.maxAttempts } : {}),
    ...(input.availableAt !== undefined ? { availableAt: input.availableAt } : {}),
    ...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
    initialOutput: toCrawlInitializationPersistenceOutput(initializedState),
  });

  // An idempotent repository may return batch 1 created by an earlier request.
  // Its payload is the authoritative persisted state; never return a fresh,
  // potentially different initialization snapshot alongside that existing job.
  return { job, state: job.payload };
}
