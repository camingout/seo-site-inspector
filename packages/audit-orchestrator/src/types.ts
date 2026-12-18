import type { AuditAnalysisResult, AnalyzeCrawlResultInput } from '@seo-inspector/analysis-engine';
import type { CrawlRunnerOptions, CrawlRunnerResult } from '@seo-inspector/crawler';

export type AuditStatus = 'queued' | 'crawling' | 'analyzing' | 'completed' | 'failed';

export interface AuditRecord {
  id: string;
  siteUrl: string;
  status: AuditStatus;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  error: string | null;
  crawlResult: CrawlRunnerResult | null;
  analysisResult: AuditAnalysisResult | null;
}

export interface CreateAuditInput {
  siteUrl: string;
  crawlOptions?: Omit<CrawlRunnerOptions, 'startUrl'>;
  auditId?: string;
}

export type AuditRecordPatch = Partial<Omit<AuditRecord, 'id' | 'siteUrl' | 'startedAt'>>;

export interface AuditRepository {
  create(record: AuditRecord): Promise<void>;
  update(id: string, patch: AuditRecordPatch): Promise<AuditRecord>;
  get(id: string): Promise<AuditRecord | null>;
}

export type CrawlExecutor = (options: CrawlRunnerOptions) => Promise<CrawlRunnerResult>;
export type AnalysisExecutor = (input: AnalyzeCrawlResultInput) => AuditAnalysisResult;
