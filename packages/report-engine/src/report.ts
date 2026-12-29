import { classifyCheckResult } from '@seo-inspector/checks-engine';
import type { CheckResult, CheckResultClassification } from '@seo-inspector/checks-engine';
import { deriveSiteDiagnosticInsights, siteDiagnosticsSchema } from '@seo-inspector/shared';
import type {
  ActionableIssue,
  GenerateReportInput,
  ReportFinding,
  SeoAuditReport,
} from './types.js';

const SEVERITY_ORDER: Record<CheckResult['severity'], number> = {
  critical: 0,
  error: 1,
  warning: 2,
  notice: 3,
  recommendation: 4,
};

function severityForClass(
  severity: CheckResult['severity'],
  resultClass: CheckResultClassification['resultClass'],
): CheckResult['severity'] {
  switch (resultClass) {
    case 'critical_problem':
      return 'critical';
    case 'serious_problem':
      return 'error';
    case 'recommendation':
      return 'recommendation';
    case 'heuristic_signal':
    case 'coverage_note':
    case 'information':
      return 'notice';
    default:
      return severity;
  }
}

function findingKey(
  result: CheckResult,
  resultClass: CheckResultClassification['resultClass'],
): string {
  return JSON.stringify([
    result.check,
    result.category,
    result.scope,
    severityForClass(result.severity, resultClass),
    result.status,
    resultClass,
    result.message,
    result.recommendation,
  ]);
}

function resolveDisposition(
  resultClass: ReportFinding['resultClass'],
): NonNullable<ActionableIssue['disposition']> {
  if (resultClass === 'critical_problem' || resultClass === 'serious_problem') {
    return 'problem';
  }
  if (resultClass === 'recommendation') return 'recommendation';
  if (resultClass === 'heuristic_signal') return 'heuristic_signal';
  return 'coverage_note';
}

function compareFindings(a: ReportFinding, b: ReportFinding): number {
  return (
    SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
    b.affectedUrls.length - a.affectedUrls.length ||
    a.check.localeCompare(b.check)
  );
}

function assessTemplateFinding(
  finding: ReportFinding,
  audit: GenerateReportInput['audit'],
): ReportFinding {
  if (audit.auditType !== 'template_deep' || !audit.templateAudit || finding.scope !== 'page') {
    return finding;
  }

  const affected = new Set(finding.affectedUrls);
  const representativeGroupMap = new Map<
    string,
    {
      template: NonNullable<GenerateReportInput['audit']['templateAudit']>['templates'][number];
      urls: string[];
    }
  >();
  for (const template of audit.templateAudit.templates) {
    const checked = new Set(template.checkedUrls);
    const groups = template.representativeGroups?.length
      ? template.representativeGroups
      : template.checkedUrls.map((url) => [url]);
    for (const urls of groups) {
      const checkedUrls = urls.filter((url) => checked.has(url)).sort();
      if (checkedUrls.length === 0) continue;
      const key = JSON.stringify(checkedUrls);
      if (!representativeGroupMap.has(key)) {
        representativeGroupMap.set(key, { template, urls: checkedUrls });
      }
    }
  }
  const representativeGroups = [...representativeGroupMap.values()];
  const matchedGroups = representativeGroups.filter((group) =>
    group.urls.some((url) => affected.has(url)),
  );
  if (matchedGroups.length === 0) return finding;

  const signalSignature = (
    template: NonNullable<GenerateReportInput['audit']['templateAudit']>['templates'][number],
    urls: string[],
  ) => {
    if (!template.detectedSignals) return null;
    const urlSet = new Set(urls);
    const keys = template.detectedSignals
      .filter((signal) => signal.representativeUrls.some((url) => urlSet.has(url)))
      .map(
        (signal) =>
          signal.key ??
          JSON.stringify({
            type: signal.type,
            evidence: [...signal.evidence].sort(),
          }),
      );
    return keys.length > 0 ? JSON.stringify([...new Set(keys)].sort()) : null;
  };

  const signatures = matchedGroups.map((group) => signalSignature(group.template, group.urls));
  const allMatchedHaveSameExplicitSignature =
    signatures.length >= 2 &&
    signatures.every((signature) => signature !== null && signature === signatures[0]);
  const hasConflictingExplicitSignals =
    new Set(signatures.filter((value): value is string => value !== null)).size > 1;
  const classification = allMatchedHaveSameExplicitSignature
    ? 'confirmed_template_problem'
    : matchedGroups.length >= 2 && !hasConflictingExplicitSignals
      ? 'likely_systemic_problem'
      : 'individual_url_issue';

  return {
    ...finding,
    templateAssessment: {
      classification,
      templateKeys: [...new Set(matchedGroups.map((group) => group.template.key))].sort(),
      matchedRepresentativeCount: matchedGroups.length,
      checkedRepresentativeCount: representativeGroups.length,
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
    const classification = classifyCheckResult(result);
    if (result.status !== 'failed' && result.status !== 'insufficient_data') continue;

    const key = findingKey(result, classification.resultClass);
    const existing = grouped.get(key);
    if (existing) {
      existing.occurrences += 1;
      if (!existing.affectedUrls.includes(result.url)) existing.affectedUrls.push(result.url);
      existing.evidence.push({ url: result.url, evidence: result.evidence });
    } else {
      grouped.set(key, {
        status: result.status as 'failed' | 'insufficient_data',
        resultClass: classification.resultClass,
        confidence: classification.confidence,
        visibility: classification.visibility,
        check: result.check,
        category: result.category,
        scope: result.scope,
        severity: severityForClass(result.severity, classification.resultClass),
        message: result.message,
        recommendation: result.recommendation,
        occurrences: 1,
        affectedUrls: [result.url],
        evidence: [{ url: result.url, evidence: result.evidence }],
      });
    }
    if (
      result.status === 'failed' &&
      (classification.resultClass === 'critical_problem' ||
        classification.resultClass === 'serious_problem') &&
      result.scope === 'page'
    ) {
      affectedPages.add(result.url);
    }
  }

  const findings = [...grouped.values()]
    .map((finding) => ({
      ...finding,
      affectedUrls: [...finding.affectedUrls].sort(),
      evidence: [...finding.evidence].sort((a, b) => a.url.localeCompare(b.url)),
    }))
    .map((finding) => assessTemplateFinding(finding, audit))
    .sort(compareFindings);

  type RootCauseFinding = {
    check: string;
    message: string;
    relationshipRoles: Set<string>;
    affectedUrls: Set<string>;
  };
  type RootCauseGroup = {
    confidence: 'confirmed' | 'probable' | 'unknown';
    findings: Map<string, RootCauseFinding>;
  };
  const rootCauseGroups = new Map<string, RootCauseGroup>();
  for (const result of checkResults) {
    if (result.status !== 'failed') continue;
    const classification = classifyCheckResult(result);
    if (
      classification.resultClass !== 'critical_problem' &&
      classification.resultClass !== 'serious_problem'
    ) {
      continue;
    }
    const rootCauseId = result.evidence.rootCauseId;
    if (typeof rootCauseId !== 'string' || rootCauseId.length === 0) continue;
    const confidence =
      result.evidence.confidence === 'confirmed' || result.evidence.confidence === 'probable'
        ? result.evidence.confidence
        : 'unknown';
    const group = rootCauseGroups.get(rootCauseId) ?? { confidence, findings: new Map() };
    if (
      confidence === 'confirmed' ||
      (confidence === 'probable' && group.confidence === 'unknown')
    ) {
      group.confidence = confidence;
    }
    const key = JSON.stringify([result.check, result.message]);
    const finding = group.findings.get(key) ?? {
      check: result.check,
      message: result.message,
      relationshipRoles: new Set<string>(),
      affectedUrls: new Set<string>(),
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
      return {
        id,
        confidence: group.confidence,
        findingCount: findings.length,
        affectedUrls,
        findings,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));

  const sitemapCoverageResult = checkResults.find(
    (result) => result.check === 'sitemap_discovered_url_coverage',
  );
  const sitemapCoverage = sitemapCoverageResult
    ? {
        status: sitemapCoverageResult.status,
        discoveredUrlCount: Number(sitemapCoverageResult.evidence.discoveredUrlCount ?? 0),
        inSitemapCount: Number(sitemapCoverageResult.evidence.inSitemapCount ?? 0),
        missingFromSitemapCount: Number(
          sitemapCoverageResult.evidence.missingFromSitemapCount ?? 0,
        ),
        missingFromSitemapPercent: Number(
          sitemapCoverageResult.evidence.missingFromSitemapPercent ?? 0,
        ),
        missingUrls: Array.isArray(sitemapCoverageResult.evidence.missingUrls)
          ? sitemapCoverageResult.evidence.missingUrls
              .filter((url): url is string => typeof url === 'string')
              .slice(0, 100)
          : [],
        missingUrlsTruncated: sitemapCoverageResult.evidence.missingUrlsTruncated === true,
        coverageComplete: sitemapCoverageResult.evidence.coverageComplete === true,
      }
    : null;

  const actionableIssues = findings.map((finding) => {
    const representativeUrl = finding.affectedUrls[0] ?? finding.evidence[0]?.url ?? audit.siteUrl;
    const similarUrls = finding.affectedUrls.filter((url) => url !== representativeUrl);
    const assessment = finding.templateAssessment;
    const causeConfidence =
      assessment?.classification === 'confirmed_template_problem'
        ? ('confirmed' as const)
        : assessment?.classification === 'likely_systemic_problem'
          ? ('hypothesis' as const)
          : assessment?.classification === 'individual_url_issue'
            ? ('unknown' as const)
            : ('unknown' as const);
    const pageGroup =
      assessment && assessment.templateKeys.length === 1
        ? {
            key: assessment.templateKeys[0]!,
            label:
              audit.templateAudit?.templates.find(
                (template) => template.key === assessment.templateKeys[0],
              )?.label ?? assessment.templateKeys[0]!,
            classification: assessment.classification,
          }
        : undefined;
    const causeNote =
      assessment?.classification === 'confirmed_template_problem'
        ? 'Однакова структурна сигнатура підтверджена на кількох репрезентативних сторінках.'
        : assessment?.classification === 'likely_systemic_problem'
          ? 'Однаковий симптом повторюється на кількох репрезентативних сторінках. Спільна причина в CMS або компоненті є гіпотезою, а не підтвердженим фактом.'
          : assessment?.classification === 'individual_url_issue'
            ? 'Спільну шаблонну причину не встановлено; перевірте цю сторінку окремо.'
            : 'Проблему на цій сторінці підтверджено, але її першопричину не встановлено.';
    const classification = classifyCheckResult({
      check: finding.check,
      ...(finding.affectedUrls[0] ? { url: finding.affectedUrls[0] } : {}),
      status: finding.status,
      severity: finding.severity,
      classification: {
        ...(finding.resultClass ? { resultClass: finding.resultClass } : {}),
        ...(finding.confidence ? { confidence: finding.confidence } : {}),
        ...(finding.visibility ? { visibility: finding.visibility } : {}),
      },
    });
    return {
      id: JSON.stringify([
        finding.check,
        finding.category,
        finding.scope,
        finding.severity,
        finding.status,
        finding.resultClass,
        finding.message,
        finding.recommendation,
      ]),
      checks: [finding.check],
      title: finding.message,
      explanation: finding.message,
      recommendedAction: finding.recommendation,
      severity: finding.severity,
      scope: finding.scope,
      disposition: resolveDisposition(classification.resultClass),
      resultClass: classification.resultClass,
      confidence: classification.confidence,
      visibility: classification.visibility,
      observationConfidence:
        finding.status === 'failed' ? ('confirmed' as const) : ('insufficient_data' as const),
      causeConfidence,
      representativeUrl,
      similarUrls,
      affectedUrlCount: finding.affectedUrls.length,
      evidence: finding.evidence,
      ...(pageGroup ? { pageGroup } : {}),
      causeNote,
    };
  });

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
      insufficientDataChecks: checkResults.filter((result) => result.status === 'insufficient_data')
        .length,
      criticalProblemChecks: checkResults.filter(
        (result) => classifyCheckResult(result).resultClass === 'critical_problem',
      ).length,
      seriousProblemChecks: checkResults.filter(
        (result) => classifyCheckResult(result).resultClass === 'serious_problem',
      ).length,
      recommendationChecks: checkResults.filter(
        (result) => classifyCheckResult(result).resultClass === 'recommendation',
      ).length,
      heuristicSignalChecks: checkResults.filter(
        (result) => classifyCheckResult(result).resultClass === 'heuristic_signal',
      ).length,
      coverageNoteChecks: checkResults.filter(
        (result) => classifyCheckResult(result).resultClass === 'coverage_note',
      ).length,
      informationChecks: checkResults.filter(
        (result) => classifyCheckResult(result).resultClass === 'information',
      ).length,
      findingGroups: findings.length,
      affectedPages: affectedPages.size,
    },
    healthScore,
    sitemapCoverage,
    ...(input.sitemapProfile ? { sitemapProfile: input.sitemapProfile } : {}),
    ...(siteDiagnostics ? { siteDiagnostics } : {}),
    findings,
    actionableIssues,
    relationshipRootCauses,
    recommendations,
  };
}
