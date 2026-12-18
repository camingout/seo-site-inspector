import type { CrawlBatchResult, CrawlSessionState } from '@seo-inspector/crawler';

/**
 * Initialization facts committed with the first queued job. The queue snapshot
 * contains the seed URLs and their complete initial discovery-source set.
 */
export interface CrawlInitializationPersistenceOutput {
  kind: 'initialization';
  state: CrawlSessionState;
}

/**
 * Only the durable delta from one processCrawlBatch invocation. Link observations
 * remain nested in processedPages[].parsed.links and are persisted with the page.
 */
export interface CrawlBatchPersistenceOutput {
  kind: 'batch';
  processedPages: CrawlBatchResult['processedPages'];
  changedQueueItems: CrawlBatchResult['changedQueueItems'];
  newDiscoverySources: CrawlBatchResult['newDiscoverySources'];
}

export type CrawlPersistenceOutput =
  | CrawlInitializationPersistenceOutput
  | CrawlBatchPersistenceOutput;

export function toCrawlInitializationPersistenceOutput(
  state: CrawlSessionState,
): CrawlInitializationPersistenceOutput {
  return { kind: 'initialization', state };
}

export function toCrawlBatchPersistenceOutput(
  batch: CrawlBatchResult,
): CrawlBatchPersistenceOutput {
  return {
    kind: 'batch',
    processedPages: batch.processedPages,
    changedQueueItems: batch.changedQueueItems,
    newDiscoverySources: batch.newDiscoverySources,
  };
}
