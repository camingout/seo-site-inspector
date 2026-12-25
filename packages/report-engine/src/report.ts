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
    const representativeGroups = template.representativeGroups?.length
      ? template.representativeGroups
      : template.checkedUrls.map((url) => [url]);
    const signals = template.detectedSignals;
    const signalKeysForGroup = (urls: string[]) => {
      if (signals === undefined) return ['legacy'];
      const urlSet = new Set(urls);
      const keys = signals
        .filter((signal) => signal.representativeUrls.some((url) => urlSet.has(url)))
        .map((signal) => signal.key ?? JSON.stringify({
          type: signal.type,
          evidence: [...signal.evidence].sort(),
        }));
      return [...new Set(keys)].sort();
    };

    const buckets = new Map<string, Array<{ urls: string[]; matchedUrls: string[] }>>();
    for (const [groupIndex, representativeGroup] of representativeGroups.entries()) {
      const urls = representativeGroup.filter((url) => checked.has(url));
      if (urls.length === 0) continue;
      // All checked locale variants stay in one logical sample, even if their
      // HTML classifiers produced different signal fingerprints.
      const signalKeys = signalKeysForGroup(urls);\n      // Without a reliable HTML signal, keep representatives separate. Repeated\n      // symptoms may still support a systemic hypothesis, never a confirmed template claim.\n      const signature = signalKeys.length > 0 ? JSON.stringify(signalKeys) : `unclassified:${groupIndex}`;
      const bucket = buckets.get(signature) ?? [];
      bucket.push({ urls, matchedUrls: urls.filter((url) => affected.has(url)) });
      buckets.set(signature, bucket);
    }

    return [...buckets.values()]
      .filter((groups) => groups.some((group) => group.matchedUrls.length > 0))
      .map((groups) => ({ template, groups }));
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

  const rootCauseGroups = new Map<string, {
    confidence: 'confirmed' | 'probable' | 'unknown';
    findings: Map<string, { check: string; message: string; relationshipRoles: Set<string>; affectedUrls: Set<string> }>;
  }>();
  for (const result of checkResults) {
    if (result.status !== 'failed') continue;
    const rootCauseId = result.evidence.rootCauseId;
    if (typeof rootCauseId !== 'string' || rootCauseId.length === 0) continue;
    const confidence = result.evidence.confidence === 'confirmed' || result.evidence.confidence === 'probable'
      ? result.evidence.confidence
      : 'unknown';
    const group = rootCauseGroups.get(rootCauseId) ?? { confidence, findings: new Map() };
    if (confidence === 'confirmed' || (confidence === 'probable' && group.confidence === 'unknown')) group.confidence = confidence;
    const key = JSON.stringify([result.check, result.message]);
    const finding = group.findings.get(key) ?? {
      check: result.check, message: result.message, relationshipRoles: new Set<string>(), affectedUrls: new Set<string>(),
    };
    const role = result.evidence.relationshipRole;
    if (typeof role === 'string') finding.relationshipRoles.add(role);
    finding.affectedUrls.add(result.url);
    group.findings.set(key, finding);
    rootCauseGroups.set(rootCauseId, group);
  }
  const relationshipRootCauses = [...rootCauseGroups.entries()]
    .map(([id, group]) => {
      const findings = [...group.findings.values()]
        .map((finding) => ({
          check: finding.check,
          message: finding.message,
          relationshipRoles: [...finding.relationshipRoles].sort(),
          affectedUrls: [...finding.affectedUrls].sort(),
        }))
        .sort((a, b) => a.check.localeCompare(b.check) || a.message.localeCompare(b.message));
      const affectedUrls = [...new Set(findings.flatMap((finding) => finding.affectedUrls))].sort();
      return { id, confidence: group.confidence, findingCount: findings.length, affectedUrls, findings };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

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
    relationshipRootCauses,
    recommendations,
  };
}
