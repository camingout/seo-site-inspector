/**
 * Deterministic, human-reviewed calibration cases for the future IEA classifier.
 *
 * These are ground-truth scenarios, not scoring rules. They intentionally carry
 * no numeric weights, candidate scores, or family ownership decisions.
 */
export type ClassifierCalibrationFixture = {
  id: string;
  purpose: string;
  scope: 'site' | 'page' | 'invariance' | 'inventory';
  expectedSiteType: 'ecommerce' | 'blog_media' | 'service' | 'corporate' | 'mixed' | 'unknown' | null;
  pages: Array<{
    id: string;
    /** Concrete facts grounded in fields already persisted by ParsedPage. */
    factExamples?: Array<{
      subject: 'page' | 'site_entity';
      predicate: string;
      normalizedValue: string;
      sourceFields: string[];
      provenance: string[];
      identityGroup?: string;
    }>;
    expectedRole: 'home' | 'category_listing' | 'product_detail' | 'article' | 'service_detail' | 'contact' | 'about_organization' | 'other' | 'unknown';
    evidence: string[];
    perturbations?: string[];
    extraction: 'complete' | 'incomplete' | 'failed' | 'redirect_only';
  }>;
  invariants: string[];
};

export const classifierCalibrationFixtures: ClassifierCalibrationFixture[] = [
  {
    id: 'site-clean-ecommerce',
    scope: 'site',
    purpose: 'A conventional store with independently supported category and product pages.',
    expectedSiteType: 'ecommerce',
    pages: [
      { id: 'home', expectedRole: 'home', evidence: ['site_identity', 'core_section_links'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'main_landmark', normalizedValue: 'present', sourceFields: ['mainContent.hasMainLandmark'], provenance: ['main_content'] }] },
      { id: 'category', expectedRole: 'category_listing', evidence: ['main_item_collection', 'category_breadcrumb'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'main_heading_h1', normalizedValue: 'Accessories', sourceFields: ['mainContent.headings[].text'], provenance: ['main_content'] }, { subject: 'page', predicate: 'breadcrumb_target', normalizedValue: 'https://example.test/category/accessories', sourceFields: ['structuredDataRelationships[].targetUrl'], provenance: ['structured_relationship'] }] },
      { id: 'product-a', expectedRole: 'product_detail', evidence: ['main_product_identity', 'price_or_availability', 'product_offer'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'product', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'main_heading_h1', normalizedValue: 'Trail helmet', sourceFields: ['mainContent.headings[].text'], provenance: ['main_content'] }, { subject: 'page', predicate: 'product_name', normalizedValue: 'Trail helmet', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'offer_price', normalizedValue: '129.99', sourceFields: ['jsonLd[].parsed.offers[].price'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'offer_currency', normalizedValue: 'EUR', sourceFields: ['jsonLd[].parsed.offers[].priceCurrency'], provenance: ['json_ld'] }] },
      { id: 'product-b', expectedRole: 'product_detail', evidence: ['main_product_identity', 'price_or_availability'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'product', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'product_name', normalizedValue: 'Adventure gloves', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'offer_price', normalizedValue: '49.00', sourceFields: ['jsonLd[].parsed.offers[].price'], provenance: ['json_ld'] }] },
    ],
    invariants: ['ecommerce_requires_independent_commerce_support'],
  },
  {
    id: 'site-clean-blog-media',
    scope: 'site',
    purpose: 'An editorial site with multiple articles and an editorial listing.',
    expectedSiteType: 'blog_media',
    pages: [
      { id: 'home', expectedRole: 'home', evidence: ['editorial_site_purpose'], extraction: 'complete' },
      { id: 'article-a', expectedRole: 'article', evidence: ['editorial_body', 'author_or_date'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'article', sourceFields: ['structuredData.jsonLdTypes', 'structuredData.microdataTypes'], provenance: ['json_ld', 'microdata'], identityGroup: 'article-type-same-fact' }, { subject: 'page', predicate: 'main_heading_h1', normalizedValue: 'A guide to maintenance', sourceFields: ['mainContent.headings[].text'], provenance: ['main_content'] }, { subject: 'page', predicate: 'article_author', normalizedValue: 'Alex Smith', sourceFields: ['jsonLd[].parsed.author'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'article_date', normalizedValue: '2026-10-12', sourceFields: ['jsonLd[].parsed.datePublished'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'article_body_presence', normalizedValue: 'present', sourceFields: ['jsonLd[].parsed.articleBody'], provenance: ['json_ld'] }] },
      { id: 'article-b', expectedRole: 'article', evidence: ['editorial_body', 'article_metadata'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'article', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'article_author', normalizedValue: 'Jamie Lee', sourceFields: ['jsonLd[].parsed.author'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'article_date', normalizedValue: '2026-11-03', sourceFields: ['jsonLd[].parsed.datePublished'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'article_body_presence', normalizedValue: 'present', sourceFields: ['jsonLd[].parsed.articleBody'], provenance: ['json_ld'] }] },
      { id: 'listing', expectedRole: 'category_listing', evidence: ['editorial_item_collection'], extraction: 'complete' },
    ],
    invariants: ['blog_media_requires_independent_editorial_support'],
  },
  {
    id: 'site-clean-service',
    scope: 'site',
    purpose: 'A service-led site with multiple distinct service pages and provider context.',
    expectedSiteType: 'service',
    pages: [
      { id: 'home', expectedRole: 'home', evidence: ['provider_identity'], extraction: 'complete' },
      { id: 'service-a', expectedRole: 'service_detail', evidence: ['service_proposition', 'provider_context'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'service', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'main_heading_h1', normalizedValue: 'Motorcycle maintenance', sourceFields: ['mainContent.headings[].text'], provenance: ['main_content'] }, { subject: 'page', predicate: 'service_proposition', normalizedValue: 'Motorcycle maintenance and repair', sourceFields: ['jsonLd[].parsed.description'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'service_provider', normalizedValue: 'Moto Workshop', sourceFields: ['jsonLd[].parsed.provider.name'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'contact_method', normalizedValue: 'email', sourceFields: ['jsonLd[].parsed.provider.contactPoint[].email'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'contact_point', normalizedValue: 'email:service@example.test', sourceFields: ['jsonLd[].parsed.provider.contactPoint[].email'], provenance: ['json_ld'] }] },
      { id: 'service-b', expectedRole: 'service_detail', evidence: ['service_proposition', 'booking_action'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'service', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'service_proposition', normalizedValue: 'Motorcycle inspection and setup', sourceFields: ['jsonLd[].parsed.description'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'service_provider', normalizedValue: 'Moto Workshop', sourceFields: ['jsonLd[].parsed.provider.name'], provenance: ['json_ld'] }] },
      { id: 'contact', expectedRole: 'contact', evidence: ['main_contact_methods'], extraction: 'complete' },
    ],
    invariants: ['service_requires_distinct_service_evidence'],
  },
  {
    id: 'site-small-corporate-brochure',
    scope: 'site',
    purpose: 'A small three-page brochure site; low URL count must not prevent corporate qualification.',
    expectedSiteType: 'corporate',
    pages: [
      { id: 'home', expectedRole: 'home', evidence: ['site_identity', 'organization_identity'], extraction: 'complete', factExamples: [
        { subject: 'site_entity', predicate: 'website_name', normalizedValue: 'Example Corporation', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'website_url', normalizedValue: 'https://example.test/', sourceFields: ['jsonLd[].parsed.url'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'organization_name', normalizedValue: 'Example Corporation', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'organization_legal_name', normalizedValue: 'Example Corporation Ltd', sourceFields: ['jsonLd[].parsed.legalName'], provenance: ['json_ld'] },
      ] },
      { id: 'about', expectedRole: 'about_organization', evidence: ['organization_history_or_mission'], extraction: 'complete' },
      { id: 'contact', expectedRole: 'contact', evidence: ['main_contact_methods'], extraction: 'complete' },
    ],
    invariants: ['corporate_does_not_require_large_url_count'],
  },
  {
    id: 'site-mixed-balanced',
    scope: 'site',
    purpose: 'Commerce and editorial sections independently meet their respective qualification rules.',
    expectedSiteType: 'mixed',
    pages: [
      { id: 'product-a', expectedRole: 'product_detail', evidence: ['main_product_identity', 'price_or_availability'], extraction: 'complete' },
      { id: 'product-b', expectedRole: 'product_detail', evidence: ['main_product_identity', 'offer_relationship'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'product', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'product_name', normalizedValue: 'Adventure gloves', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'offer_price', normalizedValue: '49.00', sourceFields: ['jsonLd[].parsed.offers[].price'], provenance: ['json_ld'] }] },
      { id: 'article-a', expectedRole: 'article', evidence: ['editorial_body', 'author_or_date'], extraction: 'complete' },
      { id: 'article-b', expectedRole: 'article', evidence: ['editorial_body', 'article_metadata'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'article', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'article_author', normalizedValue: 'Jamie Lee', sourceFields: ['jsonLd[].parsed.author'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'article_date', normalizedValue: '2026-11-03', sourceFields: ['jsonLd[].parsed.datePublished'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'article_body_presence', normalizedValue: 'present', sourceFields: ['jsonLd[].parsed.articleBody'], provenance: ['json_ld'] }] },
    ],
    invariants: ['each_mixed_candidate_qualifies_independently'],
  },
  {
    id: 'site-mixed-imbalanced-commerce-service',
    scope: 'site',
    purpose: 'A large commerce section and a smaller service section both qualify; volume imbalance cannot erase service.',
    expectedSiteType: 'mixed',
    pages: [
      { id: 'product-a', expectedRole: 'product_detail', evidence: ['main_product_identity', 'price_or_availability'], extraction: 'complete' },
      { id: 'product-b', expectedRole: 'product_detail', evidence: ['main_product_identity', 'offer_relationship'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'product', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'product_name', normalizedValue: 'Adventure gloves', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'offer_price', normalizedValue: '49.00', sourceFields: ['jsonLd[].parsed.offers[].price'], provenance: ['json_ld'] }] },
      { id: 'product-c', expectedRole: 'product_detail', evidence: ['main_product_identity', 'price_or_availability'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'product', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'product_name', normalizedValue: 'Touring boots', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'offer_availability', normalizedValue: 'InStock', sourceFields: ['jsonLd[].parsed.offers[].availability'], provenance: ['json_ld'] }] },
      { id: 'service-a', expectedRole: 'service_detail', evidence: ['service_proposition', 'provider_context'], extraction: 'complete' },
      { id: 'service-b', expectedRole: 'service_detail', evidence: ['service_proposition', 'booking_action'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'service', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'service_proposition', normalizedValue: 'Motorcycle inspection and setup', sourceFields: ['jsonLd[].parsed.description'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'service_provider', normalizedValue: 'Moto Workshop', sourceFields: ['jsonLd[].parsed.provider.name'], provenance: ['json_ld'] }] },
    ],
    invariants: ['page_count_dominance_does_not_suppress_qualifying_type'],
  },
  {
    id: 'site-mixed-blog-media-service',
    scope: 'site',
    purpose: 'Editorial and service sections independently qualify; neither specialist type suppresses the other.',
    expectedSiteType: 'mixed',
    pages: [
      { id: 'article-a', expectedRole: 'article', evidence: ['editorial_body', 'author_or_date'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'article', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_author', normalizedValue: 'Alex Smith', sourceFields: ['jsonLd[].parsed.author'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_body_presence', normalizedValue: 'present', sourceFields: ['jsonLd[].parsed.articleBody'], provenance: ['json_ld'] },
      ] },
      { id: 'article-b', expectedRole: 'article', evidence: ['editorial_body', 'article_metadata'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'article', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_date', normalizedValue: '2026-11-03', sourceFields: ['jsonLd[].parsed.datePublished'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_body_presence', normalizedValue: 'present', sourceFields: ['jsonLd[].parsed.articleBody'], provenance: ['json_ld'] },
      ] },
      { id: 'service-a', expectedRole: 'service_detail', evidence: ['service_proposition', 'provider_context'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'service', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'service_proposition', normalizedValue: 'Motorcycle maintenance and repair', sourceFields: ['jsonLd[].parsed.description'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'service_provider', normalizedValue: 'Moto Workshop', sourceFields: ['jsonLd[].parsed.provider.name'], provenance: ['json_ld'] },
      ] },
      { id: 'service-b', expectedRole: 'service_detail', evidence: ['service_proposition', 'booking_action'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'service', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'service_proposition', normalizedValue: 'Motorcycle inspection and setup', sourceFields: ['jsonLd[].parsed.description'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'service_provider', normalizedValue: 'Moto Workshop', sourceFields: ['jsonLd[].parsed.provider.name'], provenance: ['json_ld'] },
      ] },
    ],
    invariants: ['each_mixed_candidate_qualifies_independently', 'blog_media_and_service_can_coexist'],
  },
  {
    id: 'site-mixed-all-specialist-types',
    scope: 'site',
    purpose: 'Commerce, editorial, and service sections all independently qualify and therefore produce a mixed site.',
    expectedSiteType: 'mixed',
    pages: [
      { id: 'product-a', expectedRole: 'product_detail', evidence: ['main_product_identity', 'price_or_availability'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'product', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'product_name', normalizedValue: 'Trail helmet', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'offer_price', normalizedValue: '129.99', sourceFields: ['jsonLd[].parsed.offers[].price'], provenance: ['json_ld'] },
      ] },
      { id: 'product-b', expectedRole: 'product_detail', evidence: ['main_product_identity', 'offer_relationship'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'product', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'product_name', normalizedValue: 'Adventure gloves', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'offer_price', normalizedValue: '49.00', sourceFields: ['jsonLd[].parsed.offers[].price'], provenance: ['json_ld'] },
      ] },
      { id: 'article-a', expectedRole: 'article', evidence: ['editorial_body', 'author_or_date'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'article', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_author', normalizedValue: 'Alex Smith', sourceFields: ['jsonLd[].parsed.author'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_body_presence', normalizedValue: 'present', sourceFields: ['jsonLd[].parsed.articleBody'], provenance: ['json_ld'] },
      ] },
      { id: 'article-b', expectedRole: 'article', evidence: ['editorial_body', 'article_metadata'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'article', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_date', normalizedValue: '2026-11-03', sourceFields: ['jsonLd[].parsed.datePublished'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_body_presence', normalizedValue: 'present', sourceFields: ['jsonLd[].parsed.articleBody'], provenance: ['json_ld'] },
      ] },
      { id: 'service-a', expectedRole: 'service_detail', evidence: ['service_proposition', 'provider_context'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'service', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'service_proposition', normalizedValue: 'Motorcycle maintenance and repair', sourceFields: ['jsonLd[].parsed.description'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'service_provider', normalizedValue: 'Moto Workshop', sourceFields: ['jsonLd[].parsed.provider.name'], provenance: ['json_ld'] },
      ] },
      { id: 'service-b', expectedRole: 'service_detail', evidence: ['service_proposition', 'booking_action'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'service', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'service_proposition', normalizedValue: 'Motorcycle inspection and setup', sourceFields: ['jsonLd[].parsed.description'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'service_provider', normalizedValue: 'Moto Workshop', sourceFields: ['jsonLd[].parsed.provider.name'], provenance: ['json_ld'] },
      ] },
    ],
    invariants: ['each_mixed_candidate_qualifies_independently', 'all_qualifying_specialist_types_produce_mixed'],
  },
  {
    id: 'site-corporate-with-ecommerce',
    scope: 'site',
    purpose: 'Organization identity and brochure evidence coexist with independently qualifying commerce; the specialist type wins.',
    expectedSiteType: 'ecommerce',
    pages: [
      { id: 'home', expectedRole: 'home', evidence: ['site_identity', 'organization_identity'], extraction: 'complete', factExamples: [
        { subject: 'site_entity', predicate: 'website_name', normalizedValue: 'Example Corporation', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'website_url', normalizedValue: 'https://example.test/', sourceFields: ['jsonLd[].parsed.url'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'organization_name', normalizedValue: 'Example Corporation', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'organization_legal_name', normalizedValue: 'Example Corporation Ltd', sourceFields: ['jsonLd[].parsed.legalName'], provenance: ['json_ld'] },
      ] },
      { id: 'about', expectedRole: 'about_organization', evidence: ['organization_history_or_mission'], extraction: 'complete' },
      { id: 'product-a', expectedRole: 'product_detail', evidence: ['main_product_identity', 'price_or_availability'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'product', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'product_name', normalizedValue: 'Trail helmet', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'offer_price', normalizedValue: '129.99', sourceFields: ['jsonLd[].parsed.offers[].price'], provenance: ['json_ld'] },
      ] },
      { id: 'product-b', expectedRole: 'product_detail', evidence: ['main_product_identity', 'offer_relationship'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'product', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'product_name', normalizedValue: 'Adventure gloves', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'offer_price', normalizedValue: '49.00', sourceFields: ['jsonLd[].parsed.offers[].price'], provenance: ['json_ld'] },
      ] },
    ],
    invariants: ['corporate_is_fallback_only', 'qualifying_ecommerce_takes_precedence_over_corporate_evidence'],
  },
  {
    id: 'site-corporate-with-blog-media',
    scope: 'site',
    purpose: 'Organization identity and brochure evidence coexist with independently qualifying editorial content; the specialist type wins.',
    expectedSiteType: 'blog_media',
    pages: [
      { id: 'home', expectedRole: 'home', evidence: ['site_identity', 'organization_identity'], extraction: 'complete', factExamples: [
        { subject: 'site_entity', predicate: 'website_name', normalizedValue: 'Example Corporation', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'website_url', normalizedValue: 'https://example.test/', sourceFields: ['jsonLd[].parsed.url'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'organization_name', normalizedValue: 'Example Corporation', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'organization_legal_name', normalizedValue: 'Example Corporation Ltd', sourceFields: ['jsonLd[].parsed.legalName'], provenance: ['json_ld'] },
      ] },
      { id: 'about', expectedRole: 'about_organization', evidence: ['organization_history_or_mission'], extraction: 'complete' },
      { id: 'article-a', expectedRole: 'article', evidence: ['editorial_body', 'author_or_date'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'article', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_author', normalizedValue: 'Alex Smith', sourceFields: ['jsonLd[].parsed.author'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_body_presence', normalizedValue: 'present', sourceFields: ['jsonLd[].parsed.articleBody'], provenance: ['json_ld'] },
      ] },
      { id: 'article-b', expectedRole: 'article', evidence: ['editorial_body', 'article_metadata'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'article', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_date', normalizedValue: '2026-11-03', sourceFields: ['jsonLd[].parsed.datePublished'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_body_presence', normalizedValue: 'present', sourceFields: ['jsonLd[].parsed.articleBody'], provenance: ['json_ld'] },
      ] },
    ],
    invariants: ['corporate_is_fallback_only', 'qualifying_blog_media_takes_precedence_over_corporate_evidence'],
  },
  {
    id: 'site-corporate-with-service',
    scope: 'site',
    purpose: 'Organization identity and brochure evidence coexist with independently qualifying service content; the specialist type wins.',
    expectedSiteType: 'service',
    pages: [
      { id: 'home', expectedRole: 'home', evidence: ['site_identity', 'organization_identity'], extraction: 'complete', factExamples: [
        { subject: 'site_entity', predicate: 'website_name', normalizedValue: 'Example Corporation', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'website_url', normalizedValue: 'https://example.test/', sourceFields: ['jsonLd[].parsed.url'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'organization_name', normalizedValue: 'Example Corporation', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'organization_legal_name', normalizedValue: 'Example Corporation Ltd', sourceFields: ['jsonLd[].parsed.legalName'], provenance: ['json_ld'] },
      ] },
      { id: 'about', expectedRole: 'about_organization', evidence: ['organization_history_or_mission'], extraction: 'complete' },
      { id: 'service-a', expectedRole: 'service_detail', evidence: ['service_proposition', 'provider_context'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'service', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'service_proposition', normalizedValue: 'Motorcycle maintenance and repair', sourceFields: ['jsonLd[].parsed.description'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'service_provider', normalizedValue: 'Moto Workshop', sourceFields: ['jsonLd[].parsed.provider.name'], provenance: ['json_ld'] },
      ] },
      { id: 'service-b', expectedRole: 'service_detail', evidence: ['service_proposition', 'booking_action'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'service', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'service_proposition', normalizedValue: 'Motorcycle inspection and setup', sourceFields: ['jsonLd[].parsed.description'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'service_provider', normalizedValue: 'Moto Workshop', sourceFields: ['jsonLd[].parsed.provider.name'], provenance: ['json_ld'] },
      ] },
    ],
    invariants: ['corporate_is_fallback_only', 'qualifying_service_takes_precedence_over_corporate_evidence'],
  },
  {
    id: 'site-corporate-with-multiple-specialist-types',
    scope: 'site',
    purpose: 'Corporate identity coexists with independently qualifying commerce and editorial sections; multiple specialist types produce mixed.',
    expectedSiteType: 'mixed',
    pages: [
      { id: 'home', expectedRole: 'home', evidence: ['site_identity', 'organization_identity'], extraction: 'complete', factExamples: [
        { subject: 'site_entity', predicate: 'website_name', normalizedValue: 'Example Corporation', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'website_url', normalizedValue: 'https://example.test/', sourceFields: ['jsonLd[].parsed.url'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'organization_name', normalizedValue: 'Example Corporation', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'organization_legal_name', normalizedValue: 'Example Corporation Ltd', sourceFields: ['jsonLd[].parsed.legalName'], provenance: ['json_ld'] },
      ] },
      { id: 'about', expectedRole: 'about_organization', evidence: ['organization_history_or_mission'], extraction: 'complete' },
      { id: 'product-a', expectedRole: 'product_detail', evidence: ['main_product_identity', 'price_or_availability'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'product', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'product_name', normalizedValue: 'Trail helmet', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'offer_price', normalizedValue: '129.99', sourceFields: ['jsonLd[].parsed.offers[].price'], provenance: ['json_ld'] },
      ] },
      { id: 'product-b', expectedRole: 'product_detail', evidence: ['main_product_identity', 'offer_relationship'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'product', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'product_name', normalizedValue: 'Adventure gloves', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'offer_price', normalizedValue: '49.00', sourceFields: ['jsonLd[].parsed.offers[].price'], provenance: ['json_ld'] },
      ] },
      { id: 'article-a', expectedRole: 'article', evidence: ['editorial_body', 'author_or_date'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'article', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_author', normalizedValue: 'Alex Smith', sourceFields: ['jsonLd[].parsed.author'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_body_presence', normalizedValue: 'present', sourceFields: ['jsonLd[].parsed.articleBody'], provenance: ['json_ld'] },
      ] },
      { id: 'article-b', expectedRole: 'article', evidence: ['editorial_body', 'article_metadata'], extraction: 'complete', factExamples: [
        { subject: 'page', predicate: 'schema_type', normalizedValue: 'article', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_date', normalizedValue: '2026-11-03', sourceFields: ['jsonLd[].parsed.datePublished'], provenance: ['json_ld'] },
        { subject: 'page', predicate: 'article_body_presence', normalizedValue: 'present', sourceFields: ['jsonLd[].parsed.articleBody'], provenance: ['json_ld'] },
      ] },
    ],
    invariants: ['corporate_is_fallback_only_when_no_specialist_type_qualifies', 'two_specialist_types_remain_mixed_with_corporate_identity'],
  },
  {
    id: 'site-ecommerce-isolated-service-page',
    scope: 'site',
    purpose: 'One isolated service page cannot make an otherwise qualifying store mixed.',
    expectedSiteType: 'ecommerce',
    pages: [
      { id: 'product-a', expectedRole: 'product_detail', evidence: ['main_product_identity', 'price_or_availability'], extraction: 'complete' },
      { id: 'product-b', expectedRole: 'product_detail', evidence: ['main_product_identity', 'offer_relationship'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'product', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'product_name', normalizedValue: 'Adventure gloves', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'offer_price', normalizedValue: '49.00', sourceFields: ['jsonLd[].parsed.offers[].price'], provenance: ['json_ld'] }] },
      { id: 'service-one-off', expectedRole: 'service_detail', evidence: ['service_proposition'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'service', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'service_proposition', normalizedValue: 'One-off motorcycle consultation', sourceFields: ['jsonLd[].parsed.description'], provenance: ['json_ld'] }] },
    ],
    invariants: ['single_isolated_specialist_page_does_not_qualify_site_type'],
  },
  {
    id: 'page-duplicate-visible-structured-facts',
    scope: 'page',
    purpose: 'Visible and structured representations of the same price/title are one fact, not cross-family votes.',
    expectedSiteType: null,
    pages: [
      { id: 'product', expectedRole: 'product_detail', evidence: ['visible_price', 'structured_price_same_value', 'visible_title', 'structured_title_same_value'], extraction: 'complete' },
    ],
    invariants: ['same_fact_key_contributes_at_most_once', 'representation_count_does_not_inflate_independence'],
  },
  {
    id: 'page-visible-structured-contradiction',
    scope: 'page',
    purpose: 'A visible price that conflicts with structured price remains an explicit contradiction.',
    expectedSiteType: null,
    pages: [
      { id: 'product', expectedRole: 'unknown', evidence: ['visible_price', 'structured_price_conflicting_value'], extraction: 'complete' },
    ],
    invariants: ['one_underlying_conflict_is_penalized_once', 'unresolved_required_conflict_causes_abstention'],
  },
  {
    id: 'page-repeated-semantic-template-inactive',
    scope: 'page',
    purpose: 'Repeated semantic page structure is descriptive only while the template evidence family is inactive.',
    expectedSiteType: null,
    pages: [
      { id: 'page-a', expectedRole: 'unknown', evidence: ['repeated_main_outline'], extraction: 'complete' },
      { id: 'page-b', expectedRole: 'unknown', evidence: ['repeated_main_outline'], extraction: 'complete' },
    ],
    invariants: ['repeated_template_family_contribution_is_zero', 'repetition_does_not_create_role_evidence'],
  },
  {
    id: 'site-editorial-with-isolated-product',
    scope: 'site',
    purpose: 'A single product page inside a qualifying editorial site does not create a mixed site.',
    expectedSiteType: 'blog_media',
    pages: [
      { id: 'article-a', expectedRole: 'article', evidence: ['editorial_body', 'author_or_date'], extraction: 'complete' },
      { id: 'article-b', expectedRole: 'article', evidence: ['editorial_body', 'article_metadata'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'article', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'article_author', normalizedValue: 'Jamie Lee', sourceFields: ['jsonLd[].parsed.author'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'article_date', normalizedValue: '2026-11-03', sourceFields: ['jsonLd[].parsed.datePublished'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'article_body_presence', normalizedValue: 'present', sourceFields: ['jsonLd[].parsed.articleBody'], provenance: ['json_ld'] }] },
      { id: 'product-one-off', expectedRole: 'product_detail', evidence: ['main_product_identity'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'schema_type', normalizedValue: 'product', sourceFields: ['structuredData.jsonLdTypes'], provenance: ['json_ld'] }, { subject: 'page', predicate: 'product_name', normalizedValue: 'Workshop manual', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] }] },
    ],
    invariants: ['isolated_product_does_not_qualify_ecommerce'],
  },
  {
    id: 'page-misleading-slug-and-navigation',
    scope: 'page',
    purpose: 'Product-like URL text and service-like navigation labels cannot outweigh unrelated main content.',
    expectedSiteType: null,
    pages: [
      { id: 'product-service-special', expectedRole: 'other', evidence: ['main_content_unrelated_to_url'], perturbations: ['misleading_url_slug', 'misleading_global_navigation'], extraction: 'complete' },
    ],
    invariants: ['slug_text_alone_is_not_role_evidence', 'global_navigation_is_not_classifier_evidence'],
  },
  {
    id: 'pages-shared-chrome-different-main-roles',
    scope: 'page',
    purpose: 'Pages with identical global chrome but distinct main content retain distinct roles.',
    expectedSiteType: null,
    pages: [
      { id: 'article', expectedRole: 'article', evidence: ['main_editorial_body'], extraction: 'complete' },
      { id: 'service', expectedRole: 'service_detail', evidence: ['main_service_proposition'], extraction: 'complete' },
    ],
    invariants: ['header_footer_navigation_are_excluded', 'main_content_drives_role'],
  },
  {
    id: 'invariant-css-classes-and-ids-change',
    scope: 'invariance',
    purpose: 'Changing CSS classes and IDs while preserving semantic content cannot change classification.',
    expectedSiteType: null,
    pages: [
      { id: 'before', expectedRole: 'article', evidence: ['same_semantic_snapshot'], extraction: 'complete' },
      { id: 'after', expectedRole: 'article', evidence: ['same_semantic_snapshot'], perturbations: ['different_css_classes_and_ids'], extraction: 'complete' },
    ],
    invariants: ['css_classes_ids_and_styling_hooks_are_never_inputs', 'semantic_equivalence_preserves_classification'],
  },
  {
    id: 'invariant-css-framework-changes',
    scope: 'invariance',
    purpose: 'Equivalent semantic content rendered with different CSS frameworks has the same classification.',
    expectedSiteType: null,
    pages: [
      { id: 'framework-a', expectedRole: 'service_detail', evidence: ['same_semantic_snapshot'], extraction: 'complete' },
      { id: 'framework-b', expectedRole: 'service_detail', evidence: ['same_semantic_snapshot'], perturbations: ['different_css_framework'], extraction: 'complete' },
    ],
    invariants: ['css_framework_is_never_a_fingerprint_or_classifier_input'],
  },
  {
    id: 'page-structured-data-absent-malformed-unrelated',
    scope: 'page',
    purpose: 'Optional structured data may be absent, malformed, or unrelated without becoming positive role evidence.',
    expectedSiteType: null,
    pages: [
      { id: 'absent', expectedRole: 'unknown', evidence: ['no_structured_data', 'insufficient_main_content'], extraction: 'complete' },
      { id: 'malformed', expectedRole: 'unknown', evidence: ['malformed_structured_data'], extraction: 'complete' },
      { id: 'unrelated', expectedRole: 'unknown', evidence: ['structured_product_unrelated_to_main'], extraction: 'complete' },
    ],
    invariants: ['missing_optional_structured_data_is_neutral', 'unrelated_schema_does_not_support_page_role'],
  },
  {
    id: 'page-title-heading-slug-duplicate',
    scope: 'page',
    purpose: 'Title, H1, and URL slug repeating one claim do not create three independent evidence units.',
    expectedSiteType: null,
    pages: [
      { id: 'page', expectedRole: 'unknown', evidence: ['title_claim', 'h1_same_claim', 'repeated_url_claim'], extraction: 'complete' },
    ],
    invariants: ['correlated_repeated_claim_is_not_independent_evidence'],
  },
  {
    id: 'page-incomplete-main-extraction',
    scope: 'page',
    purpose: 'Content-dependent classification abstains when main-content extraction is incomplete.',
    expectedSiteType: null,
    pages: [
      { id: 'truncated', expectedRole: 'unknown', evidence: ['partial_main_headings'], extraction: 'incomplete' },
    ],
    invariants: ['incomplete_extraction_cannot_support_absence_or_complete_role'],
  },
  {
    id: 'page-failed-and-redirect-only',
    scope: 'page',
    purpose: 'Failed and redirect-only observations cannot be treated as usable HTML content pages.',
    expectedSiteType: null,
    pages: [
      { id: 'failed', expectedRole: 'unknown', evidence: ['known_http_url_facts_only'], extraction: 'failed' },
      { id: 'redirect', expectedRole: 'unknown', evidence: ['redirect_target_only'], extraction: 'redirect_only' },
    ],
    invariants: ['failed_pages_do_not_support_missing_content_conclusions', 'redirect_only_pages_are_not_content_roles'],
  },
  {
    id: 'page-ambiguous-role-pair',
    scope: 'page',
    purpose: 'A page with two genuine but similarly supported functions abstains instead of forcing a primary role.',
    expectedSiteType: null,
    pages: [
      { id: 'landing', expectedRole: 'unknown', evidence: ['product_collection_function', 'service_landing_function'], extraction: 'complete' },
    ],
    invariants: ['small_candidate_margin_requires_abstention', 'unknown_role_has_explicit_abstention_reason'],
  },
  {
    id: 'site-multilingual-counterparts',
    scope: 'site',
    purpose: 'Equivalent hreflang counterparts preserve roles; mismatched counterparts remain separately classified.',
    expectedSiteType: 'unknown',
    pages: [
      { id: 'uk-article', expectedRole: 'article', evidence: ['main_editorial_body', 'hreflang_group'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'main_content_link_target', normalizedValue: 'https://example.test/uk/services/maintenance', sourceFields: ['mainContent.links[].resolvedUrl'], provenance: ['main_content'] }] },
      { id: 'ru-article', expectedRole: 'article', evidence: ['main_editorial_body', 'hreflang_group'], extraction: 'complete', factExamples: [{ subject: 'page', predicate: 'main_content_link_target', normalizedValue: 'https://example.test/ru/services/maintenance', sourceFields: ['mainContent.links[].resolvedUrl'], provenance: ['main_content'] }] },
      { id: 'uk-service', expectedRole: 'service_detail', evidence: ['main_service_proposition'], extraction: 'complete' },
    ],
    invariants: ['hreflang_group_selection_is_atomic', 'hreflang_does_not_force_role_equivalence', 'only_main_content_internal_links_are_relationship_facts', 'unobserved_targets_are_not_claimed_broken'],
  },
  {
    id: 'site-no-qualifying-type',
    scope: 'site',
    purpose: 'A completely observed site with only neutral, non-specialist pages has no qualifying site type.',
    expectedSiteType: 'unknown',
    pages: [
      { id: 'home', expectedRole: 'other', evidence: ['general_information_content'], extraction: 'complete' },
      { id: 'team', expectedRole: 'other', evidence: ['team_information_content'], extraction: 'complete' },
      { id: 'faq', expectedRole: 'other', evidence: ['general_faq_content'], extraction: 'complete' },
    ],
    invariants: ['no_qualifying_candidate_produces_unknown', 'complete_inventory_does_not_force_a_site_type'],
  },
  {
    id: 'site-corporate-structure-without-organization-identity',
    scope: 'site',
    purpose: 'Corporate-looking homepage/about/contact pages without site-level organization identity cannot qualify as corporate.',
    expectedSiteType: 'unknown',
    pages: [
      { id: 'home', expectedRole: 'home', evidence: ['site_identity'], extraction: 'complete' },
      { id: 'about', expectedRole: 'about_organization', evidence: ['organization_history_or_mission'], extraction: 'complete' },
      { id: 'contact', expectedRole: 'contact', evidence: ['main_contact_methods'], extraction: 'complete' },
    ],
    invariants: ['corporate_candidate_requires_site_level_organization_identity'],
  },
  {
    id: 'site-corporate-identity-without-qualifying-structure',
    scope: 'site',
    purpose: 'Site-level organization identity without a qualifying homepage plus distinct about/contact page cannot qualify as corporate.',
    expectedSiteType: 'unknown',
    pages: [
      { id: 'home', expectedRole: 'home', evidence: ['site_identity', 'organization_identity'], extraction: 'complete', factExamples: [
        { subject: 'site_entity', predicate: 'website_name', normalizedValue: 'Example Corporation', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'website_url', normalizedValue: 'https://example.test/', sourceFields: ['jsonLd[].parsed.url'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'organization_name', normalizedValue: 'Example Corporation', sourceFields: ['jsonLd[].parsed.name'], provenance: ['json_ld'] },
        { subject: 'site_entity', predicate: 'organization_legal_name', normalizedValue: 'Example Corporation Ltd', sourceFields: ['jsonLd[].parsed.legalName'], provenance: ['json_ld'] },
      ] },
      { id: 'generic', expectedRole: 'other', evidence: ['general_information_content'], extraction: 'complete' },
    ],
    invariants: ['corporate_candidate_requires_distinct_about_or_contact_page'],
  },
  {
    id: 'inventory-budget-and-truncation',
    scope: 'inventory',
    purpose: 'Selection remains within the strict 25-URL ceiling and incomplete inventory bounds site-level conclusions.',
    expectedSiteType: 'unknown',
    pages: [
      { id: 'selected-1', expectedRole: 'unknown', evidence: ['partial_sample'], extraction: 'complete' },
      { id: 'selected-25', expectedRole: 'unknown', evidence: ['partial_sample'], extraction: 'complete' },
      { id: 'unselected', expectedRole: 'unknown', evidence: ['not_in_sample'], extraction: 'complete' },
    ],
    invariants: ['selected_and_analyzed_urls_never_exceed_25', 'unselected_pages_are_never_fetched_for_classification', 'site_type_is_bounded_by_inventory_completeness'],
  },
];
