import { describe, expect, it, vi } from 'vitest';
import type { CrawlSessionState } from '@seo-inspector/crawler';
import type { PostgresCrawlSessionRepository } from '@seo-inspector/database';
import { createPostgresCrawlSessionJobRepositories, PostgresCrawlSessionJobRepository } from './postgres-crawl-session-job-repository.js';

const initialState = {
  version: 1,
  options: {
    startUrl: 'https://example.com/',
    mode: 'combined',
    includeSubdomains: false,
    maxPages: 500,
    concurrency: 3,
    timeoutMs: 15_000,
    maxHtmlBytes: 5 * 1024 * 1024,
    maxDepth: 10,
    maxRedirects: 5,
    userAgent: 'SEO-Site-Inspector',
  },
  robots: { status: 'available' },
  sitemap: null,
  pages: [],
  queueSnapshot: {
    version: 1,
    items: [{
      url: 'https://example.com/',
      depth: 0,
      status: 'queued',
      sources: ['start_url'],
      discoveredAt: 1,
      updatedAt: 1,
      attempts: 0,
    }],
  },
  crawlBlockedReason: null,
} as unknown as CrawlSessionState;

describe('PostgresCrawlSessionJobRepository recovery', () => {
  it('exposes output history and restores the durable crawler state', async () => {
    const history = [{ kind: 'initialization', state: initialState }];
    const sessions = {
      getOutputHistory: vi.fn(async () => history),
    } as unknown as PostgresCrawlSessionRepository;
    const repository = new PostgresCrawlSessionJobRepository(sessions, 'express');

    await expect(repository.getOutputHistory('session-express')).resolves.toEqual(history);
    await expect(repository.restoreState('session-express')).resolves.toMatchObject({
      options: { startUrl: 'https://example.com/' },
      queueSnapshot: { items: [{ url: 'https://example.com/', status: 'queued' }] },
    });
    expect(sessions.getOutputHistory).toHaveBeenCalledTimes(2);
    expect(sessions.getOutputHistory).toHaveBeenCalledWith('session-express');
  });

  it('rejects a history without the initialization envelope', async () => {
    const sessions = {
      getOutputHistory: vi.fn(async () => []),
    } as unknown as PostgresCrawlSessionRepository;
    const repository = new PostgresCrawlSessionJobRepository(sessions, 'full');

    await expect(repository.restoreState('session-full')).rejects.toThrow(
      'Crawl persistence history must begin with initialization',
    );
  });
});


describe('createPostgresCrawlSessionJobRepositories', () => {
  it('creates separate Express and Full queue adapters over one session store', () => {
    const sessions = {} as PostgresCrawlSessionRepository;
    const queues = createPostgresCrawlSessionJobRepositories(sessions);

    expect(queues.express).toBeInstanceOf(PostgresCrawlSessionJobRepository);
    expect(queues.full).toBeInstanceOf(PostgresCrawlSessionJobRepository);
    expect(queues.express).not.toBe(queues.full);
    expect((queues.express as unknown as { kind: string }).kind).toBe('express');
    expect((queues.full as unknown as { kind: string }).kind).toBe('full');
  });
});
