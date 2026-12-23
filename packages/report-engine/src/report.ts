import type { CheckResult } from '@seo-inspector/checks-engine';
import { deriveSiteDiagnosticInsights, siteDiagnosticsSchema } from '@seo-inspector/shared';
import type { GenerateReportInput, ReportFinding, SeoAuditReport } from './types.js';

const SEVERITY_ORDER: Record<CheckResult['severity'], number> = {
  critical: 0,
  error: 1,
  warning: 2,
  notice: 3,
  recommendation: 4,
};

function findingKey(result: CheckResult): string {
  return JSON.stringify([
    result.check,
    result.category,
    result.scope,
    result.severity,
    result.message,
    result.recommendation,
  ]);
}

function compareFindings(a: ReportFinding, b: ReportFinding): number {
  return SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
    || b.affectedUrls.length - a.affectedUrls.length
    || a.check.localeCompare(b.check);
}


function assessTemplateFinding(finding: ReportFinding, audit: GenerateReportInput['audit']): ReportFinding {
  if (audit.auditType !== 'template_deep' || !audit.templateAudit) return finding;
  if (finding.scope !== 'page') return finding;

  const affected = new Set(finding.affectedUrls);
  const clusters = audit.templateAudit.templates.flatMap((template) => {
    const checked = new Set(template.checkedUrls);
    const signals = template.detectedSignals;
    const clustersForTemplate: Array<{
      template: typeof template;
      groups: Array<{ urls: string[]; matchedUrls: string[] }>;
    }> = [];

    if (signals === undefined) {
      // Legacy reports have no HTML signal metadata or locale-group identity.
      // Treat each checked URL as a separate representative, as older versions did.
      const groups = [...new Set(template.checkedUrls)].map((url) => ({
        urls: [url],
        matchedUrls: affected.has(url) ? [url] : [],
      }));
      if (groups.some((group) => group.matchedUrls.length > 0)) {
        clustersForTemplate.push({ template, groups });
      }
      return clustersForTemplate;
    }

    const representativeGroups = template.representativeGroups?.length
      ? template.representativeGroups
      : template.checkedUrls.map((url) => [url]);
    const covered = new Set<string>();

    for (const signal of signals) {
      const signalUrls = new Set(signal.representativeUrls);
      for (const url of signalUrls) covered.add(url);
      const groups = representativeGroups
        .map((group) => group.filter((url) => signalUrls.has(url) && checked.has(url)))
        .filter((group) => group.length > 0)
        .map((urls) => ({
          urls,
          matchedUrls: urls.filter((url) => affected.has(url)),
        }));
      if (groups.some((group) => group.matchedUrls.length > 0)) {
        clustersForTemplate.push({ template, groups });
      }
    }

    const unclassifiedUrls = template.checkedUrls.filter((url) => !covered.has(url));
    if (unclassifiedUrls.length > 0) {
      const unclassified = new Set(unclassifiedUrls);
      const groups = representativeGroups
        .map((group) => group.filter((url) => unclassified.has(url) && checked.has(url)))
        .filter((group) => group.length > 0)
        .map((urls) => ({
          urls,
          matchedUrls: urls.filter((url) => affected.has(url)),
        }));
      if (groups.some((group) => group.matchedUrls.length > 0)) {
        clustersForTemplate.push({ template, groups });
      }
    }

    return clustersForTemplate;
  });
  if (clusters.length === 0) return finding;

  const confirmedTemplate = clusters.some((cluster) =>
    cluster.groups.length >= 2 && cluster.groups.every((group) => group.matchedUrls.length > 0),
  );
  const likelySystemic = clusters.some((cluster) =>
    cluster.groups.filter((group) => group.matchedUrls.length > 0).length >= 2,
  );
  const groupKey = (urls: string[]) => JSON.stringify([...urls].sort());
  const checkedGroupKeys = new Set(clusters.flatMap((cluster) =>
    cluster.groups.map((group) => groupKey(group.urls)),
  ));
  const matchedGroupKeys = new Set(clusters.flatMap((cluster) =>
    cluster.groups.filter((group) => group.matchedUrls.length > 0).map((group) => groupKey(group.urls)),
  ));
  const matchedTemplates = [...new Map(clusters.map((cluster) => [
    cluster.template.key,
    cluster.template,
  ])).values()];

  return {
    ...finding,
    templateAssessment: {
      classification: confirmedTemplate
        ? 'confirmed_template_problem'
        : likelySystemic
          ? 'likely_systemic_problem'
          : 'individual_url_issue',
      templateKeys: matchedTemplates.map((template) => template.key),
      matchedRepresentativeCount: matchedGroupKeys.size,
      checkedRepresentativeCount: checkedGroupKeys.size,
    },
  };
}

/**
 * Builds a deterministic, JSON-serializable report from completed check and
 * scoring results. It performs no network requests and does not mutate input.
 */
export function generateSeoAuditReport(input: GenerateReportInput): SeoAuditReport {
  const { audit, checkResults, healthScore, generatedAt } = input;

  if (!Number.isInteger(audit.totalPages) || audit.totalPages < 0) {
    throw new RangeError('audit.totalPages must be a non-negative integer');
  }
  if (!Number.isInteger(audit.discoveredUrls) || audit.discoveredUrls < 0) {
    throw new RangeError('audit.discoveredUrls must be a non-negative integer');
  }
  if (!Number.isInteger(audit.crawledPages) || audit.crawledPages < 0) {
    throw new RangeError('audit.crawledPages must be a non-negative integer');
  }

  const grouped = new Map<string, ReportFinding>();
  const affectedPages = new Set<string>();

  for (const result of checkResults) {
    const isInformationalLinkFinding = result.scope === 'link' &&
      result.status === 'insufficient_data' &&
      ['internal_link_not_crawled', 'internal_link_target_unverified'].includes(result.check);
    if (result.status !== 'failed' && !isInformationalLinkFinding) continue;

    const key = findingKey(result);
    const existing = grouped.get(key);
    if (existing) {
      existing.occurrences += 1;
      if (!existing.affectedUrls.includes(result.url)) existing.affectedUrls.push(result.url);
      existing.evidence.push({ url: result.url, evidence: result.evidence });
    } else {
      grouped.set(key, {
        check: result.check,
        category: result.category,
        scope: result.scope,
        severity: result.severity,
        message: result.message,
        recommendation: result.recommendation,
        occurrences: 1,
        affectedUrls: [result.url],
        evidence: [{ url: result.url, evidence: result.evidence }],
      });
    }
    if (result.scope === 'page') affectedPages.add(result.url);
  }

  const findings = [...grouped.values()]
    .map((finding) => ({
      ...finding,
      affectedUrls: [...finding.affectedUrls].sort(),
      evidence: [...finding.evidence].sort((a, b) => a.url.localeCompare(b.url)),
    }))
    .map((finding) => assessTemplateFinding(finding, audit))
    .sort(compareFindings);

  const sitemapCoverageResult = checkResults.find((result) => result.check === 'sitemap_discovered_url_coverage');
  const sitemapCoverage = sitemapCoverageResult ? {
    status: sitemapCoverageResult.status,
    discoveredUrlCount: Number(sitemapCoverageResult.evidence.discoveredUrlCount ?? 0),
    inSitemapCount: Number(sitemapCoverageResult.evidence.inSitemapCount ?? 0),
    missingFromSitemapCount: Number(sitemapCoverageResult.evidence.missingFromSitemapCount ?? 0),
    missingFromSitemapPercent: Number(sitemapCoverageResult.evidence.missingFromSitemapPercent ?? 0),
    missingUrls: Array.isArray(sitemapCoverageResult.evidence.missingUrls)
      ? sitemapCoverageResult.evidence.missingUrls.filter((url): url is string => typeof url === 'string').slice(0, 100)
      : [],
    missingUrlsTruncated: sitemapCoverageResult.evidence.missingUrlsTruncated === true,
    coverageComplete: sitemapCoverageResult.evidence.coverageComplete === true,
  } : null;

  const recommendations = findings
    .filter((finding) => finding.recommendation !== null)
    .map((finding) => ({
      check: finding.check,
      severity: finding.severity,
      text: finding.recommendation as string,
      affectedUrls: finding.affectedUrls,
    }));

  const siteDiagnostics = input.siteDiagnostics
    ? siteDiagnosticsSchema.parse({
      ...input.siteDiagnostics,
      insights: deriveSiteDiagnosticInsights(input.siteDiagnostics.signals, generatedAt),
    })
    : undefined;

  return {
    schemaVersion: '1.0',
    generatedAt,
    audit: { ...audit },
    summary: {
      totalChecks: checkResults.length,
      passedChecks: checkResults.filter((result) => result.status === 'passed').length,
      failedChecks: checkResults.filter((result) => result.status === 'failed').length,
      skippedChecks: checkResults.filter((result) => result.status === 'skipped').length,
      insufficientDataChecks: checkResults.filter((result) => result.status === 'insufficient_data').length,
      findingGroups: findings.length,
      affectedPages: affectedPages.size,
    },
    healthScore,
    sitemapCoverage,
    ...(input.sitemapProfile ? { sitemapProfile: input.sitemapProfile } : {}),
    ...(siteDiagnostics ? { siteDiagnostics } : {}),
    findings,
    recommendations,
  };
}
