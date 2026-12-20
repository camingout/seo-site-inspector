import { evaluateRobotsAccess, type CrawlRunnerResult } from '@seo-inspector/crawler';
import { runSitemapChecks, type CheckResult, type CheckRunOptions } from '@seo-inspector/checks-engine';
import { generateSeoAuditReport, type ReportAuditMetadata } from '@seo-inspector/report-engine';
import { calculateHealthScore, type CalculateHealthScoreInput, type ScoreModuleId } from '@seo-inspector/scoring-engine';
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

/** Connects crawler facts to page/site checks, scoring and reporting without network requests. */
export function analyzeCrawlResult(input: AnalyzeCrawlResultInput): AuditAnalysisResult {
  const parsedByFinalUrl = new Map(input.crawl.pages.flatMap((result) =>
    result.parsed && result.finalUrl ? [[result.finalUrl, result.parsed] as const] : [],
  ));
  const pages = input.crawl.pages.flatMap((result) =>
    result.parsed ? [toCheckContext(result.parsed)] : [],
  );
  const audit = {
    ...input.audit,
    totalPages: input.crawl.queue.length,
    discoveredUrls: input.crawl.queue.length,
    crawledPages: pages.length,
    attemptedUrls: input.crawl.counts.completed + input.crawl.counts.failed,
    completedUrls: input.crawl.counts.completed,
    failedUrls: input.crawl.counts.failed,
    skippedUrls: input.crawl.counts.skipped,
    httpErrorUrls: input.crawl.pages.filter((page) => page.status !== null && page.status >= 400).length,
  };
  const base = analyzeCrawledPages({
    audit,
    generatedAt: input.generatedAt,
    pages,
    ...(input.checkOptions === undefined ? {} : { checkOptions: input.checkOptions }),
    ...(input.notApplicableModules === undefined ? {} : { notApplicableModules: input.notApplicableModules }),
    ...(input.scoringConfig === undefined ? {} : { scoringConfig: input.scoringConfig }),
  });

  const crawlFailures = input.crawl.pages.flatMap((page) =>
    page.error !== null || (page.status !== null && page.status >= 400)
      ? [{
          requestedUrl: page.requestedUrl,
          finalUrl: page.finalUrl,
          status: page.status,
          error: page.error,
        }]
      : [],
  );
  const skippedUrls = input.crawl.queue
    .filter((item) => item.status === 'skipped')
    .map((item) => ({
      url: item.url,
      depth: item.depth,
      sources: item.sources,
      reason: item.skipReason ?? 'Skipped during crawl',
    }));
  const crawlChecks: CheckResult[] = [];
  const enabledChecks = input.checkOptions?.enabledChecks
    ? new Set(input.checkOptions.enabledChecks)
    : null;
  const disabledChecks = new Set(input.checkOptions?.disabledChecks ?? []);
  const addCrawlCheck = (check: CheckResult) => {
    if (enabledChecks !== null && !enabledChecks.has(check.check)) return;
    if (!disabledChecks.has(check.check)) crawlChecks.push(check);
  };

  if (crawlFailures.length > 0) {
    addCrawlCheck({
      check: 'crawl_page_errors',
      category: 'crawl',
      scope: 'site',
      severity: 'error',
      status: 'failed',
      url: input.crawl.startUrl,
      message: 'Під час обходу не вдалося отримати успішну відповідь для частини сторінок',
      recommendation: 'Перевірте HTTP-статуси та помилки завантаження в деталях; виправте недоступні сторінки або вилучіть неактуальні URL.',
      evidence: { failureCount: crawlFailures.length, failures: crawlFailures },
      ruleVersion: '1.0',
    });
  }

  if (input.crawl.crawlBlockedReason) {
    addCrawlCheck({
      check: 'crawl_blocked',
      category: 'crawl',
      scope: 'site',
      severity: 'error',
      status: 'failed',
      url: input.crawl.startUrl,
      message: 'Обхід сайту повністю або частково заблоковано',
      recommendation: 'Перевірте доступність robots.txt і правила обходу; переконайтеся, що аудит має дозвіл сканувати потрібні сторінки.',
      evidence: { reason: input.crawl.crawlBlockedReason },
      ruleVersion: '1.0',
    });
  }

  const overflowInternalLinkCount = input.crawl.queueSnapshot.overflowInternalLinkCount ?? 0;
  const overflowInternalLinkSamples = input.crawl.queueSnapshot.overflowInternalLinkSamples ?? [];
  const crawlIncomplete = crawlFailures.length > 0 ||
    skippedUrls.length > 0 ||
    overflowInternalLinkCount > 0 ||
    input.crawl.crawlBlockedReason !== null ||
    Boolean(input.crawl.sitemap?.truncated) ||
    Boolean(input.crawl.sitemap?.failures.length) ||
    pages.some((page) => page.page.diagnostics.metadataTraversalTruncated);

  const addCrossPageDuplicateCheck = (
    check: 'duplicate_title_across_pages' | 'duplicate_meta_description_across_pages',
    field: 'title' | 'metaDescription',
    label: string,
  ) => {
    const groups = new Map<string, string[]>();
    for (const page of pages) {
      const value = page.page[field]?.trim().replace(/\s+/g, ' ') ?? '';
      if (!value) continue;
      const key = value.toLocaleLowerCase();
      const urls = groups.get(key) ?? [];
      urls.push(page.url);
      groups.set(key, urls);
    }
    const duplicates = [...groups.entries()]
      .filter(([, urls]) => urls.length > 1)
      .map(([normalizedValue, urls]) => ({ normalizedValue, urls }));
    const status = duplicates.length > 0
      ? 'failed'
      : crawlIncomplete
        ? 'insufficient_data'
        : 'passed';
    crawlChecks.push({
      check,
      category: 'metadata',
      scope: 'site',
      severity: 'warning',
      status,
      url: input.crawl.startUrl,
      message: duplicates.length > 0
        ? `Виявлено повтори ${label} на різних сторінках`
        : status === 'insufficient_data'
          ? `Недостатньо даних для повної перевірки повторів ${label}`
          : `Повторів ${label} між перевіреними сторінками не виявлено`,
      recommendation: duplicates.length > 0
        ? `Зробіть ${label} унікальним для кожної сторінки, зберігаючи точну відповідність її вмісту та пошуковому наміру.`
        : status === 'insufficient_data'
          ? 'Повторіть аудит після перевірки пропущених URL, помилок обходу та обмежень витягування метаданих.'
          : null,
      evidence: {
        duplicateGroups: duplicates.length,
        affectedPageCount: new Set(duplicates.flatMap((group) => group.urls)).size,
        groups: duplicates,
        analyzedPageCount: pages.length,
        crawlComplete: !crawlIncomplete,
      },
      ruleVersion: '1.0',
    });
  };
  addCrossPageDuplicateCheck('duplicate_title_across_pages', 'title', 'Title');
  addCrossPageDuplicateCheck('duplicate_meta_description_across_pages', 'metaDescription', 'meta description');
  const totalSkippedUrls = skippedUrls.length + overflowInternalLinkCount;

  if (totalSkippedUrls > 0) {
    addCrawlCheck({
      check: 'crawl_skipped_urls',
      category: 'crawl',
      scope: 'site',
      severity: 'warning',
      status: 'failed',
      url: input.crawl.startUrl,
      message: 'Частину знайдених URL не включено до обходу',
      recommendation: 'Перегляньте причини пропуску. За потреби змініть правила robots.txt або збільште ліміти глибини й кількості сторінок.',
      evidence: { skippedCount: skippedUrls.length, skippedUrls, overflowInternalLinkCount, overflowInternalLinkSamples },
      ruleVersion: '1.0',
    });
  }

  const sitemapChecks = input.crawl.sitemap
    ? runSitemapChecks({
      siteUrl: input.crawl.startUrl,
      sitemap: {
        ...input.crawl.sitemap,
        documents: input.crawl.sitemap.documents.map((document) => ({
          url: document.url,
          finalUrl: document.finalUrl,
          redirectCount: document.redirectChain.length,
        })),
      },
      pages: input.crawl.pages.map((page) => {
        const parsed = page.parsed ?? (page.finalUrl ? parsedByFinalUrl.get(page.finalUrl) ?? null : null);
        return {
          requestedUrl: page.requestedUrl,
          finalUrl: page.finalUrl,
          status: page.status,
          redirectCount: page.redirectChain.length,
          error: page.error,
          canonical: parsed?.canonical ?? null,
          metaRobots: parsed?.metaRobots ?? null,
          xRobotsTag: page.xRobotsTag ?? null,
          metadataAvailable: parsed !== null && !parsed.semanticStructure.metadataTraversalTruncated,
        };
      }),
      skippedUrls: input.crawl.queue
        .filter((item) => item.status === 'skipped' && item.sources.includes('sitemap'))
        .map((item) => ({ url: item.url, reason: item.skipReason ?? 'Skipped during crawl' })),
    }, input.checkOptions)
    : [];

  if (sitemapChecks.length === 0 && crawlChecks.length === 0) return base;
  const checkResults = [...base.checkResults, ...crawlChecks, ...sitemapChecks];
  const healthScore = calculateHealthScore({
    totalPages: pages.length,
    ...(input.notApplicableModules === undefined ? {} : { notApplicableModules: input.notApplicableModules }),
    ...(input.scoringConfig === undefined ? {} : { config: input.scoringConfig }),
    results: checkResults.map((result) => ({
      check: result.check,
      category: result.category,
      scope: result.scope,
      severity: result.severity,
      status: result.status,
      url: result.url,
      ...(result.check === 'sitemap_truncated' || result.check === 'crawl_blocked' ? { scoringOwner: null } : {}),
      ...(result.check === 'crawl_page_errors' ? {
        affectedRatio: Math.min(
          Number(result.evidence.failureCount ?? 0) / Math.max(audit.attemptedUrls ?? 0, 1),
          1,
        ),
      } : {}),
    })),
  });
  const report = generateSeoAuditReport({ audit: base.report.audit, generatedAt: input.generatedAt, checkResults, healthScore });
  return { report, checkResults };
}
