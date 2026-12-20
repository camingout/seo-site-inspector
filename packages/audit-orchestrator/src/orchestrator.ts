import { randomUUID } from 'node:crypto';
import { analyzeCrawlResult } from '@seo-inspector/analysis-engine';
import { runCrawl } from '@seo-inspector/crawler';
import type { AuditRecord, AnalysisExecutor, CreateAuditInput, CrawlExecutor } from './types.js';
import type { AuditRepository } from './types.js';

export interface AuditOrchestratorOptions {
  repository: AuditRepository;
  crawl?: CrawlExecutor;
  analyze?: AnalysisExecutor;
  createId?: () => string;
  now?: () => Date;
}

/**
 * Coordinates audit lifecycle only. Persistence and crawl execution are ports,
 * so this package does not depend on a database, web framework, or Vercel runtime.
 */
export class AuditOrchestrator {
  private readonly repository: AuditRepository;
  private readonly crawl: CrawlExecutor;
  private readonly analyze: AnalysisExecutor;
  private readonly createId: () => string;
  private readonly now: () => Date;

  constructor(options: AuditOrchestratorOptions) {
    this.repository = options.repository;
    this.crawl = options.crawl ?? ((crawlOptions) => runCrawl(crawlOptions));
    this.analyze = options.analyze ?? analyzeCrawlResult;
    this.createId = options.createId ?? randomUUID;
    this.now = options.now ?? (() => new Date());
  }

  async run(input: CreateAuditInput): Promise<AuditRecord> {
    const id = input.auditId ?? this.createId();
    const startedAt = this.now().toISOString();
    const record: AuditRecord = {
      id,
      siteUrl: input.siteUrl,
      status: 'queued',
      startedAt,
      updatedAt: startedAt,
      completedAt: null,
      error: null,
      crawlResult: null,
      analysisResult: null,
    };

    await this.repository.create(record);

    try {
      await this.update(id, { status: 'crawling' });
      const crawlResult = await this.crawl({
        ...input.crawlOptions,
        startUrl: input.siteUrl,
      });
      await this.update(id, { crawlResult, status: 'analyzing' });

      const completedAt = this.now().toISOString();
      const analysisResult = this.analyze({
        audit: {
          id,
          siteUrl: input.siteUrl,
          startedAt,
          completedAt,
          totalPages: crawlResult.queue.length,
          discoveredUrls: crawlResult.queue.length,
          crawledPages: crawlResult.pages.filter((page) => page.parsed !== null).length,
          attemptedUrls: crawlResult.counts.completed + crawlResult.counts.failed,
          completedUrls: crawlResult.counts.completed,
          failedUrls: crawlResult.counts.failed,
          skippedUrls: crawlResult.counts.skipped,
          httpErrorUrls: crawlResult.pages.filter((page) => page.status !== null && page.status >= 400).length,
        },
        generatedAt: completedAt,
        crawl: crawlResult,
      });

      return await this.update(id, {
        analysisResult,
        status: 'completed',
        completedAt,
        error: null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown audit error';
      await this.update(id, { status: 'failed', error: message });
      throw error;
    }
  }

  get(auditId: string): Promise<AuditRecord | null> {
    return this.repository.get(auditId);
  }

  private update(id: string, patch: Parameters<AuditRepository['update']>[1]): Promise<AuditRecord> {
    return this.repository.update(id, { ...patch, updatedAt: this.now().toISOString() });
  }
}
