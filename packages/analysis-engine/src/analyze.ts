import { runPageChecks, type CheckResult } from '@seo-inspector/checks-engine';
import { generateSeoAuditReport } from '@seo-inspector/report-engine';
import { calculateHealthScore } from '@seo-inspector/scoring-engine';
import type { AuditAnalysisResult, AnalyzeCrawledPagesInput } from './types.js';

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
    results: checkResults.map((result) => ({
      check: result.check,
      category: result.category,
      scope: result.scope,
      severity: result.severity,
      status: result.status,
      url: result.url,
    })),
  });

  const report = generateSeoAuditReport({
    audit: input.audit,
    generatedAt: input.generatedAt,
    checkResults,
    healthScore,
  });

  return { report, checkResults };
}
