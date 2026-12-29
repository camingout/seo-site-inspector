import { classifyCheckResult, type AnalyzedPageSnapshot } from '@seo-inspector/analysis-engine';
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
        AnalyzedPageSnap...[truncated]