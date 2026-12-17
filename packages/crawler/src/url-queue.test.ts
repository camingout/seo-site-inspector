import { describe, expect, it } from 'vitest';
import { UrlQueue } from './url-queue.js';

describe('UrlQueue', () => {
  it('deduplicates URLs and retains discovery sources', () => {
    const queue = new UrlQueue();
    queue.enqueue('https://example.com/a', 2, 'sitemap');
    queue.enqueue('https://example.com/a', 1, 'internal_link');
    expect(queue.get('https://example.com/a')).toMatchObject({
      depth: 1, status: 'queued', sources: ['sitemap', 'internal_link'],
    });
    expect(queue.list()).toHaveLength(1);
  });

  it('enforces depth and page limits with explicit skip reasons', () => {
    const queue = new UrlQueue({ maxPages: 1, maxDepth: 2 });
    expect(queue.enqueue('https://example.com/deep', 3).skipReason).toBe('Maximum crawl depth reached');
    expect(queue.enqueue('https://example.com/one').status).toBe('queued');
    expect(queue.enqueue('https://example.com/two').skipReason).toBe('Maximum page count reached');
  });

  it('enforces legal processing transitions and records attempts', () => {
    const queue = new UrlQueue();
    queue.enqueue('https://example.com/');
    expect(queue.claim()).toMatchObject({ status: 'processing', attempts: 1 });
    expect(queue.complete('https://example.com/').status).toBe('completed');
    expect(() => queue.complete('https://example.com/')).toThrow();
  });

  it('supports failure and explicit retry', () => {
    const queue = new UrlQueue();
    queue.enqueue('https://example.com/');
    queue.claim();
    expect(queue.fail('https://example.com/', 'timeout')).toMatchObject({
      status: 'failed', failureReason: 'timeout',
    });
    expect(queue.retry('https://example.com/').status).toBe('queued');
  });

  it('recovers processing items from a persisted snapshot', () => {
    const queue = new UrlQueue();
    queue.enqueue('https://example.com/');
    queue.claim();
    const restored = new UrlQueue({}, queue.snapshot());
    expect(restored.recoverInterrupted()).toBe(1);
    expect(restored.claim()).toMatchObject({ status: 'processing', attempts: 2 });
  });

  it('does not expose mutable internal source arrays', () => {
    const queue = new UrlQueue();
    const item = queue.enqueue('https://example.com/', 0, 'start_url');
    item.sources.push('tampered');
    expect(queue.get('https://example.com/')?.sources).toEqual(['start_url']);
  });

  it('rejects malformed snapshots', () => {
    expect(() => new UrlQueue({}, { version: 1, items: [{ url: '', depth: -1 } as never] })).toThrow();
  });
});
