import { describe, expect, it, vi } from 'vitest';
import type { TransactionSql } from 'postgres';
import type { CrawlPersistenceOutput } from './crawl-persistence.js';
import { classifyLinkType, projectCrawlOutput } from './postgres-crawl-projector.js';

describe('classifyLinkType', () => {
  it('preserves known internal and external classifications', () => {
    expect(classifyLinkType(true)).toBe('internal');
    expect(classifyLinkType(false)).toBe('external');
  });

  it('does not treat unresolved targets as external', () => {
    expect(classifyLinkType(null)).toBe('unknown');
  });
});

describe('projectCrawlOutput', () => {
  async function projectPageResult(page: {
    requestedUrl: string;
    status: number | null;
    error: string | null;
  }) {
    const statements: Array<{ query: string; parameters: unknown[] }> = [];
    const unsafe = vi.fn(async (query: string, parameters: unknown[] = []) => {
      statements.push({ query, parameters });
      return query.includes('RETURNING id')
        ? [{ id: '00000000-0000-0000-0000-000000000001' }]
        : [];
    });
    const tx = { unsafe } as unknown as TransactionSql;
    const output = {
      kind: 'batch',
      processedPages: [{
        ...page,
        finalUrl: null,
        depth: 0,
        contentType: null,
        redirectChain: [],
        parsed: null,
        skipReason: null,
      }],
      changedQueueItems: [],
      newDiscoverySources: [],
      robots: { status: 'not_found', parsed: null, content: null, error: null },
      userAgent: 'SEO-Site-Inspector/1.0',
    } as unknown as CrawlPersistenceOutput;

    await projectCrawlOutput(
      tx,
      '00000000-0000-0000-0000-000000000002',
      output,
      '2026-12-20T20:00:00.000Z',
    );
    return statements;
  }

  it('persists transport failures as failed URLs without an HTTP status', async () => {
    const statements = await projectPageResult({
      requestedUrl: 'https://example.com/page',
      status: null,
      error: 'socket reset',
    });
    const upsert = statements.find(({ query }) => query.includes('INSERT INTO urls'));
    const httpUpdate = statements.find(({ query }) => query.includes('UPDATE urls SET http_status'));

    expect(upsert?.parameters).toContain('failed');
    expect(upsert?.parameters).toContain('socket reset');
    expect(httpUpdate?.parameters[0]).toBeNull();
  });

  it('persists an HTTP 404 as a completed fetch with its response status', async () => {
    const statements = await projectPageResult({
      requestedUrl: 'https://example.com/missing',
      status: 404,
      error: null,
    });
    const upsert = statements.find(({ query }) => query.includes('INSERT INTO urls'));
    const httpUpdate = statements.find(({ query }) => query.includes('UPDATE urls SET http_status'));

    expect(upsert?.parameters).toContain('completed');
    expect(upsert?.parameters[5]).toBeNull();
    expect(httpUpdate?.parameters[0]).toBe(404);
  });
});
