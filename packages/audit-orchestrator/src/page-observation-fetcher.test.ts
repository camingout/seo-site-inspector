import { describe, expect, it, vi } from 'vitest';
import type { HttpFetchResult, HttpFetcherOptions } from '@seo-inspector/crawler';
import type { PostgresPageObservationRepository } from '@seo-inspector/database';
import { createAuditScopedPageFetcher } from './page-observation-fetcher.js';

function response(url: string): HttpFetchResult {
  return {
    requestedUrl: url,
    finalUrl: url,
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'set-cookie': ['session=secret; HttpOnly'], 'x-robots-tag': 'noindex' },
    body: Buffer.from('<title>Cached</title>'),
    text: '<title>Cached</title>',
    redirectChain: [],
  };
}

const options: HttpFetcherOptions = {
  startUrl: 'https://example.com/',
  includeSubdomains: false,
  maxRedirects: 5,
  timeoutMs: 10_000,
  maxBytes: 1_000_000,
  userAgent: 'SEO-Site-Inspector/test',
  validateRedirect: async () => null,
};

describe('createAuditScopedPageFetcher', () => {
  it('fetches once and reuses the persisted HTTP response', async () => {
    let stored: Record<string, unknown> | null = null;
    let leaseToken: string | null = null;
    const repository = {
      claim: vi.fn(async (input: { leaseToken: string }) => {
        if (stored) return { action: 'reuse' as const, response: stored };
        if (leaseToken) return { action: 'wait' as const };
        leaseToken = input.leaseToken;
        return { action: 'fetch' as const, leaseToken: input.leaseToken, leaseExpiresAt: '2026-12-21T10:02:00.000Z' };
      }),
      complete: vi.fn(async (input: { response: Record<string, unknown> }) => {
        stored = input.response;
        return true;
      }),
      abandon: vi.fn(async () => true),
      renew: vi.fn(async () => true),
    } as unknown as Pick<PostgresPageObservationRepository, 'claim' | 'complete' | 'abandon' | 'renew'>;
    const fetchDocument = vi.fn(async (url: string) => response(url));
    const fetchPage = createAuditScopedPageFetcher({
      auditId: 'audit-cache-test',
      repository,
      fetchDocument,
    });

    const first = await fetchPage('https://example.com/page', options);
    const second = await fetchPage('https://example.com/page', options);

    expect(fetchDocument).toHaveBeenCalledOnce();
    expect(first.parsedPage?.title).toBe('Cached');
    expect(second.parsedPage?.title).toBe('Cached');
    expect(second.text).toBe('');
    expect(second.body.length).toBe(0);
    expect(stored).not.toHaveProperty('bodyBase64');
    expect(stored).not.toHaveProperty('text');
    const persisted = stored as Record<string, unknown> | null;
    expect(persisted?.['headers']).toEqual({ 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' });
    expect(JSON.stringify(persisted)).not.toContain('session=secret');
    expect(repository.complete).toHaveBeenCalledOnce();
    expect(repository.claim).toHaveBeenCalledTimes(2);
  });


  it('stops waiting for another page-observation lease when the batch is cancelled', async () => {
    const controller = new AbortController();
    const repository = {
      claim: vi.fn(async () => ({ action: 'wait' as const })),
      complete: vi.fn(),
      abandon: vi.fn(),
      renew: vi.fn(),
    } as unknown as Pick<PostgresPageObservationRepository, 'claim' | 'complete' | 'abandon' | 'renew'>;
    const fetchDocument = vi.fn(async (url: string) => response(url));
    const fetchPage = createAuditScopedPageFetcher({
      auditId: 'audit-cache-cancel-wait',
      repository,
      fetchDocument,
      waitPollMs: 1_000,
    });

    const pending = fetchPage('https://example.com/page', { ...options, signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort(new Error('Cancelled while waiting for page cache lease'));

    await expect(pending).rejects.toThrow('Cancelled while waiting for page cache lease');
    expect(repository.claim).toHaveBeenCalledOnce();
    expect(fetchDocument).not.toHaveBeenCalled();
    expect(repository.complete).not.toHaveBeenCalled();
  });

  it('does not persist a page observation if cancellation arrives after the HTTP response', async () => {
    const controller = new AbortController();
    const repository = {
      claim: vi.fn(async (input: { leaseToken: string }) => ({
        action: 'fetch' as const,
        leaseToken: input.leaseToken,
        leaseExpiresAt: '2026-12-21T10:02:00.000Z',
      })),
      complete: vi.fn(async () => true),
      abandon: vi.fn(async () => true),
      renew: vi.fn(async () => true),
    } as unknown as Pick<PostgresPageObservationRepository, 'claim' | 'complete' | 'abandon' | 'renew'>;
    const fetchDocument = vi.fn(async (url: string) => {
      controller.abort(new Error('Cancelled before cache commit'));
      return response(url);
    });
    const fetchPage = createAuditScopedPageFetcher({
      auditId: 'audit-cache-cancel-commit',
      repository,
      fetchDocument,
    });

    await expect(fetchPage('https://example.com/page', { ...options, signal: controller.signal }))
      .rejects.toThrow('Cancelled before cache commit');
    expect(repository.complete).not.toHaveBeenCalled();
    expect(repository.abandon).toHaveBeenCalledOnce();
  });

  it('does not cache robots or sitemap requests without the page redirect callback', async () => {
    const repository = {
      claim: vi.fn(),
      complete: vi.fn(),
      abandon: vi.fn(),
      renew: vi.fn(),
    } as unknown as Pick<PostgresPageObservationRepository, 'claim' | 'complete' | 'abandon' | 'renew'>;
    const fetchDocument = vi.fn(async (url: string) => response(url));
    const fetchPage = createAuditScopedPageFetcher({
      auditId: 'audit-cache-test',
      repository,
      fetchDocument,
    });

    await fetchPage('https://example.com/robots.txt', {
      startUrl: 'https://example.com/',
      userAgent: 'SEO-Site-Inspector/test',
    });

    expect(fetchDocument).toHaveBeenCalledOnce();
    expect(repository.claim).not.toHaveBeenCalled();
  });
});
