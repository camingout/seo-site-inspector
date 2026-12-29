import {
  calculateHealthScore,
  classifyCheckResult,
  resolveScoreModule,
  type AnalyzedPageSnapshot,
  type HealthScoreResult,
  type ScoreModuleId,
  type ScoringCheckResult,
} from '@seo-inspector/analysis-engine';
import type {
  ProGraphEdge,
  ProGraphFinding,
  ProGraphNode,
  ProRouteGraph,
} from './graph-traversal.js';
import type { ProRouteAnalysisResult } from './engine.js';
import type { ProRootVariantOutcome } from './preflight.js';
import type { ProCrossPageAnalysisResult } from './cross-page-analysis.js';
import type { ProDeepAnalysisResult } from './deep-analysis.js';

export interface ProRouteAnalysisReport {
  schemaVersion: '1';
  status: 'blocked' | 'completed' | 'partial';
  request: {
    submittedUrl: string;
    derivedRoot: string | null;
    primaryOrigin: string | null;
    normalizedTerminalUrl: string | null;
    finalTerminalUrl: string | null;
  };
  preflight: {
    passed: boolean;
    stopReason: string | null;
    rootVariants: readonly ProRootVariantOutcome[];
    terminalRedirectChain: readonly { from: string; to: string; status: number }[];
  };
  graph: null | {
    nodes: readonly ProGraphNode[];
    edges: readonly ProGraphEdge[];
    findings: readonly ProGraphFinding[];
  };
  discovery: {
    candidatePages: number;
    fetchedPages: number;
    unavailablePages: number;
    notFetchedPages: number;
    notFetchedCandidates: readonly { url: string; reason: string }[];
    selectionPolicy: string;
    templateFamilies: readonly {
      type: NonNullable<ProGraphNode['templateType']>;
      pageCount: number;
      averageConfidence: number;
      sampleUrls: readonly string[];
      evidence: readonly string[];
    }[];
  };
  pageAnalysis: {
    fetchedPages: number;
    analyzedPages: number;
    incompletePages: number;
    totalFindings: number;
    pages: readonly {
      requestedUrl: string;
      finalUrl: string;
      httpStatus: number | null;
      contentType: string | null;
      analysisStatus: 'completed' | 'incomplete';
      context: AnalyzedPageSnapshot['context'] | null;
      checkResults: Array<
        AnalyzedPageSnapshot['checkResults'][number] & ReturnType<typeof classifyCheckResult>
      >;
      failureReason: string | null;
    }[];
  };
  crossPageAnalysis: ProCrossPageAnalysisResult;
  deepAnalysis: ProDeepAnalysisResult;
  /** Score for the subset of fetched Pro pages that completed standard page analysis. */
  healthScore: HealthScoreResult | null;
  healthScoreScope: null | {
    fetchedPages: number;
    analyzedPages: number;
    incompletePages: number;
  };
  execution: null | {
    limits: ProRouteGraph['limits'];
    stats: ProRouteGraph['stats'];
    stopReasons: readonly string[];
  };
  summary: {
    nodes: number;
    verifiedNodes: number;
    unavailableNodes: number;
    notFetchedNodes: number;
    verifiedRelationships: number;
    declaredRelationships: number;
    candidateRelationships: number;
    conflictingRelationships: number;
    languageRelationships: number;
    findings: number;
    errorFindings: number;
    warningFindings: number;
    crossPageFindings: number;
    crossPageErrorFindings: number;
    crossPageWarningFindings: number;
    deepAnalysisGroups: number;
    templatePatternGroups: number;
    relationshipRootCauseGroups: number;
    confirmedRootCauses: number;
    deepAnalysisHypotheses: number;
  };
}

function summarize(
  nodes: readonly ProGraphNode[],
  edges: readonly ProGraphEdge[],
  findings: readonly ProGraphFinding[],
  crossPageChecks: ProCrossPageAnalysisResult['checkResults'] = [],
  deepAnalysis: ProDeepAnalysisResult = {
    status: 'insufficient_data',
    analyzedPages: 0,
    templatePatterns: [],
    relationshipRootCauses: [],
    totalGroups: 0,
    confirmedRootCauses: 0,
    hypotheses: 0,
  },
) {
  return {
    nodes: nodes.length,
    verifiedNodes: nodes.filter((node) => node.fetchState === 'verified').length,
    unavailableNodes: nodes.filter((node) => node.fetchState === 'unavailable').length,
    notFetchedNodes: nodes.filter((node) => node.fetchState === 'not_fetched').length,
    verifiedRelationships: edges.filter((edge) => edge.verification === 'verified').length,
    declaredRelationships: edges.filter((edge) => edge.verification === 'declared').length,
    candidateRelationships: edges.filter((edge) => edge.verification === 'candidate').length,
    conflictingRelationships: edges.filter((edge) => edge.verification === 'conflict').length,
    languageRelationships: edges.filter((edge) => edge.relation === 'hreflang').length,
    findings: findings.length,
    errorFindings: findings.filter((finding) => finding.severity === 'error').length,
    warningFindings: findings.filter((finding) => finding.severity === 'warning').length,
    crossPageFindings: crossPageChecks.filter(
      (check) => check.status === 'failed' || check.status === 'insufficient_data',
    ).length,
    crossPageErrorFindings: crossPageChecks.filter((check) => check.severity === 'error').length,
    crossPageWarningFindings: crossPageChecks.filter((check) => check.severity === 'warning')
      .length,
    deepAnalysisGroups: deepAnalysis.totalGroups,
    templatePatternGroups: deepAnalysis.templatePatterns.length,
    relationshipRootCauseGroups: deepAnalysis.relationshipRootCauses.length,
    confirmedRootCauses: deepAnalysis.confirmedRootCauses,
    deepAnalysisHypotheses: deepAnalysis.hypotheses,
  };
}

type ProScoringSourceResult = AnalyzedPageSnapshot['checkResults'][number];

function toProScoringResult(result: ProScoringSourceResult): ScoringCheckResult {
  const classification = classifyCheckResult(result);
  const rawSignalTypes = result.evidence.signalTypes;
  const signalTypes = Array.isArray(rawSignalTypes)
    ? rawSignalTypes.filter((value): value is string => typeof value === 'string')
    : [];
  let scoringOwner: ScoreModuleId | null = resolveScoreModule(result.category) ?? null;

  if (result.check === 'seo_relationship_redirected_url') {
    scoringOwner = signalTypes.includes('canonical')
      ? 'canonical'
      : signalTypes.includes('hreflang')
        ? 'international_seo'
        : null;
  } else if (
    result.check === 'sitemap_url_http_status' ||
    result.check === 'sitemap_url_noindex'
  ) {
    scoringOwner = 'sitemap';
  } else if (result.check === 'sitemap_url_canonical_mismatch') {
    scoringOwner = 'canonical';
  } else if (result.check === 'sitemap_url_fetchability') {
    scoringOwner =
      result.evidence.skipClassification === 'robots_disallow' ||
      result.evidence.skipClassification === 'robots_forbidden'
        ? 'crawlability_indexability'
        : null;
  } else if (
    result.check === 'sitemap_truncated' ||
    result.check === 'crawl_blocked' ||
    result.check === 'crawl_skipped_urls' ||
    result.check === 'html_extraction_incomplete'
  ) {
    scoringOwner = null;
  }

  const evidenceUrls = Array.isArray(result.evidence.affectedUrls)
    ? result.evidence.affectedUrls.filter((value): value is string => typeof value === 'string')
    : Array.isArray(result.evidence.references)
      ? result.evidence.references.flatMap((reference) => {
          if (!reference || typeof reference !== 'object' || Array.isArray(reference)) return [];
          const sourceUrl = (reference as Record<string, unknown>).sourceUrl;
          return typeof sourceUrl === 'string' ? [sourceUrl] : [];
        })
      : [];
  const scoringGroupId = result.evidence.rootCauseId;

  return {
    check: result.check,
    category: result.category,
    scope: result.scope,
    severity: result.severity,
    status: result.status,
    url: result.url,
    resultClass: classification.resultClass,
    scoringEligibility: classification.scoringEligibility,
    scoringOwner,
    ...(typeof scoringGroupId === 'string' && scoringGroupId.trim()
      ? { scoringGroupId }
      : {}),
    ...(evidenceUrls.length > 0 ? { affectedUrls: [...new Set(evidenceUrls)] } : {}),
    ...(typeof result.evidence.affectedRatio === 'number'
      ? { affectedRatio: result.evidence.affectedRatio }
      : {}),
  };
}

export function toProRouteAnalysisReport(result: ProRouteAnalysisResult): ProRouteAnalysisReport {
  const preflight = result.preflight;
  const crossPageAnalysis: ProCrossPageAnalysisResult = result.crossPageAnalysis ?? {
    status: 'insufficient_data',
    analyzedPages: 0,
    totalFindings: 0,
    checkResults: [],
    sitemapInventoryComplete: false,
    sitemapPresence: [],
    robotsOrigins: 0,
  };
  const deepAnalysis: ProDeepAnalysisResult = result.deepAnalysis ?? {
    status: 'insufficient_data',
    analyzedPages: 0,
    templatePatterns: [],
    relationshipRootCauses: [],
    totalGroups: 0,
    confirmedRootCauses: 0,
    hypotheses: 0,
  };

  if (!preflight.ok) {
    return {
      schemaVersion: '1',
      status: 'blocked',
      request: {
        submittedUrl: preflight.submittedUrl,
        derivedRoot: preflight.derivedRoot,
        primaryOrigin: null,
        normalizedTerminalUrl: null,
        finalTerminalUrl: null,
      },
      preflight: {
        passed: false,
        stopReason: preflight.stopReason,
        rootVariants: preflight.rootVariants,
        terminalRedirectChain: [],
      },
      graph: null,
      discovery: {
        candidatePages: 0,
        fetchedPages: 0,
        unavailablePages: 0,
        notFetchedPages: 0,
        notFetchedCandidates: [],
        selectionPolicy: 'blocked_before_discovery',
        templateFamilies: [],
      },
      pageAnalysis: {
        fetchedPages: 0,
        analyzedPages: 0,
        incompletePages: 0,
        totalFindings: 0,
        pages: [],
      },
      crossPageAnalysis,
      deepAnalysis,
      healthScore: null,
      healthScoreScope: null,
      execution: null,
      summary: summarize([], [], [], crossPageAnalysis.checkResults, deepAnalysis),
    };
  }

  const graph = result.graph;
  if (!graph) {
    throw new Error('A successful Pro preflight must include a route graph');
  }

  const checkpoint = graph.checkpoint;
  const fetchedPagesByRequestedUrl = new Map(
    (checkpoint?.fetchedPages ?? []).map((page) => [page.requestedUrl, page]),
  );
  const nodesByRequestedUrl = new Map(graph.nodes.map((node) => [node.requestedUrl, node]));
  const pageAnalysisPages = (checkpoint?.fetchedUrls ?? []).map((requestedUrl) => {
    const page = fetchedPagesByRequestedUrl.get(requestedUrl);
    const node = nodesByRequestedUrl.get(requestedUrl);
    return {
      requestedUrl,
      finalUrl: page?.finalUrl ?? node?.finalUrl ?? requestedUrl,
      httpStatus: page?.status ?? node?.status ?? null,
      contentType: page?.contentType ?? node?.contentType ?? null,
      analysisStatus: page?.pageAnalysis ? ('completed' as const) : ('incomplete' as const),
      context: page?.pageAnalysis?.context ?? null,
      checkResults: (page?.pageAnalysis?.checkResults ?? []).map((check) => ({
        ...check,
        ...classifyCheckResult(check),
      })),
      failureReason: page?.failureReason ?? node?.failureReason ?? null,
    };
  });
  const analyzedPages = pageAnalysisPages.filter(
    (page) => page.analysisStatus === 'completed',
  ).length;
  const scoringResults = [
    ...pageAnalysisPages.flatMap((page) => page.checkResults),
    ...crossPageAnalysis.checkResults,
  ].map(toProScoringResult);
  const healthScore = calculateHealthScore({
    totalPages: analyzedPages,
    results: scoringResults,
  });
  const healthScoreScope = {
    fetchedPages: pageAnalysisPages.length,
    analyzedPages,
    incompletePages: pageAnalysisPages.length - analyzedPages,
  };
  const templateGroups = new Map<NonNullable<ProGraphNode['templateType']>, ProGraphNode[]>();
  for (const node of graph.nodes) {
    if (!node.templateType || node.templateType === 'unknown') continue;
    const group = templateGroups.get(node.templateType) ?? [];
    group.push(node);
    templateGroups.set(node.templateType, group);
  }
  const discovery = {
    candidatePages: graph.nodes.length,
    fetchedPages: graph.nodes.filter(
      (node) => node.fetchState === 'verified' || node.fetchState === 'unavailable',
    ).length,
    unavailablePages: graph.nodes.filter((node) => node.fetchState === 'unavailable').length,
    notFetchedPages: graph.nodes.filter((node) => node.fetchState === 'not_fetched').length,
    notFetchedCandidates: graph.nodes
      .filter((node) => node.fetchState === 'not_fetched')
      .map((node) => ({
        url: node.requestedUrl,
        reason: node.failureReason ?? 'Not fetched during bounded Discovery',
      }))
      .sort((left, right) => left.url.localeCompare(right.url)),
    selectionPolicy: [
      'Evidence-prioritized: hreflang groups, declared breadcrumbs, sitemap entries, internal links,',
      'URL-path candidates, then canonical targets; ties use shallow depth and stable URL order.',
      'Language groups are budgeted atomically.',
    ].join(' '),
    templateFamilies: [...templateGroups.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([type, pages]) => ({
        type,
        pageCount: pages.length,
        averageConfidence: Number(
          (
            pages.reduce((total, node) => total + (node.templateConfidence ?? 0), 0) / pages.length
          ).toFixed(2),
        ),
        sampleUrls: pages.slice(0, 5).map((node) => node.url),
        evidence: [...new Set(pages.flatMap((node) => node.templateEvidence ?? []))].sort(),
      })),
  };
  const totalFindings = pageAnalysisPages.reduce(
    (total, page) =>
      total +
      page.checkResults.filter(
        (check) => check.status === 'failed' || check.status === 'insufficient_data',
      ).length,
    0,
  );

  let reportStatus: ProRouteAnalysisReport['status'] = 'completed';
  if (
    graph.stats.truncated ||
    pageAnalysisPages.some((page) => page.analysisStatus === 'incomplete') ||
    (result.crossPageAnalysis !== undefined && crossPageAnalysis.status !== 'completed') ||
    (result.deepAnalysis !== undefined && deepAnalysis.status !== 'completed')
  ) {
    reportStatus = 'partial';
  }

  return {
    schemaVersion: '1',
    status: reportStatus,
    request: {
      submittedUrl: preflight.submittedUrl,
      derivedRoot: preflight.derivedRoot,
      primaryOrigin: preflight.primaryOrigin,
      normalizedTerminalUrl: preflight.normalizedTerminalUrl,
      finalTerminalUrl: preflight.finalTerminalUrl,
    },
    preflight: {
      passed: true,
      stopReason: null,
      rootVariants: preflight.rootVariants,
      terminalRedirectChain: preflight.terminalRedirectChain,
    },
    graph: {
      nodes: graph.nodes,
      edges: graph.edges,
      findings: graph.findings,
    },
    discovery,
    pageAnalysis: {
      fetchedPages: checkpoint?.fetchedUrls.length ?? 0,
      analyzedPages,
      incompletePages: pageAnalysisPages.length - analyzedPages,
      totalFindings,
      pages: pageAnalysisPages,
    },
    crossPageAnalysis,
    deepAnalysis,
    healthScore,
    healthScoreScope,
    execution: {
      limits: graph.limits,
      stats: graph.stats,
      stopReasons: graph.stopReasons,
    },
    summary: summarize(
      graph.nodes,
      graph.edges,
      graph.findings,
      crossPageAnalysis.checkResults,
      deepAnalysis,
    ),
  };
}
