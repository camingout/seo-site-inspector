export const PACKAGE_NAME = '@seo-inspector/pro-analysis';

export { buildProRouteModel, deriveUrlHierarchyCandidates, toProPageFacts } from './route-model.js';
export type {
  ProBreadcrumbFact,
  ProBreadcrumbSource,
  ProHreflangFact,
  ProPageFacts,
  ProRouteCandidate,
  ProRouteEvidence,
  ProRouteEvidenceSource,
  ProRouteModel,
  ProRouteVerification,
} from './types.js';

export { buildProRouteGraph } from './graph-traversal.js';
export { analyzeProCrossPageRelationships } from './cross-page-analysis.js';
export type {
  ProCrossPageAnalysisResult,
  ProPageAnalysisCoverage,
  ProRelationshipEvidence,
  ProSitemapPresence,
} from './cross-page-analysis.js';
export { analyzeProDeepPatterns } from './deep-analysis.js';
export type {
  ProDeepAnalysisAffectedPage,
  ProDeepAnalysisResult,
  ProRelationshipRootCauseGroup,
  ProTemplatePattern,
} from './deep-analysis.js';
export type {
  ProPreflightFailure,
  ProPreflightResult,
  ProPreflightSuccess,
  ProFetchedRoutePage,
  ProGraphEdge,
  ProGraphFinding,
  ProGraphNode,
  ProGraphNodeKind,
  ProRouteGraph,
  ProCrossPageContext,
  ProRouteGraphOptions,
  ProRouteGraphCheckpoint,
  ProRouteQueueItem,
} from './graph-traversal.js';

export { createProRoutePageFetcher } from './page-fetcher.js';
export type { ProRoutePageFetcherOptions, ProRouteDocumentFetcher } from './page-fetcher.js';

export { runProPreflight, toProPreflightResult } from './preflight.js';
export type {
  ProPreflightExecutionResult,
  ProPreflightExecutionSuccess,
  ProPreflightOptions,
  ProRootVariantOutcome,
  ProRootVersionResolution,
} from './preflight.js';

export { runProRouteAnalysis } from './engine.js';
export type { ProRouteAnalysisOptions, ProRouteAnalysisResult } from './engine.js';

export { toProRouteAnalysisReport } from './report.js';
export type { ProRouteAnalysisReport } from './report.js';
