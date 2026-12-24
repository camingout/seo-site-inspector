export const PACKAGE_NAME = '@seo-inspector/shared';

export {
  auditLifecycleInputSchema,
  auditLifecycleSchema,
  auditReportKindSchema,
  crawlSessionKindSchema,
  crawlSessionStatusSchema,
  deriveAuditLifecycle,
} from './audit-lifecycle.js';
export type {
  AuditLifecycle,
  AuditLifecycleInput,
  AuditReportKind,
  CrawlSessionKind,
  CrawlSessionStatus,
} from './audit-lifecycle.js';
export {
  createPageObservationCacheKey,
  decidePageObservationAccess,
  ownsPageObservationLease,
  pageFetchPolicySchema,
  pageObservationCacheKeyInputSchema,
  pageObservationLeaseSchema,
} from './page-observation.js';
export type {
  PageFetchPolicy,
  PageObservationAccessDecision,
  PageObservationCacheKeyInput,
  PageObservationLease,
} from './page-observation.js';
export {
  deriveSiteDiagnosticInsights,
  diagnosticCollectionStatusSchema,
  domainRegistrationSignalSchema,
  googlePresenceSignalSchema,
  siteDiagnosticInsightSchema,
  siteDiagnosticSignalSchema,
  siteDiagnosticsSchema,
  sitemapFreshnessSignalSchema,
} from './site-diagnostics.js';
export type {
  DiagnosticCollectionStatus,
  DomainRegistrationSignal,
  GooglePresenceSignal,
  SiteDiagnosticInsight,
  SiteDiagnosticSignal,
  SiteDiagnostics,
  SitemapFreshnessSignal,
} from './site-diagnostics.js';

export {
  ieaCheckDispositionSchema,
  ieaConfidenceBandSchema,
  ieaEvidenceFamilySchema,
  ieaEvidencePolaritySchema,
  ieaExtractionCompletenessSchema,
  ieaExtractionCompletenessStateSchema,
  ieaFactSourceSchema,
  ieaFindingSchema,
  ieaOutcomeSchema,
  ieaPageRoleAssessmentSchema,
  ieaPageRoleSchema,
  ieaRoleAbstentionReasonSchema,
  ieaRoleCandidateSchema,
  ieaRoleCoverageSchema,
  ieaRoleCoverageStateSchema,
  ieaRoleEvidenceSchema,
  ieaSiteTypeAssessmentSchema,
  ieaSiteTypeRuleEvidenceSchema,
  ieaSiteTypeSchema,
  intelligentExpressAuditResultSchema,
} from './intelligent-express.js';
export type {
  IeaCheckDisposition,
  IeaConfidenceBand,
  IeaEvidenceFamily,
  IeaEvidencePolarity,
  IeaExtractionCompleteness,
  IeaExtractionCompletenessState,
  IeaFactSource,
  IeaFinding,
  IeaOutcome,
  IeaPageRole,
  IeaPageRoleAssessment,
  IeaRoleAbstentionReason,
  IeaRoleCandidate,
  IeaRoleCoverage,
  IeaRoleCoverageState,
  IeaRoleEvidence,
  IeaSiteType,
  IeaSiteTypeAssessment,
  IeaSiteTypeRuleEvidence,
  IntelligentExpressAuditResult,
} from './intelligent-express.js';
