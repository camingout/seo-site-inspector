import { describe, expect, it, vi } from 'vitest';
import type { AuditAnalysisResult } from '@seo-inspector/analysis-engine';
import type { CrawlRunnerOptions, CrawlRunnerResult } from '@seo-inspector/crawler';
import { InMemoryAuditRepository } from './in-memory-audit-repository.js';
import { AuditOrchestrator } from './orchestrator.js';

const crawlResult = {
  queue: [{ url: 'https://example.com/', depth: 0, status: 'completed', sources: ['start_url'], discoveredAt: 1, updatedAt: 1, attempts: 1 }],
  pages: [{ parsed: { url: 'https://example.com/' }, status: 200 }],
  counts: { discovered: 0, queued: 0, processing: 0, completed: 1, skipped: 0, failed: 0 },
} as unknown as CrawlRunnerResult;

const analysisResult = {
  report: { schemaVersion: '1.0' },
  checkResults: [],
} as unknown as AuditAnalysisResult;

describe('AuditOrchestrator', () => {
  it('runs crawl then analysis and persists each lifecycle stage', async () => {
    const repository = new InMemoryAuditRepository();
    const stages: string[] = [];
    const crawl = vi.fn(async (_options: CrawlRunnerOptions) => {
      stages.push('crawl');
      return crawlResult;
    });
    const analyze = vi.fn(() => {
      stages.push('analyze');
      return analysisResult;
    });
    const orchestrator = new AuditOrchestrator({
      repository,
      crawl,
      analyze,
      createId: () => 'audit-1',
      now: () => new Date('2026-12-18T00:00:00.000Z'),
    });

    const result = await orchestrator.run({ siteUrl: 'https://example.com/' });

    expect(stages).toEqual(['crawl', 'analyze']);
    expect(crawl).toHaveBeenCalledWith({ startUrl: 'https://example.com/' });
    expect(analyze).toHaveBeenCalledWith(expect.objectContaining({
      audit: expect.objectContaining({
        id: 'audit-1', crawledPages: 1, attemptedUrls: 1, completedUrls: 1,
        failedUrls: 0, skippedUrls: 0, httpErrorUrls: 0,
      }),
    }));
    expect(result.status).toBe('completed');
    expect(result.crawlResult).toEqual(crawlResult);
    expect(result.analysisResult).toEqual(analysisResult);
    expect((await orchestrator.get('audit-1'))?.status).toBe('completed');
  });

  it('records crawl failures and rethrows the original error', async () => {
    const repository = new InMemoryAuditRepository();
    const failure = new Error('crawler unavailable');
    const orchestrator = new AuditOrchestrator({
      repository,
      crawl: async () => { throw failure; },
      createId: () => 'audit-failed',
    });

    await expect(orchestrator.run({ siteUrl: 'https://example.com/' })).rejects.toBe(failure);
    const saved = await orchestrator.get('audit-failed');
    expect(saved?.status).toBe('failed');
    expect(saved?.error).toBe('crawler unavailable');
  });

  it('rejects duplicate audit identifiers without overwriting existing records', async () => {
    const repository = new InMemoryAuditRepository();
    const orchestrator = new AuditOrchestrator({
      repository,
      crawl: async () => crawlResult,
      analyze: () => analysisResult,
      createId: () => 'same-id',
    });

    await orchestrator.run({ siteUrl: 'https://example.com/' });
    await expect(orchestrator.run({ siteUrl: 'https://example.org/' })).rejects.toThrow('Audit already exists');
    expect((await orchestrator.get('same-id'))?.siteUrl).toBe('https://example.com/');
  });
});
