import { describe, expect, it } from 'vitest';
import type { CrawlBatchResult, CrawlSessionState } from '@seo-inspector/crawler';
import {
  toCrawlBatchPersistenceOutput,
  toCrawlInitializationPersistenceOutput,
} from './crawl-persistence.js';

describe('crawl persistence envelopes', () => {
  it('keeps robots, sitemap, and seed queue state together for initial enqueue', () => {
    const state = {
      version: 1,
      options: { startUrl: 'https://example.com/' },
      robots: { status: 'available' },
      sitemap: { entries: [{ loc: 'https://example.com/page' }] },
      pages: [],
      queueSnapshot: {
        items: [{
          url: 'https://example.com/',
          depth: 0,
          status: 'queued',
          sources: ['start_url', 'sitemap'],
        }],
      },
      crawlBlockedReason: null,
    } as unknown as CrawlSessionState;

    expect(toCrawlInitializationPersistenceOutput(state)).toEqual({
      kind: 'initialization',
      state,
    });
  });

  it('persists only the current batch delta and retains page link evidence', () => {
    const batch = {
      state: {} as CrawlSessionState,
      processedPages: [{
        requestedUrl: 'https://example.com/',
        parsed: { links: [{ resolvedUrl: 'https://example.com/about' }] },
      }],
      changedQueueItems: [{
        url: 'https://example.com/about',
        depth: 1,
        status: 'queued',
        sources: ['internal_link'],
      }],
      newDiscoverySources: [{
        url: 'https://example.com/about',
        source: 'internal_link',
      }],
      processed: 1,
      hasMore: true,
    } as unknown as CrawlBatchResult;

    expect(toCrawlBatchPersistenceOutput(batch)).toEqual({
      kind: 'batch',
      processedPages: batch.processedPages,
      changedQueueItems: batch.changedQueueItems,
      newDiscoverySources: batch.newDiscoverySources,
    });
    expect(toCrawlBatchPersistenceOutput(batch)).not.toHaveProperty('state');
  });
});
