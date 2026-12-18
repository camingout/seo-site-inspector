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

/**
 * Replays the append-only persistence envelopes into the canonical resumable
 * crawler state. The initial envelope is mandatory; batch deltas are idempotent
 * by requested URL and normalized queue URL, so recovery can safely replay a
 * batch whose transaction outcome was uncertain to the caller.
 */
export function restoreCrawlSessionState(
  outputs: readonly CrawlPersistenceOutput[],
): CrawlSessionState {
  const initial = outputs[0];
  if (!initial || initial.kind !== 'initialization') {
    throw new Error('Crawl persistence history must begin with initialization');
  }
  if (initial.state.version !== 1 || initial.state.queueSnapshot.version !== 1) {
    throw new Error('Unsupported crawl persistence state version');
  }

  let state: CrawlSessionState = {
    ...initial.state,
    pages: initial.state.pages.map((page) => ({ ...page })),
    queueSnapshot: {
      version: 1,
      items: initial.state.queueSnapshot.items.map((item) => ({
        ...item,
        sources: [...item.sources],
      })),
    },
  };

  for (const output of outputs.slice(1)) {
    if (output.kind !== 'batch') {
      throw new Error('Crawl persistence initialization may appear only once');
    }

    const pages = new Map(state.pages.map((page) => [page.requestedUrl, page]));
    for (const page of output.processedPages) {
      pages.set(page.requestedUrl, { ...page });
    }

    const queueItems = new Map(state.queueSnapshot.items.map((item) => [
      item.url,
      { ...item, sources: [...item.sources] },
    ]));
    for (const item of output.changedQueueItems) {
      queueItems.set(item.url, { ...item, sources: [...item.sources] });
    }
    for (const discovery of output.newDiscoverySources) {
      const item = queueItems.get(discovery.url);
      if (!item) {
        throw new Error('Discovery source references a URL missing from the persisted queue delta');
      }
      if (!item.sources.includes(discovery.source)) item.sources.push(discovery.source);
    }

    state = {
      ...state,
      pages: [...pages.values()].sort((a, b) =>
        a.depth - b.depth || a.requestedUrl.localeCompare(b.requestedUrl),
      ),
      queueSnapshot: {
        version: 1,
        items: [...queueItems.values()],
      },
    };
  }

  return state;
}
