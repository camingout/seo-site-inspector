import type { IeaEvidenceFamily, IeaFactSource } from '@seo-inspector/shared';

/**
 * Versioned, source-independent ownership for normalized IEA fact predicates.
 * This map assigns facts to families only; it contains no scoring weights.
 */
export const IEA_FACT_OWNERSHIP_POLICY_VERSION = '2026-12-26.v5';

/**
 * Calibration eligibility is intentionally separate from numeric scoring.
 * Only the first three families can satisfy the classifier's qualifying-family
 * gate. Context families may corroborate a candidate but cannot qualify it alone.
 */
export const ieaEvidenceFamilyCalibration = {
  structured_semantic_data: { use: 'qualifying', independenceGroup: 'structured_semantic_data' },
  main_content_semantics: { use: 'qualifying', independenceGroup: 'main_content_semantics' },
  role_specific_content_facts: { use: 'qualifying', independenceGroup: 'role_specific_content_facts' },
  breadcrumb_hierarchy_context: { use: 'supporting_only', independenceGroup: 'breadcrumb_hierarchy_context' },
  internal_link_relationships: { use: 'supporting_only', independenceGroup: 'internal_link_relationships' },
  url_path_structure: { use: 'supporting_only', independenceGroup: 'url_path_structure' },
} as const satisfies Record<IeaEvidenceFamily, { use: 'qualifying' | 'supporting_only'; independenceGroup: IeaEvidenceFamily }>;

export type IeaEvidenceUse = 'qualifying' | 'supporting_only' | 'inactive';

export function getIeaEvidenceFamilyCalibration(family: IeaEvidenceFamily) {
  return ieaEvidenceFamilyCalibration[family];
}

export function isIeaQualifyingEvidenceFamily(family: IeaEvidenceFamily): boolean {
  return ieaEvidenceFamilyCalibration[family].use === 'qualifying';
}

/**
 * Families are not automatically independent when their observations come
 * from the same underlying representation. In particular, schema type and
 * role-specific properties extracted from the same structured-data markup
 * must not count as two independent sources.
 */
export function getIeaEvidenceIndependenceGroups(
  family: IeaEvidenceFamily,
  provenance: readonly IeaFactSource[] = [],
): string[] {
  const structuredSources = new Set<IeaFactSource>([
    'json_ld',
    'microdata',
    'rdfa',
    'legacy_aggregate',
  ]);
  const groups = new Set<string>();
  const hasStructuredMarkup = provenance.some((source) => structuredSources.has(source));
  const hasVisibleMainContent = provenance.includes('main_content');

  if (
    family === 'structured_semantic_data'
    || (hasStructuredMarkup && family === 'role_specific_content_facts')
    || (hasStructuredMarkup && family === 'main_content_semantics')
  ) {
    groups.add('structured_markup');
  }
  if (family === 'role_specific_content_facts' && provenance.includes('dom_structure')) {
    groups.add('visible_dom_structure');
  }
  if (family === 'main_content_semantics' || hasVisibleMainContent) {
    groups.add('visible_main_content');
  }

  // Missing provenance must not manufacture independence between role facts.
  // Keep unattributed role facts together until their source is established.
  if (groups.size === 0) {
    groups.add(
      family === 'role_specific_content_facts'
        ? 'unattributed_role_specific_content_facts'
        : ieaEvidenceFamilyCalibration[family].independenceGroup,
    );
  }
  return [...groups].sort();
}

export type IeaFactScope = 'page' | 'site_entity';
export type IeaFactOwnership = IeaEvidenceFamily | 'inactive';
export type IeaFactCardinality = 'single' | 'multiple';

export const ieaFactFamilyOwnership = {
  schema_type: 'structured_semantic_data',
  primary_entity_type_conflict: 'structured_semantic_data',
  organization_identity: 'structured_semantic_data',
  website_identity: 'structured_semantic_data',
  structured_entity_property: 'structured_semantic_data',
  organization_name: 'structured_semantic_data',
  organization_url: 'structured_semantic_data',
  organization_legal_name: 'structured_semantic_data',
  organization_description: 'structured_semantic_data',
  organization_logo: 'structured_semantic_data',
  organization_same_as: 'structured_semantic_data',
  website_name: 'structured_semantic_data',
  website_url: 'structured_semantic_data',
  website_in_language: 'structured_semantic_data',
  website_publisher: 'structured_semantic_data',
  service_provider_entity: 'structured_semantic_data',

  main_landmark: 'main_content_semantics',
  main_heading_h1: 'main_content_semantics',
  main_heading_h2: 'main_content_semantics',
  main_heading_h3: 'main_content_semantics',
  main_heading_h4: 'main_content_semantics',
  main_heading_h5: 'main_content_semantics',
  main_heading_h6: 'main_content_semantics',

  product_identity: 'role_specific_content_facts',
  listing_item_count: 'role_specific_content_facts',
  listing_item_name: 'role_specific_content_facts',
  listing_item_url: 'role_specific_content_facts',
  product_name: 'role_specific_content_facts',
  offer_price: 'role_specific_content_facts',
  offer_currency: 'role_specific_content_facts',
  offer_availability: 'role_specific_content_facts',
  article_author: 'role_specific_content_facts',
  article_date: 'role_specific_content_facts',
  article_body_presence: 'role_specific_content_facts',
  service_proposition: 'role_specific_content_facts',
  service_provider: 'role_specific_content_facts',
  contact_method: 'role_specific_content_facts',
  contact_point: 'role_specific_content_facts',

  breadcrumb_target: 'breadcrumb_hierarchy_context',
  breadcrumb_item: 'breadcrumb_hierarchy_context',
  breadcrumb_position: 'breadcrumb_hierarchy_context',

  main_content_link_target: 'internal_link_relationships',
  listing_detail_relationship: 'internal_link_relationships',

  url_directory: 'url_path_structure',
  url_language_prefix: 'url_path_structure',

  repeated_meaningful_template_structure: 'inactive',
} as const satisfies Record<string, IeaFactOwnership>;

export function getIeaFactOwnership(predicate: string): IeaFactOwnership | null {
  return ieaFactFamilyOwnership[predicate as keyof typeof ieaFactFamilyOwnership] ?? null;
}

/** Predicates that may legitimately have several distinct values on one page. */
export const ieaFactPredicateCardinality = {
  schema_type: 'multiple',
  organization_same_as: 'multiple',
  website_in_language: 'multiple',
  service_provider_entity: 'multiple',
  listing_item_name: 'multiple',
  listing_item_url: 'multiple',
  main_content_link_target: 'multiple',
  contact_method: 'multiple',
  contact_point: 'multiple',
  breadcrumb_item: 'multiple',
  breadcrumb_position: 'multiple',
  url_directory: 'multiple',
} as const satisfies Record<string, IeaFactCardinality>;

export function getIeaFactCardinality(predicate: string): IeaFactCardinality {
  return ieaFactPredicateCardinality[predicate as keyof typeof ieaFactPredicateCardinality] ?? 'single';
}

const URL_VALUE_PREDICATES = new Set([
  'organization_url',
  'organization_logo',
  'website_url',
  'service_provider_entity',
  'breadcrumb_target',
  'main_content_link_target',
]);

function normalizeFactValue(value: string, scope: IeaFactScope, predicate: string): string {
  const normalized = value.trim().replace(/\s+/g, ' ');
  if (scope === 'site_entity') return normalized;

  // URL paths are case-sensitive. Normalize URL syntax (scheme/host/default
  // port) without lowercasing path, query, or fragment components.
  if (URL_VALUE_PREDICATES.has(predicate)) {
    try {
      return new URL(normalized).toString();
    } catch {
      // Preserve case when a URL-valued observation is malformed; do not
      // silently collapse distinct values into one fact identity.
      return normalized;
    }
  }

  // Parent path segments are also case-sensitive even though they are not
  // complete URLs. Their family is contextual, but their identity must remain
  // faithful to the observed path.
  if (predicate === 'url_directory') return normalized;
  return normalized.toLowerCase();
}

/**
 * Identity is independent of extraction representation. Equivalent visible,
 * JSON-LD, Microdata, RDFa or metadata observations share the same fact key.
 */
export function createIeaFactIdentity(input: {
  scope: IeaFactScope;
  subject: string;
  predicate: string;
  value: string;
}): { factKey: string; contradictionKey: string | null } {
  const subject = input.subject.trim();
  const predicate = input.predicate.trim();
  if (!subject || !predicate) {
    throw new Error('IEA fact identity requires a non-empty subject and predicate.');
  }

  return {
    factKey: JSON.stringify([input.scope, subject, predicate, normalizeFactValue(input.value, input.scope, predicate)]),
    // Multiple schema types can coexist (for example Product and WebPage);
    // their presence alone must never be interpreted as a contradiction.
    contradictionKey: getIeaFactCardinality(predicate) === 'single'
      ? JSON.stringify([input.scope, subject, predicate])
      : null,
  };
}
