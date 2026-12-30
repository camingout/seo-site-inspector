import {
  classifyCheckResult,
  runPageChecks,
  type CheckResult,
  type CheckRunOptions,
} from '@seo-inspector/checks-engine';
import type { ParsedPage } from '@seo-inspector/crawler';
import { generateSeoAuditReport } from '@seo-inspector/report-engine';
import { calculateHealthScore } from '@seo-inspector/scoring-engine';
import { toCheckContext } from './crawler-adapter.js';
import type {
  AnalyzedPageSnapshot,
  AuditAnalysisResult,
  AnalyzeCrawledPagesInput,
} from './types.js';

/**
 * Converts one parsed crawler page into the same compact context and page checks
 * used by ordinary Full and Template audits. This function performs no I/O.
 */
export function analyzeParsedPage(
  page: ParsedPage,
  checkOptions?: CheckRunOptions,
): AnalyzedPageSnapshot {
  const context = toCheckContext(page);
  return {
    context,
    checkResults: runPageChecks(context, checkOptions),
  };
}

/**
 * Runs the analysis stage on facts already extracted by the crawler.
 * This function performs no network or database operations.
 */
export function analyzeCrawledPages(input: AnalyzeCrawledPagesInput): AuditAnalysisResult {
  const checkResults: CheckResult[] = input.pages.flatMap((page) =>
    runPageChecks(page, input.checkOptions),
  );

  const healthScore = calculateHealthScore({
    totalPages: input.audit.crawledPages,
    ...(input.notApplicableModules === undefined
      ? {}
      : { notApplicableModules: input.notApplicableModules }),
    ...(input.scoringConfig === undefined ? {} : { config: input.scoringConfig }),
    results: checkResults.map((result) => {
      const classification = classifyCheckResult(result);
      return {
        check: result.check,
        category: result.category,
        scope: result.scope,
        severity: result.severity,
        status: result.status,
        url: result.url,
        resultClass: classification.resultClass,
        scoringEligibility: classification.scoringEligibility,
        ...(typeof result.evidence.rootCauseId === 'string'
          ? { scoringGroupId: result.evidence.rootCauseId }
          : {}),
        ...(Array.isArray(result.evidence.affectedUrls)
          ? {
              affectedUrls: result.evidence.affectedUrls.filter(
                (url): url is string => typeof url === 'string',
              ),
            }
          : {}),
      };
    }),
  });

  const report = generateSeoAuditReport({
    audit: input.audit,
    generatedAt: input.generatedAt,
    checkResults,
    healthScore,
  });

  return { report, checkResults };
}
