import { z } from 'zod';

export const ieaPageRoleSchema = z.enum([
  'home',
  'category_listing',
  'product_detail',
  'article',
  'service_detail',
  'contact',
  'about_organization',
  'other',
  'unknown',
]);
export type IeaPageRole = z.infer<typeof ieaPageRoleSchema>;

export const ieaSiteTypeSchema = z.enum([
  'ecommerce',
  'blog_media',
  'corporate',
  'service',
  'mixed',
  'unknown',
]);
export type IeaSiteType = z.infer<typeof ieaSiteTypeSchema>;

export const ieaConfidenceBandSchema = z.enum(['high', 'medium', 'low', 'unsupported']);
export type IeaConfidenceBand = z.infer<typeof ieaConfidenceBandSchema>;

export const ieaEvidenceFamilySchema = z.enum([
  'structured_semantic_data',
  'main_content_semantics',
  'role_specific_content_facts',
  'breadcrumb_hierarchy_context',
  'internal_link_relationships',
  'url_path_structure',
]);
export type IeaEvidenceFamily = z.infer<typeof ieaEvidenceFamilySchema>;

export const ieaEvidencePolaritySchema = z.enum(['supports', 'contradicts']);
export type IeaEvidencePolarity = z.infer<typeof ieaEvidencePolaritySchema>;

export const ieaFactSourceSchema = z.enum([
  'json_ld',
  'microdata',
  'rdfa',
  'legacy_aggregate',
  'main_content',
  'structured_relationship',
  'url_path',
]);
export type IeaFactSource = z.infer<typeof ieaFactSourceSchema>;

export const ieaExtractionCompletenessStateSchema = z.enum(['complete', 'partial', 'unknown']);
export type IeaExtractionCompletenessState = z.infer<typeof ieaExtractionCompletenessStateSchema>;

export const ieaExtractionCompletenessSchema = z.object({
  document: ieaExtractionCompletenessStateSchema,
  structuredData: ieaExtractionCompletenessStateSchema,
  mainContent: ieaExtractionCompletenessStateSchema,
}).strict();
export type IeaExtractionCompleteness = z.infer<typeof ieaExtractionCompletenessSchema>;

export const ieaRoleEvidenceSchema = z.object({
  family: ieaEvidenceFamilySchema,
  signalId: z.string().min(1),
  polarity: ieaEvidencePolaritySchema,
  contribution: z.number().int().min(0).max(25),
  penalty: z.number().int().min(0).max(25).optional(),
  sourceObservationId: z.string().min(1),
  sourceUrl: z.string().url(),
  explanation: z.string().min(1),
  factKey: z.string().min(1).optional(),
  contradictionKey: z.string().min(1).optional(),
  provenance: z.array(ieaFactSourceSchema).min(1).optional(),
}).strict().superRefine((value, context) => {
  if (value.polarity === 'contradicts' && value.contribution !== 0) {
    context.addIssue({
      code: 'custom',
      path: ['contribution'],
      message: 'Contradicting evidence cannot add a positive contribution.',
    });
  }
  if (value.polarity === 'supports' && (value.penalty ?? 0) > 0) {
    context.addIssue({
      code: 'custom',
      path: ['penalty'],
      message: 'Contradiction penalties require contradicting evidence.',
    });
  }
  if ((value.penalty ?? 0) > 0 && !value.contradictionKey) {
    context.addIssue({
      code: 'custom',
      path: ['contradictionKey'],
      message: 'A contradiction penalty requires a stable contradiction key.',
    });
  }
});
export type IeaRoleEvidence = z.infer<typeof ieaRoleEvidenceSchema>;

export const ieaRoleCandidateSchema = z.object({
  role: ieaPageRoleSchema.exclude(['unknown']),
  rawScore: z.number().int().min(0).max(90),
  normalizedScore: z.number().int().min(0).max(100),
  confidence: ieaConfidenceBandSchema,
  evidenceFamilies: z.array(ieaEvidenceFamilySchema),
  independentEvidenceGroups: z.array(z.string().min(1)),
  evidence: z.array(ieaRoleEvidenceSchema),
}).strict().superRefine((value, context) => {
  const expected = value.normalizedScore >= 80
    ? 'high'
    : value.normalizedScore >= 65
      ? 'medium'
      : value.normalizedScore >= 50
        ? 'low'
        : 'unsupported';
  if (value.confidence !== expected) {
    context.addIssue({
      code: 'custom',
      path: ['confidence'],
      message: 'Confidence band must match the normalized score range.',
    });
  }
  if (value.normalizedScore !== Math.round((value.rawScore / 90) * 100)) {
    context.addIssue({
      code: 'custom',
      path: ['normalizedScore'],
      message: 'Normalized score must be derived from the active raw-score ceiling.',
    });
  }
  if (new Set(value.independentEvidenceGroups).size !== value.independentEvidenceGroups.length) {
    context.addIssue({
      code: 'custom',
      path: ['independentEvidenceGroups'],
      message: 'Independent evidence groups must be unique.',
    });
  }
});
export type IeaRoleCandidate = z.infer<typeof ieaRoleCandidateSchema>;

export const ieaRoleAbstentionReasonSchema = z.enum([
  'below_selection_threshold',
  'insufficient_independent_families',
  'candidate_margin_too_small',
  'unresolved_contradiction',
  'incomplete_evidence',
  'no_supported_candidate',
  'other_requires_qualification',
]);
export type IeaRoleAbstentionReason = z.infer<typeof ieaRoleAbstentionReasonSchema>;

export const ieaPageRoleAssessmentSchema = z.object({
  pageUrl: z.string().url(),
  scoringPolicyVersion: z.string().min(1),
  selectedRole: ieaPageRoleSchema,
  confidence: ieaConfidenceBandSchema,
  normalizedScore: z.number().int().min(0).max(100),
  candidates: z.array(ieaRoleCandidateSchema),
  abstentionReason: ieaRoleAbstentionReasonSchema.nullable(),
  hardGatesPassed: z.boolean(),
}).strict().superRefine((value, context) => {
  const expectedConfidence = value.selectedRole === 'unknown'
    ? 'unsupported'
    : value.normalizedScore >= 80
      ? 'high'
      : value.normalizedScore >= 65
        ? 'medium'
        : value.normalizedScore >= 50
          ? 'low'
          : 'unsupported';
  if (value.confidence !== expectedConfidence) {
    context.addIssue({
      code: 'custom',
      path: ['confidence'],
      message: 'Confidence band must match the normalized score range.',
    });
  }
  if (value.selectedRole === 'unknown' && value.abstentionReason === null) {
    context.addIssue({
      code: 'custom',
      path: ['abstentionReason'],
      message: 'An unknown page role must include an explicit abstention reason.',
    });
  }
  if (value.selectedRole === 'unknown' && value.hardGatesPassed) {
    context.addIssue({
      code: 'custom',
      path: ['hardGatesPassed'],
      message: 'An abstained assessment cannot report that all hard gates passed.',
    });
  }
  if (value.selectedRole !== 'unknown' && (value.normalizedScore < 65 || (value.confidence !== 'high' && value.confidence !== 'medium') || !value.hardGatesPassed || value.abstentionReason !== null)) {
    context.addIssue({
      code: 'custom',
      path: ['hardGatesPassed'],
      message: 'A selected page role must pass every hard gate and have no abstention reason.',
    });
  }
});
export type IeaPageRoleAssessment = z.infer<typeof ieaPageRoleAssessmentSchema>;

export const ieaSiteTypeRuleEvidenceSchema = z.object({
  ruleId: z.string().min(1),
  qualifies: z.boolean(),
  sourceObservationIds: z.array(z.string().min(1)),
  sourceUrls: z.array(z.string().url()),
  explanation: z.string().min(1),
}).strict();
export type IeaSiteTypeRuleEvidence = z.infer<typeof ieaSiteTypeRuleEvidenceSchema>;

export const ieaSiteTypeAssessmentSchema = z.object({
  selectedType: ieaSiteTypeSchema,
  qualifyingTypes: z.array(ieaSiteTypeSchema.exclude(['mixed', 'unknown'])),
  rules: z.array(ieaSiteTypeRuleEvidenceSchema),
  samplePageCount: z.number().int().nonnegative(),
  inventoryComplete: z.boolean(),
}).strict().superRefine((value, context) => {
  const uniqueTypes = new Set(value.qualifyingTypes);
  if (uniqueTypes.size !== value.qualifyingTypes.length) {
    context.addIssue({
      code: 'custom',
      path: ['qualifyingTypes'],
      message: 'Qualifying site types must be unique.',
    });
  }
  const expected = uniqueTypes.size >= 2
    ? 'mixed'
    : uniqueTypes.size === 1
      ? value.qualifyingTypes[0]
      : 'unknown';
  if (value.selectedType !== expected) {
    context.addIssue({
      code: 'custom',
      path: ['selectedType'],
      message: 'Selected site type must follow the deterministic qualification rules.',
    });
  }
});
export type IeaSiteTypeAssessment = z.infer<typeof ieaSiteTypeAssessmentSchema>;

export const ieaRoleCoverageStateSchema = z.enum([
  'not_observed',
  'not_selected_budget',
  'selected_not_analyzed',
  'analyzed',
  'partially_analyzed',
]);
export type IeaRoleCoverageState = z.infer<typeof ieaRoleCoverageStateSchema>;

export const ieaRoleCoverageSchema = z.object({
  role: ieaPageRoleSchema.exclude(['unknown']),
  state: ieaRoleCoverageStateSchema,
  observedUrlCount: z.number().int().nonnegative(),
  selectedUrlCount: z.number().int().nonnegative(),
  analyzedUrlCount: z.number().int().nonnegative(),
}).strict();
export type IeaRoleCoverage = z.infer<typeof ieaRoleCoverageSchema>;

export const ieaCheckDispositionSchema = z.enum([
  'error',
  'warning',
  'recommendation',
  'not_applicable',
  'insufficient_data',
]);
export type IeaCheckDisposition = z.infer<typeof ieaCheckDispositionSchema>;

export const ieaFindingSchema = z.object({
  checkId: z.string().regex(/^iea\./),
  matrixVersion: z.string().min(1),
  pageUrl: z.string().url(),
  pageRole: ieaPageRoleSchema,
  confidence: ieaConfidenceBandSchema,
  disposition: ieaCheckDispositionSchema,
  message: z.string().min(1),
  evidence: z.array(ieaRoleEvidenceSchema),
  affectedUrls: z.array(z.string().url()),
  reason: z.string().nullable(),
  rootCauseId: z.string().min(1).nullable(),
}).strict();
export type IeaFinding = z.infer<typeof ieaFindingSchema>;

export const ieaOutcomeSchema = z.enum(['completed', 'insufficient_data', 'failed']);
export type IeaOutcome = z.infer<typeof ieaOutcomeSchema>;

export const intelligentExpressAuditResultSchema = z.object({
  schemaVersion: z.literal('1.0'),
  policyVersion: z.string().min(1),
  matrixVersion: z.string().min(1),
  generatedAt: z.string().datetime(),
  outcome: ieaOutcomeSchema,
  provisional: z.boolean(),
  inventory: z.object({
    discoveredHtmlUrlCount: z.number().int().nonnegative(),
    eligibleObservedUrlCount: z.number().int().nonnegative(),
    selectedUrlCount: z.number().int().min(0).max(25),
    analyzedUrlCount: z.number().int().min(0).max(25),
    inventoryComplete: z.boolean(),
    skippedHreflangGroupCount: z.number().int().nonnegative(),
  }).strict(),
  siteType: ieaSiteTypeAssessmentSchema,
  pageRoles: z.array(ieaPageRoleAssessmentSchema),
  roleCoverage: z.array(ieaRoleCoverageSchema),
  findings: z.array(ieaFindingSchema),
  limitations: z.array(z.string().min(1)),
}).strict();
export type IntelligentExpressAuditResult = z.infer<typeof intelligentExpressAuditResultSchema>;
