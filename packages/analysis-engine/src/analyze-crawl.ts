import type { CrawlRunnerResult } from '@seo-inspector/crawler';
import type { CheckRunOptions } from '@seo-inspector/checks-engine';
import type { ReportAuditMetadata } from '@seo-inspector/report-engine';
import type { CalculateHealthScoreInput, ScoreModuleId } from '@seo-inspector/scoring-engine';
import { analyzeCrawledPages } from './analyze.js';
import { toCheckContext } from './crawler-adapter.js';
import type { AuditAnalysisResult } from './types.js';

export interface AnalyzeCrawlResultInput {
  audit: ReportAuditMetadata;
  generatedAt: string;
  crawl: CrawlRunnerResult;
  checkOptions?: CheckRunOptions;
  notApplicableModules?: ScoreModuleId[];
  scoringConfig?: CalculateHealthScoreInput['config'];
}

/**
 * Connects the crawl runner output directly to checks, scoring and reporting.
 * Only successfully parsed HTML pages are passed to page-level checks.
 */
export function analyzeCrawlResult(input: AnalyzeCrawlResultInput): AuditAnalysisResult {
  const pages = input.crawl.pages.flatMap((result) =>
    result.parsed ? [toCheckContext(result.parsed)] : [],
  );

  return analyzeCrawledPages({
    audit: {
      ...input.audit,
      totalPages: input.crawl.queue.length,
      discoveredUrls: input.crawl.queue.length,
      crawledPages: pages.length,
    },
    generatedAt: input.generatedAt,
    pages,
    ...(input.checkOptions === undefined ? {} : { checkOptions: input.checkOptions }),
    ...(input.notApplicableModules === undefined ? {} : { notApplicableModules: input.notApplicableModules }),
    ...(input.scoringConfig === undefined ? {} : { scoringConfig: input.scoringConfig }),
  });
}
