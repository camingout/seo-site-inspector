import { describe, expect, it } from 'vitest';
import { classifierCalibrationFixtures } from './classifier-calibration-fixtures.js';
import {
  createIeaFactIdentity,
  getIeaEvidenceFamilyCalibration,
  getIeaFactOwnership,
  isIeaQualifyingEvidenceFamily,
} from './fact-identity.js';

describe('Intelligent Express classifier calibration fixtures', () => {
  it('has unique, stable fixture and page identifiers', () => {
    const fixtureIds = classifierCalibrationFixtures.map((fixture) => fixture.id);
    expect(new Set(fixtureIds).size).toBe(fixtureIds.length);

    for (const fixture of classifierCalibrationFixtures) {
      const pageIds = fixture.pages.map((page) => page.id);
      expect(new Set(pageIds).size).toBe(pageIds.length);
      expect(fixture.purpose.length).toBeGreaterThan(0);
      expect(fixture.invariants.length).toBeGreaterThan(0);
      expect(['site', 'page', 'invariance', 'inventory']).toContain(fixture.scope);
    }
  });

  it('covers every required site-level calibration outcome', () => {
    const siteFixtures = classifierCalibrationFixtures.filter(
      (fixture) => fixture.scope === 'site' || fixture.scope === 'inventory',
    );
    const expected = new Set(siteFixtures.map((fixture) => fixture.expectedSiteType));
    expect(expected).toEqual(new Set(['ecommerce', 'blog_media', 'service', 'corporate', 'mixed', 'unknown']));
    expect(classifierCalibrationFixtures.filter((fixture) => fixture.scope === 'page' || fixture.scope === 'invariance')
      .every((fixture) => fixture.expectedSiteType === null)).toBe(true);
    expect(siteFixtures.every((fixture) => fixture.expectedSiteType !== null)).toBe(true);
  });

  it('covers required false-positive, abstention, and invariance cases', () => {
    const ids = new Set(classifierCalibrationFixtures.map((fixture) => fixture.id));
    for (const id of [
      'site-small-corporate-brochure',
      'site-mixed-imbalanced-commerce-service',
      'site-mixed-blog-media-service',
      'site-mixed-all-specialist-types',
      'site-corporate-with-ecommerce',
      'site-corporate-with-blog-media',
      'site-corporate-with-service',
      'site-corporate-with-multiple-specialist-types',
      'site-ecommerce-isolated-service-page',
      'page-duplicate-visible-structured-facts',
      'page-visible-structured-contradiction',
      'page-repeated-semantic-template-inactive',
      'page-misleading-slug-and-navigation',
      'pages-shared-chrome-different-main-roles',
      'invariant-css-classes-and-ids-change',
      'invariant-css-framework-changes',
      'page-structured-data-absent-malformed-unrelated',
      'page-title-heading-slug-duplicate',
      'page-incomplete-main-extraction',
      'page-failed-and-redirect-only',
      'page-ambiguous-role-pair',
      'site-multilingual-counterparts',
      'site-no-qualifying-type',
      'site-corporate-structure-without-organization-identity',
      'site-corporate-identity-without-qualifying-structure',
      'inventory-budget-and-truncation',
    ]) {
      expect(ids.has(id), `Missing calibration fixture: ${id}`).toBe(true);
    }
  });

  it('grounds concrete fixture facts in persisted snapshot fields with provenance', () => {
    const examples = classifierCalibrationFixtures.flatMap((fixture) =>
      fixture.pages.flatMap((page) => page.factExamples ?? []),
    );
    expect(examples.length).toBeGreaterThan(0);
    for (const fact of examples) {
      expect(getIeaFactOwnership(fact.predicate)).not.toBeNull();
      expect(['page', 'site_entity']).toContain(fact.subject);
      expect(fact.normalizedValue.trim()).not.toBe('');
      expect(fact.sourceFields.length).toBeGreaterThan(0);
      expect(fact.provenance.length).toBeGreaterThan(0);
    }
    const sourceFields = new Set([
      'mainContent.hasMainLandmark',
      'mainContent.links[].resolvedUrl',
      'jsonLd[].parsed.legalName',
      'jsonLd[].parsed.url',
      'mainContent.headings[].text',
      'structuredData.jsonLdTypes',
      'structuredData.microdataTypes',
      'structuredDataRelationships[].targetUrl',
      'jsonLd[].parsed.name',
      'jsonLd[].parsed.offers[].price',
      'jsonLd[].parsed.offers[].priceCurrency',
      'jsonLd[].parsed.offers[].availability',
      'jsonLd[].parsed.author',
      'jsonLd[].parsed.datePublished',
      'jsonLd[].parsed.articleBody',
      'jsonLd[].parsed.description',
      'jsonLd[].parsed.provider.name',
      'jsonLd[].parsed.provider.contactPoint[].email',
    ]);
    expect(examples.every((fact) => fact.sourceFields.every((field) => sourceFields.has(field)))).toBe(true);
    const duplicateRepresentations = examples.filter((fact) => fact.identityGroup === 'article-type-same-fact');
    expect(duplicateRepresentations).toHaveLength(1);
    expect(duplicateRepresentations[0]?.sourceFields).toContain('structuredData.jsonLdTypes');
    expect(duplicateRepresentations[0]?.sourceFields).toContain('structuredData.microdataTypes');
    expect(duplicateRepresentations[0]?.provenance).toEqual(['json_ld', 'microdata']);
  });

  it('links site-type scenarios to concrete extracted page facts without encoding qualification rules', () => {
    const byId = new Map(classifierCalibrationFixtures.map((fixture) => [fixture.id, fixture]));
    const predicatesFor = (fixtureId: string, pageId: string) =>
      byId.get(fixtureId)?.pages.find((page) => page.id === pageId)?.factExamples?.map((fact) => fact.predicate) ?? [];

    expect(predicatesFor('site-clean-ecommerce', 'product-b')).toContain('offer_price');
    expect(predicatesFor('site-clean-blog-media', 'article-b')).toContain('article_author');
    expect(predicatesFor('site-clean-service', 'service-b')).toContain('service_proposition');
    expect(predicatesFor('site-mixed-imbalanced-commerce-service', 'product-b')).toContain('product_name');
    expect(predicatesFor('site-clean-blog-media', 'article-a')).toContain('article_body_presence');
    expect(predicatesFor('site-mixed-imbalanced-commerce-service', 'service-b')).toContain('service_proposition');
    expect(predicatesFor('site-ecommerce-isolated-service-page', 'service-one-off')).toContain('schema_type');
    expect(predicatesFor('site-editorial-with-isolated-product', 'product-one-off')).toContain('product_name');

    expect(predicatesFor('site-mixed-blog-media-service', 'article-a')).toContain('article_body_presence');
    expect(predicatesFor('site-mixed-blog-media-service', 'service-b')).toContain('service_provider');
    expect(predicatesFor('site-mixed-all-specialist-types', 'product-a')).toContain('offer_price');
    expect(predicatesFor('site-mixed-all-specialist-types', 'article-b')).toContain('article_date');
    expect(predicatesFor('site-mixed-all-specialist-types', 'service-a')).toContain('service_proposition');

    for (const fixtureId of [
      'site-corporate-with-ecommerce',
      'site-corporate-with-blog-media',
      'site-corporate-with-service',
    ]) {
      const fixture = byId.get(fixtureId);
      expect(fixture?.pages.flatMap((page) => page.factExamples ?? [])
        .filter((fact) => fact.subject === 'site_entity').map((fact) => fact.predicate).sort())
        .toEqual(['organization_legal_name', 'organization_name', 'website_name', 'website_url']);
    }
    expect(predicatesFor('site-corporate-with-ecommerce', 'product-a')).toContain('offer_price');
    expect(predicatesFor('site-corporate-with-blog-media', 'article-a')).toContain('article_body_presence');
    expect(predicatesFor('site-corporate-with-service', 'service-a')).toContain('service_proposition');
    expect(predicatesFor('site-corporate-with-multiple-specialist-types', 'product-a')).toContain('offer_price');
    expect(predicatesFor('site-corporate-with-multiple-specialist-types', 'article-a')).toContain('article_body_presence');
  });


  it('grounds site-entity fixture facts in explicit stored JSON-LD identity properties', () => {
    const siteEntityFacts = classifierCalibrationFixtures.flatMap((fixture) =>
      fixture.pages.flatMap((page) => (page.factExamples ?? []).filter((fact) => fact.subject === 'site_entity')),
    );
    expect([...new Set(siteEntityFacts.map((fact) => fact.predicate))].sort()).toEqual([
      'organization_legal_name',
      'organization_name',
      'website_name',
      'website_url',
    ]);
    expect(siteEntityFacts.every((fact) => fact.provenance.includes('json_ld'))).toBe(true);
    expect(siteEntityFacts.every((fact) => fact.sourceFields.every((field) =>
      ['jsonLd[].parsed.name', 'jsonLd[].parsed.legalName', 'jsonLd[].parsed.url'].includes(field),
    ))).toBe(true);
  });

  it('grounds internal-link relationship examples only in observed main-content link targets', () => {
    const fixture = classifierCalibrationFixtures.find((item) => item.id === 'site-multilingual-counterparts');
    const linkFacts = fixture?.pages.flatMap((page) => (page.factExamples ?? []).filter(
      (fact) => fact.predicate === 'main_content_link_target',
    )) ?? [];

    expect(linkFacts).toHaveLength(2);
    expect(linkFacts.every((fact) => fact.subject === 'page')).toBe(true);
    expect(linkFacts.every((fact) => getIeaFactOwnership(fact.predicate) === 'internal_link_relationships')).toBe(true);
    expect(linkFacts.every((fact) => fact.sourceFields.length === 1
      && fact.sourceFields[0] === 'mainContent.links[].resolvedUrl')).toBe(true);
    expect(linkFacts.every((fact) => fact.provenance.length === 1
      && fact.provenance[0] === 'main_content')).toBe(true);
    expect(fixture?.invariants).toContain('unobserved_targets_are_not_claimed_broken');
  });

  it('calibrates independent qualifying families on grounded positive page examples', () => {
    const byId = new Map(classifierCalibrationFixtures.map((fixture) => [fixture.id, fixture]));
    const cases = [
      ['site-clean-ecommerce', 'product-a', 'product_detail'],
      ['site-clean-blog-media', 'article-a', 'article'],
      ['site-clean-service', 'service-a', 'service_detail'],
    ] as const;

    for (const [fixtureId, pageId, expectedRole] of cases) {
      const page = byId.get(fixtureId)?.pages.find((item) => item.id === pageId);
      expect(page?.expectedRole).toBe(expectedRole);
      const families = new Set((page?.factExamples ?? [])
        .map((fact) => getIeaFactOwnership(fact.predicate))
        .filter((family): family is NonNullable<typeof family> => family !== null)
        .filter((family) => family !== 'inactive')
        .filter((family) => isIeaQualifyingEvidenceFamily(family)));
      expect(families).toContain('structured_semantic_data');
      expect(families).toContain('role_specific_content_facts');
      // Several facts in one family remain one independent family.
      expect(families).toContain('main_content_semantics');
      expect(families.size).toBe(3);
    }
  });

  it('keeps relationship-only and incomplete cases below the qualifying evidence gate', () => {
    const byId = new Map(classifierCalibrationFixtures.map((fixture) => [fixture.id, fixture]));
    const multilingual = byId.get('site-multilingual-counterparts');
    const article = multilingual?.pages.find((page) => page.id === 'uk-article');
    const families = (article?.factExamples ?? [])
      .map((fact) => getIeaFactOwnership(fact.predicate))
      .filter((family): family is NonNullable<typeof family> => family !== null)
      .filter((family) => family !== 'inactive');

    expect(families).toEqual(['internal_link_relationships']);
    expect(families.every((family) => !isIeaQualifyingEvidenceFamily(family))).toBe(true);

    const incomplete = byId.get('page-incomplete-main-extraction')?.pages[0];
    expect(incomplete?.expectedRole).toBe('unknown');
    expect(incomplete?.extraction).toBe('incomplete');
    expect(incomplete?.factExamples ?? []).toHaveLength(0);

    const misleading = byId.get('page-misleading-slug-and-navigation')?.pages[0];
    expect(misleading?.expectedRole).toBe('other');
    expect(misleading?.factExamples ?? []).toHaveLength(0);
  });

  it('keeps duplicate representations of one fact from creating extra independent evidence', () => {
    const fixture = classifierCalibrationFixtures.find((item) => item.id === 'site-clean-blog-media');
    const fact = fixture?.pages.find((page) => page.id === 'article-a')?.factExamples
      ?.find((item) => item.identityGroup === 'article-type-same-fact');

    expect(fact).toBeDefined();
    expect(fact?.predicate).toBe('schema_type');
    expect(fact?.sourceFields).toEqual(['structuredData.jsonLdTypes', 'structuredData.microdataTypes']);
    expect(fact?.provenance).toEqual(['json_ld', 'microdata']);
    const identity = createIeaFactIdentity({
      scope: 'page',
      subject: 'https://example.test/article-a',
      predicate: fact!.predicate,
      value: fact!.normalizedValue,
    });
    expect(identity.factKey).toContain('schema_type');
    expect(getIeaEvidenceFamilyCalibration('structured_semantic_data').independenceGroup)
      .toBe('structured_semantic_data');
  });

  it('does not encode unapproved numeric scoring weights', () => {
    const serialized = JSON.stringify(classifierCalibrationFixtures);
    expect(serialized).not.toMatch(/"score"\s*:/);
    expect(serialized).not.toMatch(/"contribution"\s*:/);
    expect(serialized).not.toMatch(/"penalty"\s*:/);
  });

  it('keeps CSS, URL slugs, and global navigation as perturbations rather than evidence', () => {
    for (const fixture of classifierCalibrationFixtures) {
      for (const page of fixture.pages) {
        const evidence = page.evidence.join(' ');
        expect(evidence).not.toMatch(/(^|_)(css|styling|framework|slug|navigation)(_|$)/i);
      }
    }
    const perturbations = classifierCalibrationFixtures.flatMap((fixture) =>
      fixture.pages.flatMap((page) => page.perturbations ?? []),
    );
    expect(perturbations).toContain('different_css_classes_and_ids');
    expect(perturbations).toContain('different_css_framework');
    expect(perturbations).toContain('misleading_global_navigation');
    expect(perturbations).toContain('misleading_url_slug');
  });
});
