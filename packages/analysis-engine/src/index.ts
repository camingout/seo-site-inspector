export const PACKAGE_NAME = '@seo-inspector/analysis-engine';

export { analyzeCrawledPages, analyzeParsedPage } from './analyze.js';
export { classifyCheckResult } from '@seo-inspector/checks-engine';
export { calculateHealthScore, resolveScoreModule } from '@seo-inspector/scoring-engine';
export type {
  HealthScoreResult,
  ScoringCheckResult,
  ScoreModuleId,
} from '@seo-inspector/scoring-engine';
export type { CheckResultClassification } from '@seo-inspector/checks-engine';
export {
  analyzeCrawlResult,
  extractAffectedSourceUrls,
  resolveRelationshipScoringOwner,
} from './analyze-crawl.js';
export { analyzeUrlRelationships } from './relationship-analyzer.js';
export { analyzeSeoRelationshipDependencies } from './relationship-analyzer.js';
export type {
  AnalyzeUrlRelationshipsInput,
  RelationshipPageSnapshot,
  RelationshipParsedPageSnapshot,
} from './relationship-analyzer.js';
export {
  createUrlIdentityIndex,
  normalizeUrlIdentity,
  resolveUrlIdentity,
} from './url-identity.js';
export type { UrlIdentityIndex, UrlIdentityPage } from './url-identity.js';
export type { AnalyzeCrawlResultInput } from './analyze-crawl.js';
export { toCheckContext } from './crawler-adapter.js';
export type {
  AnalyzedPageSnapshot,
  AnalyzeCrawledPagesInput,
  AuditAnalysisResult,
  IeaShadowCrawlEvaluation,
} from './types.js';

export {
  extractIeaFacts,
  getIeaExtractionCompleteness,
  mergeIeaFacts,
  toIeaRoleEvidence,
} from './intelligent-express/fact-extractor.js';
export { extractIeaPageSnapshot } from './intelligent-express/snapshot-extractor.js';
export { assessIeaLanguages } from './intelligent-express/language-assessment.js';
export { resolveIeaObservedLinks } from './intelligent-express/observed-link-relationships.js';
export type {
  IeaObservedLinkStatus,
  IeaObservedLinkRelationship,
  ResolveIeaObservedLinksInput,
  IeaObservedLinkResolution,
} from './intelligent-express/observed-link-relationships.js';
export type {
  IeaLanguagePageInput,
  IeaLanguageAssessment,
  IeaLanguageAlternateAssessment,
  IeaLanguageAlternateStatus,
  IeaMultilingualEvidenceStatus,
} from './intelligent-express/language-assessment.js';
export type {
  ExtractIeaPageSnapshotInput,
  IeaExtractedPageSnapshot,
} from './intelligent-express/snapshot-extractor.js';
export type {
  ExtractIeaFactsInput,
  IeaExtractedFact,
} from './intelligent-express/fact-extractor.js';
export {
  createIeaFactIdentity,
  getIeaFactCardinality,
  getIeaFactOwnership,
  getIeaEvidenceFamilyCalibration,
  getIeaEvidenceIndependenceGroups,
  isIeaQualifyingEvidenceFamily,
  IEA_FACT_OWNERSHIP_POLICY_VERSION,
  ieaEvidenceFamilyCalibration,
  ieaFactFamilyOwnership,
  ieaFactPredicateCardinality,
} from './intelligent-express/fact-identity.js';
export type {
  IeaEvidenceUse,
  IeaFactCardinality,
  IeaFactOwnership,
  IeaFactScope,
} from './intelligent-express/fact-identity.js';

export { assessIeaStructuralPage } from './intelligent-express/structural-classifier.js';
export { assessIeaTextContent } from './intelligent-express/text-content-classifier.js';
export { assessIeaPageRoleEvidence } from './intelligent-express/page-role-evidence.js';
export { assessIeaPageRoleCandidates } from './intelligent-express/page-role-assessor.js';
export { assessIeaPageRoleSnapshot } from './intelligent-express/page-role-runtime.js';
export type {
  AssessIeaPageRoleSnapshotInput,
  IeaPageRoleRuntimeEvaluation,
} from './intelligent-express/page-role-runtime.js';
export {
  IEA_PAGE_ROLE_SCORING_POLICY_VERSION,
  scoreIeaPageRoleEvidence,
} from './intelligent-express/page-role-scoring-policy.js';
export type {
  IeaPageRoleEvidenceBundle,
  IeaPageRoleEvidenceCandidate,
  IeaPageRoleEvidenceObservation,
} from './intelligent-express/page-role-evidence.js';
export type {
  IeaPageRoleScoringInput,
  IeaPageRoleEvidenceContribution,
} from './intelligent-express/page-role-assessor.js';
export type {
  AssessIeaTextContentInput,
  IeaTextContentSpan,
  IeaTextSignal,
  IeaTextContentAssessment,
  IeaTextAssessmentDisposition,
  IeaTextLanguage,
} from './intelligent-express/text-content-classifier.js';
export type {
  IeaStructuralRoleHint,
  IeaStructuralAssessmentStatus,
  IeaStructuralPageAssessment,
} from './intelligent-express/structural-classifier.js';

export {
  IEA_REPRESENTATIVE_URL_BUDGET,
  selectIeaRoleRepresentatives,
} from './intelligent-express/representative-selector.js';
export type {
  IeaRepresentativePageInput,
  IeaRepresentativeRole,
  IeaRoleRepresentativeSelection,
  IeaRepresentativeSelection,
} from './intelligent-express/representative-selector.js';
