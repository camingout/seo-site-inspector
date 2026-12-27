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
