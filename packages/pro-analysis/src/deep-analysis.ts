import { normalizeUrl } from '@seo-inspector/crawler';
import type { ProCrossPageAnalysisResult } from './cross-page-analysis.js';
import type { ProRelationshipEvidence } from './cross-page-analysis.js';
import type { ProFetchedRoutePage, ProGraphNode, ProRouteGraph } from './graph-traversal.js';

type PageCheck = NonNullable<ProFetchedRoutePage['pageAnalysis']>['checkResults'][number];
type RelationshipCheck = ProCrossPageAnalysisResult['checkResults'][number];
type FindingSeverity = PageCheck['severity'];

export interface ProDeepAnalysisAffectedPage {
  url: string;
  check: string;
  message: string;
  evidence: Record<string, unknown>;
}

export interface ProTemplatePattern {
  id: string;
  title: string;
  confidence: 'hypothesis';
  confidenceScore: number;
  severity: FindingSeverity;
  checkCode: string;
  templateFamily: {
    type: NonNullable<ProGraphNode['templateType']>;
    basis: 'structural_fingerprint' | 'page_role' | 'shared_symptoms';
    fingerprint: readonly string[];
    pageCount: number;
    affectedPageCount: number;
    coverage: number;
    averageClassifierConfidence: number;
    sampleUrls: readonly string[];
    evidence: readonly string[];
  };
  affectedPages: readonly ProDeepAnalysisAffectedPage[];
}

export interface ProRelationshipRootCauseGroup {
  id: string;
  title: string;
  confidence: 'confirmed' | 'hypothesis';
  confidenceScore: number;
  severity: FindingSeverity;
  checkCodes: readonly string[];
  sourceUrls: readonly string[];
  targetUrls: readonly string[];
  affectedPages: readonly string[];
  supportingFindings: readonly {
    check: string;
    url: string;
    message: string;
    evidence: Record<string, unknown>;
  }[];
}

export interface ProRelationshipDependencyPattern {
  id: string;
  title: string;
  confidence: 'hypothesis';
  confidenceScore: number;
  severity: FindingSeverity;
  rootCauseId: string;
  targetUrl: string;
  sourceUrls: readonly string[];
  affectedPages: readonly string[];
  relationshipTypes: readonly ProRelationshipEvidence['relation'][];
  /** Relationships whose source and target fetch states are both verified. */
  verifiedEndpointRelationshipCount: number;
  supportingFindings: readonly {
    check: string;
    url: string;
    message: string;
    evidence: Record<string, unknown>;
  }[];
  supportingRelationships: readonly ProRelationshipEvidence[];
}

export interface ProDeepAnalysisResult {
  status: 'completed' | 'partial' | 'insufficient_data';
  analyzedPages: number;
  templatePatterns: readonly ProTemplatePattern[];
  relationshipRootCauses: readonly ProRelationshipRootCauseGroup[];
  relationshipDependencies: readonly ProRelationshipDependencyPattern[];
  totalGroups: number;
  confirmedRootCauses: number;
  hypotheses: number;
}

const severityRank: Record<FindingSeverity, number> = {
  critical: 5,
  error: 4,
  warning: 3,
  notice: 2,
  recommendation: 1,
};

function strongestSeverity(values: readonly FindingSeverity[]): FindingSeverity {
  return values.reduce(
    (strongest, current) => (severityRank[current] > severityRank[strongest] ? current : strongest),
    'recommendation',
  );
}

function rounded(value: number): number {
  return Number(value.toFixed(2));
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values.filter(Boolean))].sort((left, right) => left.localeCompare(right));
}

function familyKey(node: ProGraphNode): string | null {
  if (!node.templateType) return null;
  const hasConfidentRole = node.templateType !== 'unknown' && (node.templateConfidence ?? 0) >= 0.6;
  const fingerprint = hasConfidentRole ? uniqueSorted(node.templateFingerprint ?? []) : [];
  return JSON.stringify([hasConfidentRole ? node.templateType : 'unknown', fingerprint]) ?? null;
}

function nodeForPage(
  page: ProFetchedRoutePage,
  nodesByRequestedUrl: ReadonlyMap<string, ProGraphNode>,
  nodesByUrl: ReadonlyMap<string, ProGraphNode>,
): ProGraphNode | undefined {
  return (
    nodesByRequestedUrl.get(page.requestedUrl) ??
    nodesByUrl.get(page.finalUrl) ??
    nodesByUrl.get(page.requestedUrl)
  );
}

function analyzeTemplatePatterns(
  graph: ProRouteGraph,
  pages: readonly ProFetchedRoutePage[],
): ProTemplatePattern[] {
  const nodesByRequestedUrl = new Map(graph.nodes.map((node) => [node.requestedUrl, node]));
  const nodesByUrl = new Map(graph.nodes.map((node) => [node.url, node]));
  const families = new Map<string, { node: ProGraphNode; pages: ProFetchedRoutePage[] }>();

  for (const page of pages) {
    if (!page.pageAnalysis) continue;
    const node = nodeForPage(page, nodesByRequestedUrl, nodesByUrl);
    if (!node || node.fetchState !== 'verified') continue;
    const key = familyKey(node);
    if (!key) continue;
    const family = families.get(key) ?? { node, pages: [] };
    family.pages.push(page);
    families.set(key, family);
  }

  const patterns: ProTemplatePattern[] = [];
  for (const [key, family] of families) {
    const checksByCode = new Map<string, ProDeepAnalysisAffectedPage[]>();
    for (const page of family.pages) {
      const pageUrl = page.finalUrl || page.requestedUrl;
      for (const check of page.pageAnalysis?.checkResults ?? []) {
        // Standard checks remain authoritative. Deep analysis only correlates
        // their failed page-level results; it does not rerun or reinterpret them.
        if (check.scope !== 'page' || check.status !== 'failed') continue;
        const affected = checksByCode.get(check.check) ?? [];
        if (!affected.some((item) => item.url === pageUrl)) {
          affected.push({
            url: pageUrl,
            check: check.check,
            message: check.message,
            evidence: check.evidence,
          });
        }
        checksByCode.set(check.check, affected);
      }
    }

    const hasConfidentRole =
      family.node.templateType !== 'unknown' && (family.node.templateConfidence ?? 0) >= 0.6;
    const fingerprint = hasConfidentRole ? uniqueSorted(family.node.templateFingerprint ?? []) : [];
    const basis = !hasConfidentRole
      ? 'shared_symptoms'
      : fingerprint.length > 0
        ? 'structural_fingerprint'
        : 'page_role';
    const familyType = hasConfidentRole ? family.node.templateType! : 'unknown';
    const classifierConfidences = family.pages
      .map((page) => nodeForPage(page, nodesByRequestedUrl, nodesByUrl)?.templateConfidence)
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    const averageClassifierConfidence = classifierConfidences.length
      ? rounded(
          classifierConfidences.reduce((total, value) => total + value, 0) /
            classifierConfidences.length,
        )
      : 0;
    const familyEvidence = uniqueSorted([
      ...family.pages.flatMap(
        (page) => nodeForPage(page, nodesByRequestedUrl, nodesByUrl)?.templateEvidence ?? [],
      ),
      ...fingerprint,
    ]);

    for (const [checkCode, affectedPages] of checksByCode) {
      if (affectedPages.length < 2) continue;
      const coverage = rounded(affectedPages.length / family.pages.length);
      // Even a strong structural match is a likely shared construction issue,
      // not proof of a common CMS/template root cause.
      const confidenceScore = rounded(
        Math.min(
          0.95,
          averageClassifierConfidence * 0.55 +
            coverage * 0.35 +
            (basis === 'structural_fingerprint' ? 0.05 : 0),
        ),
      );
      const checkResults = family.pages.flatMap((page) =>
        (page.pageAnalysis?.checkResults ?? []).filter(
          (check) =>
            check.scope === 'page' && check.status === 'failed' && check.check === checkCode,
        ),
      );
      const id = 'template-pattern:' + key + ':' + checkCode;
      patterns.push({
        id,
        title: affectedPages[0]?.message ?? 'Повторювана проблема ' + checkCode,
        confidence: 'hypothesis',
        confidenceScore,
        severity: strongestSeverity(checkResults.map((check) => check.severity)),
        checkCode,
        templateFamily: {
          type: familyType,
          basis,
          fingerprint,
          pageCount: family.pages.length,
          affectedPageCount: affectedPages.length,
          coverage,
          averageClassifierConfidence,
          sampleUrls: uniqueSorted(
            family.pages.map((page) => page.finalUrl || page.requestedUrl),
          ).slice(0, 5),
          evidence: familyEvidence,
        },
        affectedPages: affectedPages.sort((left, right) => left.url.localeCompare(right.url)),
      });
    }
  }

  return patterns.sort(
    (left, right) =>
      severityRank[right.severity] - severityRank[left.severity] || left.id.localeCompare(right.id),
  );
}

function evidenceUrls(evidence: Record<string, unknown>, property: string): string[] {
  const value = evidence[property];
  if (typeof value === 'string') return [value];
  return asStringArray(value);
}

function normalizeEvidenceUrl(value: string): string | null {
  try {
    return normalizeUrl(value);
  } catch {
    return null;
  }
}

function analyzeRelationshipDependencies(
  checks: readonly RelationshipCheck[],
  relationships: readonly ProRelationshipEvidence[],
): ProRelationshipDependencyPattern[] {
  const groups = new Map<
    string,
    { rootCauseId: string; targetUrl: string; findings: RelationshipCheck[] }
  >();

  for (const check of checks) {
    if (check.status !== 'failed') continue;

    const rootCauseId = asString(check.evidence.rootCauseId);
    const targetCandidates = [
      asString(check.evidence.targetFinalUrl),
      asString(check.evidence.targetUrl),
      asString(check.evidence.canonicalFinalUrl),
      asString(check.evidence.canonicalUrl),
      asString(check.evidence.hreflangUrl),
      asString(check.evidence.redirectedUrl),
      asString(check.evidence.finalUrl),
    ];
    const targetUrl = targetCandidates.find((value): value is string => value !== null);
    if (!rootCauseId || !targetUrl) continue;

    const targetIdentity = normalizeEvidenceUrl(targetUrl);
    if (!targetIdentity) continue;

    const key = rootCauseId + '|' + targetIdentity;
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, { rootCauseId, targetUrl, findings: [check] });
      continue;
    }

    const duplicate = existing.findings.some(
      (item) => item.check === check.check && item.url === check.url,
    );
    if (!duplicate) existing.findings.push(check);
  }

  const results: ProRelationshipDependencyPattern[] = [];
  for (const [key, group] of groups) {
    const targetIdentity = normalizeEvidenceUrl(group.targetUrl);
    if (!targetIdentity) continue;

    const sourceByIdentity = new Map<string, string>();
    for (const finding of group.findings) {
      const sourceUrl = asString(finding.evidence.sourceUrl) ?? finding.url;
      const sourceIdentity = normalizeEvidenceUrl(sourceUrl);
      if (sourceIdentity && sourceIdentity !== targetIdentity) {
        sourceByIdentity.set(sourceIdentity, sourceUrl);
      }
    }
    if (sourceByIdentity.size < 2) continue;

    const sourceIdentities = new Set(sourceByIdentity.keys());
    const supportingRelationships = relationships.filter((relationship) => {
      const sourceIdentity = normalizeEvidenceUrl(relationship.from);
      const declaredTargetIdentity = normalizeEvidenceUrl(relationship.to);
      const finalTargetIdentity = relationship.targetFinalUrl
        ? normalizeEvidenceUrl(relationship.targetFinalUrl)
        : null;
      const targetMatches =
        declaredTargetIdentity === targetIdentity || finalTargetIdentity === targetIdentity;

      return (
        sourceIdentity !== null &&
        sourceIdentities.has(sourceIdentity) &&
        targetMatches &&
        relationship.sourceState === 'verified' &&
        relationship.targetState === 'verified'
      );
    });

    const verifiedSources = new Set<string>();
    for (const relationship of supportingRelationships) {
      const sourceIdentity = normalizeEvidenceUrl(relationship.from);
      if (sourceIdentity) verifiedSources.add(sourceIdentity);
    }
    // A shared target is a meaningful Pro dependency only when at least two
    // distinct source pages and the target have verified fetch states in the graph.
    if (verifiedSources.size < 2) continue;

    const sourceUrls = uniqueSorted(
      [...verifiedSources].map((identity) => sourceByIdentity.get(identity) ?? identity),
    );
    const relationshipTypes = [
      ...new Set(supportingRelationships.map((relationship) => relationship.relation)),
    ].sort((left, right) => left.localeCompare(right));
    const confidenceScore = rounded(
      Math.min(
        0.85,
        0.5 +
          (verifiedSources.size >= 3 ? 0.1 : 0) +
          (relationshipTypes.length > 1 ? 0.05 : 0) +
          (supportingRelationships.length >= 3 ? 0.1 : 0),
      ),
    );

    const supportingFindings = group.findings
      .filter((finding) => {
        const sourceUrl = asString(finding.evidence.sourceUrl) ?? finding.url;
        const sourceIdentity = normalizeEvidenceUrl(sourceUrl);
        return sourceIdentity !== null && verifiedSources.has(sourceIdentity);
      })
      .map((finding) => ({
        check: finding.check,
        url: finding.url,
        message: finding.message,
        evidence: finding.evidence,
      }))
      .sort(
        (left, right) => left.url.localeCompare(right.url) || left.check.localeCompare(right.check),
      );
    const affectedPages = uniqueSorted([...sourceUrls, group.targetUrl]);

    results.push({
      id: 'relationship-dependency:' + key,
      title: 'Кілька сторінок залежать від однієї проблемної URL-цілі',
      confidence: 'hypothesis',
      confidenceScore,
      severity: strongestSeverity(group.findings.map((finding) => finding.severity)),
      rootCauseId: group.rootCauseId,
      targetUrl: group.targetUrl,
      sourceUrls,
      affectedPages,
      relationshipTypes,
      verifiedEndpointRelationshipCount: supportingRelationships.length,
      supportingFindings,
      supportingRelationships: supportingRelationships.sort(
        (left, right) =>
          left.from.localeCompare(right.from) ||
          left.relation.localeCompare(right.relation) ||
          left.to.localeCompare(right.to),
      ),
    });
  }

  return results.sort(
    (left, right) =>
      severityRank[right.severity] - severityRank[left.severity] || left.id.localeCompare(right.id),
  );
}

function analyzeRelationshipRootCauses(
  checks: readonly RelationshipCheck[],
): ProRelationshipRootCauseGroup[] {
  const groups = new Map<string, RelationshipCheck[]>();
  for (const check of checks) {
    if (check.status !== 'failed') continue;
    const rootCauseId = asString(check.evidence.rootCauseId);
    if (!rootCauseId) continue;
    const group = groups.get(rootCauseId) ?? [];
    group.push(check);
    groups.set(rootCauseId, group);
  }

  const results: ProRelationshipRootCauseGroup[] = [];
  for (const [id, findings] of groups) {
    // A confirmed group must contain explicit cause evidence. Consequence-only
    // findings describe downstream symptoms and cannot establish the root cause.
    const confirmed = findings.every(
      (finding) =>
        finding.evidence.confidence === 'confirmed' &&
        finding.evidence.relationshipRole === 'cause',
    );
    const sourceUrls = uniqueSorted(
      findings.flatMap((finding) => {
        const references = Array.isArray(finding.evidence.references)
          ? finding.evidence.references
          : [];
        return [
          ...evidenceUrls(finding.evidence, 'sourceUrl'),
          ...evidenceUrls(finding.evidence, 'sourceSitemap'),
          ...evidenceUrls(finding.evidence, 'sitemapUrl'),
          ...references.flatMap((reference) =>
            reference && typeof reference === 'object'
              ? [asString((reference as Record<string, unknown>).sourceUrl) ?? '']
              : [],
          ),
        ];
      }),
    );
    const targetUrls = uniqueSorted(
      findings.flatMap((finding) => [
        ...evidenceUrls(finding.evidence, 'targetUrl'),
        ...evidenceUrls(finding.evidence, 'targetFinalUrl'),
        ...evidenceUrls(finding.evidence, 'canonicalUrl'),
        ...evidenceUrls(finding.evidence, 'canonicalFinalUrl'),
        ...evidenceUrls(finding.evidence, 'hreflangUrl'),
        ...evidenceUrls(finding.evidence, 'redirectedUrl'),
        ...evidenceUrls(finding.evidence, 'finalUrl'),
        ...(Array.isArray(finding.evidence.references)
          ? finding.evidence.references.flatMap((reference) =>
              reference && typeof reference === 'object'
                ? [
                    asString((reference as Record<string, unknown>).declaredUrl) ?? '',
                    asString((reference as Record<string, unknown>).targetUrl) ?? '',
                  ]
                : [],
            )
          : []),
      ]),
    );
    const affectedPages = uniqueSorted([
      ...sourceUrls,
      ...targetUrls,
      ...findings.map((finding) => finding.url),
    ]);
    const confidenceScore = confirmed
      ? 0.95
      : findings.some((finding) => finding.evidence.confidence === 'unknown')
        ? 0.35
        : 0.65;

    results.push({
      id,
      title: findings[0]?.message ?? id,
      confidence: confirmed ? 'confirmed' : 'hypothesis',
      confidenceScore,
      severity: strongestSeverity(findings.map((finding) => finding.severity)),
      checkCodes: uniqueSorted(findings.map((finding) => finding.check)),
      sourceUrls,
      targetUrls,
      affectedPages,
      supportingFindings: findings
        .map((finding) => ({
          check: finding.check,
          url: finding.url,
          message: finding.message,
          evidence: finding.evidence,
        }))
        .sort(
          (left, right) =>
            left.url.localeCompare(right.url) || left.check.localeCompare(right.check),
        ),
    });
  }

  return results.sort(
    (left, right) =>
      severityRank[right.severity] - severityRank[left.severity] || left.id.localeCompare(right.id),
  );
}

/**
 * Adds Pro-only correlation and root-cause grouping on top of shared results.
 * It performs no fetching and never creates a second interpretation of a
 * standard SEO check.
 */
export function analyzeProDeepPatterns(
  graph: ProRouteGraph,
  crossPageAnalysis: ProCrossPageAnalysisResult,
): ProDeepAnalysisResult {
  const pages = graph.checkpoint?.fetchedPages ?? [];
  const analyzedPages = pages.filter((page) => page.pageAnalysis != null).length;
  const templatePatterns = analyzeTemplatePatterns(graph, pages);
  const relationshipRootCauses = analyzeRelationshipRootCauses(crossPageAnalysis.checkResults);
  const relationshipDependencies = analyzeRelationshipDependencies(
    crossPageAnalysis.checkResults,
    crossPageAnalysis.relationshipEvidence,
  );
  const totalGroups =
    templatePatterns.length + relationshipRootCauses.length + relationshipDependencies.length;
  const confirmedRootCauses = relationshipRootCauses.filter(
    (group) => group.confidence === 'confirmed',
  ).length;
  const hypotheses = totalGroups - confirmedRootCauses;

  let status: ProDeepAnalysisResult['status'];
  if (analyzedPages === 0) {
    status = 'insufficient_data';
  } else if (
    graph.stats.truncated ||
    graph.stats.failedPages > 0 ||
    pages.some((page) => page.pageFacts !== null && page.pageAnalysis == null) ||
    crossPageAnalysis.status !== 'completed'
  ) {
    status = 'partial';
  } else {
    status = 'completed';
  }

  return {
    status,
    analyzedPages,
    templatePatterns,
    relationshipRootCauses,
    relationshipDependencies,
    totalGroups,
    confirmedRootCauses,
    hypotheses,
  };
}
