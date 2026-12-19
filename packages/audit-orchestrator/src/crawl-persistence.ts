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
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isQueueItem(value: unknown): value is CrawlSessionState['queueSnapshot']['items'][number] {
  return isRecord(value) &&
    typeof value.url === 'string' &&
    Array.isArray(value.sources) &&
    value.sources.every((source) => typeof source === 'string');
}

function isCrawledPage(value: unknown): value is CrawlSessionState['pages'][number] {
  return isRecord(value) && typeof value.requestedUrl === 'string';
}

/**
 * Replays append-only persistence envelopes into the canonical resumable state.
 * JSONB is runtime data, so validate its envelope before applying any deltas.
 */
export function restoreCrawlSessionState(
  outputs: readonly CrawlPersistenceOutput[],
): CrawlSessionState {
  const initial: unknown = outputs[0];
  if (!isRecord(initial) || initial.kind !== 'initialization' || !isRecord(initial.state)) {
    throw new Error('Crawl persistence history must begin with initialization');
  }

  const initialState = initial.state;
  if (
    initialState.version !== 1 ||
    !isRecord(initialState.options) ||
    !isRecord(initialState.queueSnapshot) ||
    initialState.queueSnapshot.version !== 1 ||
    !Array.isArray(initialState.pages) ||
    !initialState.pages.every(isCrawledPage) ||
    !Array.isArray(initialState.queueSnapshot.items) ||
    !initialState.queueSnapshot.items.every(isQueueItem)
  ) {
    throw new Error('Invalid or unsupported crawl initialization state');
  }

  let state: CrawlSessionState = {
    ...(initialState as unknown as CrawlSessionState),
    pages: initialState.pages.map((page) => ({ ...page })),
    queueSnapshot: {
      version: 1,
      items: initialState.queueSnapshot.items.map((item) => ({
        ...item,
        sources: [...item.sources],
      })),
    },
  };

  for (const rawOutput of outputs.slice(1) as readonly unknown[]) {
    if (!isRecord(rawOutput) || rawOutput.kind !== 'batch') {
      throw new Error('Crawl persistence initialization may appear only once');
    }
    if (
      !Array.isArray(rawOutput.processedPages) ||
      !rawOutput.processedPages.every(isCrawledPage) ||
      !Array.isArray(rawOutput.changedQueueItems) ||
      !rawOutput.changedQueueItems.every(isQueueItem) ||
      !Array.isArray(rawOutput.newDiscoverySources) ||
      !rawOutput.newDiscoverySources.every((discovery) =>
        isRecord(discovery) &&
        typeof discovery.url === 'string' &&
        (discovery.source === 'start_url' ||
          discovery.source === 'sitemap' ||
          discovery.source === 'internal_link'),
      )
    ) {
      throw new Error('Invalid crawl batch persistence envelope');
    }
    const output = rawOutput as unknown as CrawlBatchPersistenceOutput;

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
