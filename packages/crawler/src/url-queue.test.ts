import { describe, expect, it, vi } from 'vitest';
import { UrlQueue } from './url-queue.js';
import { TEMPLATE_AUDIT_UNSELECTED_REASON } from './template-audit.js';

describe('UrlQueue', () => {
  it('promotes an unselected sitemap URL when it is a canonical or hreflang target', () => {
    const queue = new UrlQueue({ maxPages: 10, maxDepth: 2 });
    const url = 'https://example.com/uk/page';
    queue.enqueue(url, 0, 'sitemap');
    queue.skip(url, TEMPLATE_AUDIT_UNSELECTED_REASON);
    expect(queue.enqueue(url, 1, 'internal_link').status).toBe('queued');
  });


  it('promotes deferred sitemap inventory without inventing an internal-link source', () => {
    const queue = new UrlQueue({ maxPages: 2, maxDepth: 2 });
    const url = 'https://example.com/deferred';
    queue.enqueue(url, 0, 'sitemap');
    queue.skip(url, TEMPLATE_AUDIT_UNSELECTED_REASON);

    expect(queue.promote(url, TEMPLATE_AUDIT_UNSELECTED_REASON)).toMatchObject({
      status: 'queued',
      sources: ['sitemap'],
    });
    expect(queue.counts()).toMatchObject({ queued: 1, skipped: 0 });
  });

  it('does not promote a deferred URL beyond the full-audit page cap', () => {
    const queue = new UrlQueue({ maxPages: 1, maxDepth: 2 });
    queue.enqueue('https://example.com/selected', 0, 'sitemap');
    queue.enqueue('https://example.com/deferred', 0, 'sitemap');
    queue.skip('https://example.com/deferred', TEMPLATE_AUDIT_UNSELECTED_REASON);

    expect(queue.promote('https://example.com/deferred', TEMPLATE_AUDIT_UNSELECTED_REASON)).toMatchObject({
      status: 'skipped',
      skipReason: 'Maximum page count reached',
    });
  });

  it('deduplicates URLs and retains discovery sources', () => {
    const queue = new UrlQueue();
    queue.enqueue('https://example.com/a', 2, 'sitemap');
    queue.enqueue('https://example.com/a', 1, 'internal_link');
    expect(queue.get('https://example.com/a')).toMatchObject({
      depth: 1, status: 'queued', sources: ['sitemap', 'internal_link'],
    });
    expect(queue.list()).toHaveLength(1);
  });

  it('deduplicates normalized URL identities', () => {
    const queue = new UrlQueue();
    queue.enqueue('HTTPS://Example.com:443/a#section', 1, 'sitemap');
    queue.enqueue('https://example.com/a', 0, 'internal_link');
    expect(queue.list()).toHaveLength(1);
    expect(queue.get('https://EXAMPLE.com/a#other')).toMatchObject({
      url: 'https://example.com/a', depth: 0, status: 'queued',
      sources: ['sitemap', 'internal_link'],
    });
  });

  it('keeps query strings with different parameter order as distinct URLs', () => {
    const queue = new UrlQueue();
    queue.enqueue('https://example.com/search?sort=price&filter=blue', 1, 'sitemap');
    queue.enqueue('https://example.com/search?filter=blue&sort=price', 1, 'internal_link');
    expect(queue.list()).toHaveLength(2);
  });

  it('reactivates a depth-skipped URL when a shallower discovery arrives', () => {
    const queue = new UrlQueue({ maxDepth: 1 });
    expect(queue.enqueue('https://example.com/deep', 3).status).toBe('skipped');
    expect(queue.enqueue('https://example.com/deep', 1, 'internal_link')).toMatchObject({
      status: 'queued', depth: 1,
    });
  });

  it('keeps failed attempts within the page cap while allowing a retry of the same URL', () => {
    const queue = new UrlQueue({ maxPages: 1 });
    queue.enqueue('https://example.com/a');
    queue.claim();
    queue.fail('https://example.com/a', 'temporary');

    expect(queue.enqueue('https://example.com/b')).toMatchObject({
      status: 'skipped', skipReason: 'Maximum page count reached',
    });
    expect(queue.retry('https://example.com/a')).toMatchObject({
      status: 'queued',
    });
    queue.claim();
    queue.fail('https://example.com/a', 'still unavailable');

    expect(queue.enqueue('https://example.com/c')).toMatchObject({
      status: 'skipped', skipReason: 'Maximum page count reached',
    });
    expect(queue.counts()).toMatchObject({ failed: 1, queued: 0, skipped: 2 });
  });

  it('removes stale overflow samples when a previously rejected URL is later admitted', () => {
    const queue = new UrlQueue({ maxDepth: 1 });

    queue.enqueue('https://example.com/deep', 2, 'internal_link');
    queue.enqueue('https://example.com/deep', 3, 'internal_link');
    expect(queue.snapshot()).toMatchObject({
      overflowInternalLinkCount: 2,
      overflowInternalLinkSamples: [{
        url: 'https://example.com/deep',
        reason: 'Maximum crawl depth reached',
      }],
    });

    expect(queue.enqueue('https://example.com/deep', 1, 'internal_link')).toMatchObject({
      status: 'queued',
      depth: 1,
    });
    expect(queue.snapshot()).toMatchObject({
      overflowInternalLinkCount: 2,
      overflowInternalLinkSamples: [],
    });
  });

  it('removes page-cap overflow samples when capacity becomes available', () => {
    const queue = new UrlQueue({ maxPages: 1 });
    queue.enqueue('https://example.com/root');
    queue.enqueue('https://example.com/target', 1, 'internal_link');

    expect(queue.snapshot()).toMatchObject({
      overflowInternalLinkCount: 1,
      overflowInternalLinkSamples: [{
        url: 'https://example.com/target',
        reason: 'Maximum page count reached',
      }],
    });

    queue.skip('https://example.com/root', 'Blocked by robots.txt rule: /');
    expect(queue.enqueue('https://example.com/target', 1, 'internal_link')).toMatchObject({
      status: 'queued',
      depth: 1,
    });
    expect(queue.snapshot()).toMatchObject({
      overflowInternalLinkCount: 1,
      overflowInternalLinkSamples: [],
    });
  });

  it('cleans stale overflow samples when restoring a snapshot with an admitted URL', () => {
    const restored = new UrlQueue({}, {
      version: 1,
      overflowInternalLinkCount: 1,
      overflowInternalLinkSamples: [{
        url: 'https://example.com/already-queued',
        depth: 2,
        reason: 'Maximum crawl depth reached',
      }],
      items: [{
        url: 'https://example.com/already-queued',
        depth: 1,
        status: 'queued',
        sources: ['internal_link'],
        discoveredAt: 1,
        updatedAt: 1,
        attempts: 0,
      }],
    });

    expect(restored.snapshot()).toMatchObject({
      overflowInternalLinkCount: 1,
      overflowInternalLinkSamples: [],
    });
  });

  it('bounds internal-link overflow records while retaining counts and samples in snapshots', () => {
    const queue = new UrlQueue({ maxPages: 1 });
    queue.enqueue('https://example.com/');
    for (let index = 0; index < 2_000; index += 1) {
      queue.enqueue(`https://example.com/category?filter=${index}`, 1, 'internal_link');
    }
    expect(queue.list()).toHaveLength(1);
    expect(queue.counts()).toMatchObject({ completed: 0, queued: 1, skipped: 0 });
    const snapshot = queue.snapshot();
    expect(snapshot.overflowInternalLinkCount).toBe(2_000);
    expect(snapshot.overflowInternalLinkSamples).toHaveLength(100);
    const restored = new UrlQueue({ maxPages: 1 }, snapshot);
    expect(restored.counts().skipped).toBe(0);
    expect(restored.snapshot().overflowInternalLinkSamples).toHaveLength(100);
  });

  it('rejects invalid queue limits and empty reasons', () => {
    expect(() => new UrlQueue({ maxPages: Number.NaN })).toThrow();
    const queue = new UrlQueue();
    queue.enqueue('https://example.com/');
    queue.claim();
    expect(() => queue.fail('https://example.com/', '  ')).toThrow();
  });

  it('maintains page capacity in constant-time across queue state changes', () => {
    const queue = new UrlQueue({ maxPages: 2 });
    queue.enqueue('https://example.com/a');
    queue.enqueue('https://example.com/b');
    expect(queue.enqueue('https://example.com/c').status).toBe('skipped');

    queue.skip('https://example.com/a', 'excluded by policy');
    expect(queue.enqueue('https://example.com/c').status).toBe('queued');

    queue.claimBatch(2);
    queue.fail('https://example.com/b', 'temporary');
    queue.skip('https://example.com/b', 'excluded after failure');
    expect(queue.enqueue('https://example.com/d').status).toBe('queued');

    const restored = new UrlQueue({ maxPages: 2 }, queue.snapshot());
    expect(restored.enqueue('https://example.com/e').status).toBe('skipped');
  });

  it('releases page capacity when a claimed URL is skipped by a late robots-policy check', () => {
    const queue = new UrlQueue({ maxPages: 1 });
    queue.enqueue('https://example.com/a');
    queue.claim();

    expect(queue.skip('https://example.com/a', 'Blocked by robots.txt rule: /private')).toMatchObject({
      status: 'skipped',
      skipReason: 'Blocked by robots.txt rule: /private',
    });
    expect(queue.enqueue('https://example.com/b')).toMatchObject({ status: 'queued' });
    expect(queue.counts()).toMatchObject({ skipped: 1, queued: 1, processing: 0 });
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

  it('claims a bounded batch in deterministic breadth-first order', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const queue = new UrlQueue();
    queue.enqueue('https://example.com/deep', 2, 'sitemap');
    queue.enqueue('https://example.com/b', 1, 'internal_link');
    queue.enqueue('https://example.com/a', 1, 'internal_link');
    queue.enqueue('https://example.com/root', 0, 'start_url');

    const firstBatch = queue.claimBatch(2);
    expect(firstBatch.map((item) => item.url)).toEqual([
      'https://example.com/root',
    ]);
    expect(firstBatch.every((item) => item.status === 'processing')).toBe(true);
    expect(queue.counts()).toMatchObject({ processing: 1, queued: 3 });

    queue.complete('https://example.com/root');
    const secondBatch = queue.claimBatch(10);
    expect(secondBatch.map((item) => item.url)).toEqual([
      'https://example.com/a',
      'https://example.com/b',
    ]);
    expect(queue.counts()).toMatchObject({ completed: 1, processing: 2, queued: 1 });
    expect(queue.claimBatch(1)).toHaveLength(0);

    queue.complete('https://example.com/a');
    expect(queue.claimBatch(1)).toHaveLength(0);
    queue.complete('https://example.com/b');
    expect(queue.claimBatch(1).map((item) => item.url)).toEqual([
      'https://example.com/deep',
    ]);
    vi.useRealTimers();
  });

  it('does not claim deeper URLs while a shallower frontier remains queued', () => {
    const queue = new UrlQueue();
    queue.enqueue('https://example.com/deep', 2, 'internal_link');
    queue.enqueue('https://example.com/shallow-a', 1, 'internal_link');
    queue.enqueue('https://example.com/shallow-b', 1, 'internal_link');

    expect(queue.claimBatch(10).map((item) => item.url)).toEqual([
      'https://example.com/shallow-a',
      'https://example.com/shallow-b',
    ]);
    expect(queue.get('https://example.com/deep')).toMatchObject({ status: 'queued', depth: 2 });
  });

  it('rejects invalid batch claim limits', () => {
    const queue = new UrlQueue();
    expect(() => queue.claimBatch(0)).toThrow();
    expect(() => queue.claimBatch(1.5)).toThrow();
    expect(() => queue.claimBatch(1_001)).toThrow();
  });

  it('recovers processing items from a persisted snapshot', () => {
    const queue = new UrlQueue();
    queue.enqueue('https://example.com/');
    queue.claim();
    const restored = new UrlQueue({}, queue.snapshot());
    expect(restored.recoverInterrupted()).toBe(1);
    expect(restored.claim()).toMatchObject({ status: 'processing', attempts: 2 });
  });

  it('re-applies page and depth limits when recovering multiple discovered items', () => {
    const restored = new UrlQueue({ maxPages: 1, maxDepth: 1 }, {
      version: 1,
      items: [
        {
          url: 'https://example.com/first',
          depth: 0,
          status: 'discovered',
          sources: ['internal_link'],
          discoveredAt: 1,
          updatedAt: 1,
          attempts: 0,
        },
        {
          url: 'https://example.com/second',
          depth: 0,
          status: 'discovered',
          sources: ['sitemap'],
          discoveredAt: 2,
          updatedAt: 2,
          attempts: 0,
        },
        {
          url: 'https://example.com/deep',
          depth: 2,
          status: 'discovered',
          sources: ['sitemap'],
          discoveredAt: 3,
          updatedAt: 3,
          attempts: 0,
        },
      ],
    });

    expect(restored.recoverInterrupted()).toBe(3);
    expect(restored.get('https://example.com/first')).toMatchObject({ status: 'queued' });
    expect(restored.get('https://example.com/second')).toMatchObject({
      status: 'skipped',
      skipReason: 'Maximum page count reached',
    });
    expect(restored.get('https://example.com/deep')).toMatchObject({
      status: 'skipped',
      skipReason: 'Maximum crawl depth reached',
    });
    expect(restored.counts()).toMatchObject({ queued: 1, skipped: 2, discovered: 0 });
  });

  it('re-admits discovered items from a persisted snapshot', () => {
    const restored = new UrlQueue({}, {
      version: 1,
      items: [{
        url: 'https://example.com/discovered',
        depth: 1,
        status: 'discovered',
        sources: ['internal_link', 'sitemap'],
        discoveredAt: 1,
        updatedAt: 1,
        attempts: 0,
      }],
    });

    expect(restored.recoverInterrupted()).toBe(1);
    expect(restored.get('https://example.com/discovered')).toMatchObject({
      status: 'queued',
      sources: ['internal_link', 'sitemap'],
      attempts: 0,
    });
    expect(restored.claim()).toMatchObject({ status: 'processing', attempts: 1 });
  });

  it('does not expose mutable internal source arrays', () => {
    const queue = new UrlQueue();
    const item = queue.enqueue('https://example.com/', 0, 'start_url');
    item.sources.push('tampered');
    expect(queue.get('https://example.com/')?.sources).toEqual(['start_url']);
  });


  it('does not mutate a processing item when failure reason validation fails', () => {
    const queue = new UrlQueue();
    queue.enqueue('https://example.com/');
    queue.claim();

    expect(() => queue.fail('https://example.com/', '  ')).toThrow();
    expect(queue.get('https://example.com/')).toMatchObject({
      status: 'processing',
      attempts: 1,
    });
    expect(queue.counts()).toMatchObject({ processing: 1, failed: 0 });
  });

  it('keeps failure and skip reasons mutually exclusive', () => {
    const queue = new UrlQueue();
    queue.enqueue('https://example.com/failed');
    queue.claim();
    queue.fail('https://example.com/failed', 'timeout');
    queue.skip('https://example.com/failed', 'manually excluded');

    expect(queue.get('https://example.com/failed')).toMatchObject({
      status: 'skipped',
      skipReason: 'manually excluded',
    });
    expect(queue.get('https://example.com/failed')?.failureReason).toBeUndefined();
  });

  it('rejects snapshots with reasons inconsistent with item status', () => {
    const base = {
      url: 'https://example.com/',
      depth: 0,
      status: 'queued' as const,
      sources: ['start_url'],
      discoveredAt: 1,
      updatedAt: 1,
      attempts: 0,
    };

    expect(() => new UrlQueue({}, {
      version: 1,
      items: [{ ...base, skipReason: 'blocked' }],
    })).toThrow('Invalid URL queue snapshot item');

    expect(() => new UrlQueue({}, {
      version: 1,
      items: [{ ...base, failureReason: 'timeout' }],
    })).toThrow('Invalid URL queue snapshot item');

    expect(() => new UrlQueue({}, {
      version: 1,
      items: [{ ...base, status: 'failed', attempts: 1 }],
    })).toThrow('Invalid URL queue snapshot item');

    expect(() => new UrlQueue({}, {
      version: 1,
      items: [{ ...base, status: 'processing', attempts: 0 }],
    })).toThrow('Invalid URL queue snapshot item');
  });

  it('rejects snapshots whose pending work exceeds the configured crawl depth', () => {
    const base = {
      url: 'https://example.com/deep',
      depth: 2,
      sources: ['sitemap'],
      discoveredAt: 1,
      updatedAt: 1,
      attempts: 0,
    };

    expect(() => new UrlQueue({ maxDepth: 1 }, {
      version: 1,
      items: [{ ...base, status: 'queued' }],
    })).toThrow('Invalid URL queue snapshot item');

    expect(() => new UrlQueue({ maxDepth: 1 }, {
      version: 1,
      items: [{ ...base, status: 'processing', attempts: 1 }],
    })).toThrow('Invalid URL queue snapshot item');
  });

  it('rejects malformed snapshots', () => {
    expect(() => new UrlQueue({}, { version: 1, items: [{ url: '', depth: -1 } as never] })).toThrow();
  });
});
