import type {
  ProGraphEdge,
  ProGraphFinding,
  ProGraphNode,
  ProRouteGraph,
} from './graph-traversal.js';
import type { ProRouteAnalysisResult } from './engine.js';
import type { ProRootVariantOutcome } from './preflight.js';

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
  };
}

function summarize(nodes: readonly ProGraphNode[], edges: readonly ProGraphEdge[], findings: readonly ProGraphFinding[]) {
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
  };
}

export function toProRouteAnalysisReport(result: ProRouteAnalysisResult): ProRouteAnalysisReport {
  const preflight = result.preflight;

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
      execution: null,
      summary: summarize([], [], []),
    };
  }

  const graph = result.graph;
  if (!graph) {
    throw new Error('A successful Pro preflight must include a route graph');
  }

  return {
    schemaVersion: '1',
    status: graph.stats.truncated || graph.stats.failedPages > 0 ? 'partial' : 'completed',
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
    execution: {
      limits: graph.limits,
      stats: graph.stats,
      stopReasons: graph.stopReasons,
    },
    summary: summarize(graph.nodes, graph.edges, graph.findings),
  };
}
