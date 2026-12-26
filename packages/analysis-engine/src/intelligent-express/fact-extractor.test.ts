import { describe, expect, it } from 'vitest';
import { extractIeaFacts, getIeaExtractionCompleteness, getIeaListingEvidenceCompleteness, mergeIeaFacts, toIeaRoleEvidence } from './fact-extractor.js';
import { extractIeaPageSnapshot } from './snapshot-extractor.js';
import { createIeaFactIdentity, getIeaFactCardinality, getIeaFactOwnership } from './fact-identity.js';
import type { ParsedPage } from '@seo-inspector/crawler';
import type { IeaExtractedFact } from './fact-extractor.js';

function page(overrides: Partial<ParsedPage> = {}): ParsedPage {
  return {
    sourceUrl: 'https://example.com/products/item',
    baseUrl: 'https://example.com/products/item',
    title: 'Item',
    metaDescription: null,
    canonical: null,
    metaRobots: null,
    htmlLang: 'en',
    headings: [],
    links: [],
    hreflang: [],
    jsonLd: [],
    structuredData: {
      types: ['Product', 'Product', 'WebPage'],
      primaryTypes: ['Product'],
      jsonLdTypeCount: 2,
      microdataTypeCount: 0,
      rdfaTypeCount: 0,
      invalidJsonLdCount: 0,
      itemScopeCount: 0,
      productEntityCount: 1,
      vocabularies: ['https://schema.org'],
    },
    pageTemplateSignal: {
      type: 'product',
      confidence: 0.8,
      evidence: ['Schema.org Product'],
      schemaTypes: ['product'],
      platformHints: [],
      structuralFingerprint: [],
    },
    structuredDataRelationships: [
      {
        kind: 'breadcrumb',
        targetUrl: 'https://example.com/products',
        position: 2,
        label: 'Products',
        itemType: null,
        listType: 'BreadcrumbList',
        confidence: 1,
      },
      {
        kind: 'item_list',
        targetUrl: 'https://example.com/products/related',
        position: 1,
        label: 'Related',
        itemType: 'Product',
        listType: 'ItemList',
        confidence: 1,
      },
    ],
    openGraph: {},
    twitterMetadata: {},
    images: [],
    semanticStructure: {
      elementCounts: {},
      landmarkCounts: {},
      headingCount: 0,
      imageCount: 0,
      linkCount: 0,
      parseErrorCount: 0,
      traversalTruncated: false,
      metadataTraversalTruncated: false,
      maxDomDepth: 0,
      nestingIssues: [],
      sectionsWithoutHeading: 0,
      articlesWithoutHeading: 0,
    },
    diagnostics: {
      htmlParseErrors: [],
      duplicateTitleElements: 0,
      duplicateMetaDescriptions: 0,
      duplicateCanonicals: 0,
      duplicateH1: 0,
      duplicateIds: 0,
      duplicateIdSamples: [],
      textExtractionTruncated: false,
    },
    ...overrides,
  };
}

describe('extractIeaFacts', () => {
  it('merges equivalent facts deterministically regardless of observation order', () => {
    const base = extractIeaFacts({
      observationId: 'obs-base',
      page: page({
        jsonLd: [{
          raw: '', valid: true, error: null,
          parsed: { '@type': 'Organization', '@id': 'https://example.com/#org', name: 'Example' },
        }],
      }),
    }).find((fact) => fact.predicate === 'organization_name');
    expect(base).toBeDefined();
    if (!base) throw new Error('Expected an extracted organization name fact.');

    const jsonLdFact: IeaExtractedFact = {
      ...base,
      signalId: 'jsonld_organization_name',
      explanation: 'Name observed in JSON-LD.',
      sourceObservationId: 'obs-z',
      sourceUrl: 'https://example.com/z',
      provenance: ['json_ld'],
      sourceObservations: [{ observationId: 'obs-z', sourceUrl: 'https://example.com/z' }],
    };
    const microdataFact: IeaExtractedFact = {
      ...base,
      signalId: 'microdata_organization_name',
      explanation: 'Name observed in Microdata.',
      sourceObservationId: 'obs-a',
      sourceUrl: 'https://example.com/a',
      provenance: ['microdata'],
      sourceObservations: [{ observationId: 'obs-a', sourceUrl: 'https://example.com/a' }],
    };

    const forward = mergeIeaFacts([[jsonLdFact], [microdataFact]]);
    const reverse = mergeIeaFacts([[microdataFact], [jsonLdFact]]);

    expect(forward).toEqual(reverse);
    expect(forward[0]).toMatchObject({
      signalId: 'jsonld_organization_name',
      explanation: 'Name observed in JSON-LD.',
      provenance: ['json_ld', 'microdata'],
      sourceObservationId: 'obs-a',
      sourceUrl: 'https://example.com/a',
      sourceObservations: [
        { observationId: 'obs-a', sourceUrl: 'https://example.com/a' },
        { observationId: 'obs-z', sourceUrl: 'https://example.com/z' },
      ],
    });
  });


  it('deduplicates repeated schema declarations and representations by fact identity', () => {
    const facts = extractIeaFacts({ observationId: 'obs-1', page: page() });
    expect(facts.filter((fact) => fact.value === 'product')).toHaveLength(1);
    expect(facts.some((fact) => fact.value.includes('related'))).toBe(false);
  });

  it('extracts only internal targets from main-content links as multi-valued facts', () => {
    const parsed = page({
      links: [
        { href: '/global', resolvedUrl: 'https://example.com/global', text: 'Global nav', rel: [], hreflang: null, target: null, type: null, linkKind: 'anchor', isInternal: true },
      ],
      mainContent: {
        hasMainLandmark: true,
        headings: [],
        links: [
          { href: '/products/a', resolvedUrl: 'https://example.com/products/a', text: 'Product A', rel: [], hreflang: null, target: null, type: null, linkKind: 'anchor', isInternal: true },
          { href: '/products/a', resolvedUrl: 'https://example.com/products/a', text: 'Product A duplicate', rel: [], hreflang: null, target: null, type: null, linkKind: 'anchor', isInternal: true },
          { href: '/products/b', resolvedUrl: 'https://example.com/products/b', text: 'Product B', rel: [], hreflang: null, target: null, type: null, linkKind: 'area', isInternal: true },
          { href: 'https://external.example/item', resolvedUrl: 'https://external.example/item', text: 'External', rel: [], hreflang: null, target: null, type: null, linkKind: 'anchor', isInternal: false },
          { href: '/unknown', resolvedUrl: null, text: 'Unresolved', rel: [], hreflang: null, target: null, type: null, linkKind: 'anchor', isInternal: null },
        ],
        extractionComplete: true,
      },
    });
    const facts = extractIeaFacts({ observationId: 'obs-main-links', page: parsed });
    const linkFacts = facts.filter((fact) => fact.predicate === 'main_content_link_target');

    expect(linkFacts.map((fact) => fact.value)).toEqual([
      'https://example.com/products/a',
      'https://example.com/products/b',
    ]);
    expect(linkFacts.every((fact) => fact.family === 'internal_link_relationships')).toBe(true);
    expect(linkFacts.every((fact) => fact.provenance.includes('main_content'))).toBe(true);
    expect(linkFacts.every((fact) => fact.contradictionKey === null)).toBe(true);
    expect(linkFacts.some((fact) => fact.value.endsWith('/global'))).toBe(false);
    expect(getIeaFactCardinality('main_content_link_target')).toBe('multiple');
  });

  it('extracts only main-scoped semantic headings and ignores page-wide headings', () => {
    const parsed = page({
      headings: [
        { level: 1, text: 'Global header' },
        { level: 1, text: 'Main title' },
        { level: 2, text: 'Main section' },
      ],
      mainContent: {
        hasMainLandmark: true,
        headings: [
          { level: 1, text: 'Main title' },
          { level: 2, text: 'Main section' },
        ],
        links: [],
        extractionComplete: true,
      },
    });
    const facts = extractIeaFacts({ observationId: 'obs-main', page: parsed });
    const mainFacts = facts.filter((fact) => fact.family === 'main_content_semantics');
    expect(mainFacts.map((fact) => fact.value).sort()).toEqual(['Main section', 'Main title', 'present']);
    expect(mainFacts.some((fact) => fact.value === 'Global header')).toBe(false);
  });

  it('uses source-independent fact identity based on page subject, predicate and normalized value', () => {
    const facts = extractIeaFacts({ observationId: 'obs-identity', page: page() });
    const productType = facts.find((fact) => fact.value === 'product');
    expect(productType?.factKey).toContain('https://example.com/products/item');
    expect(productType?.factKey).toContain('schema_type');
    expect(productType?.factKey).not.toContain('structured_semantic_data');
    expect(productType?.contradictionKey).toBeNull();
    expect(getIeaFactCardinality('schema_type')).toBe('multiple');
    expect(getIeaFactOwnership('schema_type')).toBe('structured_semantic_data');
  });

  it('creates collision-safe fact keys and only contradiction keys for single-valued predicates', () => {
    const first = createIeaFactIdentity({ scope: 'page', subject: 'https://example.com/a:b', predicate: 'breadcrumb_target', value: 'https://example.com/x' });
    const second = createIeaFactIdentity({ scope: 'page', subject: 'https://example.com/a', predicate: 'b:breadcrumb_target', value: 'https://example.com/x' });
    const otherValue = createIeaFactIdentity({ scope: 'page', subject: 'https://example.com/a:b', predicate: 'breadcrumb_target', value: 'https://example.com/y' });

    expect(first.factKey).not.toBe(second.factKey);
    expect(first.contradictionKey).toBe(otherValue.contradictionKey);
    expect(first.factKey).not.toBe(otherValue.factKey);
    expect(createIeaFactIdentity({ scope: 'page', subject: 'https://example.com/', predicate: 'schema_type', value: 'product' }).contradictionKey).toBeNull();
  });

  it('extracts breadcrumb hierarchy but not ItemList child links', () => {
    const facts = extractIeaFacts({ observationId: 'obs-1', page: page() });
    expect(facts.some((fact) => fact.family === 'breadcrumb_hierarchy_context')).toBe(true);
    expect(facts.some((fact) => fact.value.includes('/products/related'))).toBe(false);
  });

  it('keeps contradictory primary entity candidates explicit', () => {
    const facts = extractIeaFacts({
      observationId: 'obs-2',
      page: page({ structuredData: {
        ...page().structuredData,
        primaryTypes: ['Product', 'Article'],
      } }),
    });
    const conflict = facts.find((fact) => fact.predicate === 'primary_entity_type_conflict');
    expect(conflict?.polarity).toBe('contradicts');
    expect(conflict?.contradictionKey).not.toBeNull();
  });

  it('merges provenance from JSON-LD, Microdata and RDFa without duplicating facts', () => {
    const parsed = page({
      structuredData: {
        ...page().structuredData,
        types: ['Product', 'Article'],
        primaryTypes: ['Product'],
        jsonLdTypes: ['Product'],
        microdataTypes: ['https://schema.org/Product'],
        rdfaTypes: ['https://schema.org/Article'],
      },
    });
    const facts = extractIeaFacts({ observationId: 'obs-provenance', page: parsed });
    const product = facts.find((fact) => fact.predicate === 'schema_type' && fact.value === 'product');
    const article = facts.find((fact) => fact.predicate === 'schema_type' && fact.value === 'article');

    expect(product?.provenance).toEqual(['json_ld', 'microdata']);
    expect(article?.provenance).toEqual(['rdfa']);
    expect(facts.filter((fact) => fact.predicate === 'schema_type' && fact.value === 'product')).toHaveLength(1);
  });

  it('marks source provenance as legacy when reading older aggregate-only snapshots', () => {
    const facts = extractIeaFacts({ observationId: 'obs-legacy', page: page() });
    expect(facts.find((fact) => fact.value === 'product')?.provenance).toEqual(['legacy_aggregate']);
  });

  it('preserves fact provenance when converting to role evidence', () => {
    const evidence = toIeaRoleEvidence(extractIeaFacts({ observationId: 'obs-main', page: page({
      mainContent: {
        hasMainLandmark: true,
        headings: [{ level: 1, text: 'Main title' }],
        links: [],
        extractionComplete: true,
      },
    }) }));
    expect(evidence.find((item) => item.signalId === 'main_landmark_present')?.provenance)
      .toEqual(['main_content']);
  });

  it('reports completeness independently for document, structured data and main content', () => {
    expect(getIeaExtractionCompleteness(page({
      mainContent: {
        hasMainLandmark: true,
        headings: [],
        links: [],
        extractionComplete: true,
      },
    }))).toEqual({
      document: 'complete',
      structuredData: 'complete',
      mainContent: 'complete',
    });

    expect(getIeaExtractionCompleteness(page({
      semanticStructure: {
        ...page().semanticStructure,
        traversalTruncated: true,
        metadataTraversalTruncated: true,
      },
      diagnostics: { ...page().diagnostics, textExtractionTruncated: true },
      mainContent: {
        hasMainLandmark: true,
        headings: [],
        links: [],
        extractionComplete: false,
      },
    }))).toEqual({
      document: 'partial',
      structuredData: 'partial',
      mainContent: 'partial',
    });
  });

  it('keeps completeness unknown when legacy snapshots lack extraction metadata', () => {
    const legacy = {
      ...page(),
      semanticStructure: undefined,
      diagnostics: undefined,
      mainContent: undefined,
    } as unknown as ParsedPage;
    expect(getIeaExtractionCompleteness(legacy)).toEqual({
      document: 'unknown',
      structuredData: 'unknown',
      mainContent: 'unknown',
    });
  });

  it('returns extracted facts and completeness from the same page snapshot', () => {
    const snapshot = extractIeaPageSnapshot({
      observationId: 'obs-bundle',
      page: page({
        mainContent: {
          hasMainLandmark: true,
          headings: [{ level: 1, text: 'Main title' }, { level: 2, text: 'Details' }],
          links: [],
          text: 'Main title. Details. The main content explains this page in more detail.',
          extractionComplete: true,
        },
      }),
    });

    expect(snapshot.mainContentSpans).toEqual([
      { id: 'heading-1-h1', kind: 'h1', text: 'Main title' },
      { id: 'heading-2-h2', kind: 'heading', text: 'Details' },
      { id: 'main-content-text', kind: 'paragraph', text: 'Main title. Details. The main content explains this page in more detail.' },
    ]);
    expect(snapshot.pageUrl).toBe('https://example.com/products/item');
    expect(snapshot.facts.some((fact) => fact.signalId === 'main_landmark_present')).toBe(true);
    expect(snapshot.completeness).toEqual({
      document: 'complete',
      structuredData: 'complete',
      mainContent: 'complete',
    });
  });

  it('extracts Product name and a single unambiguous Offer from stored JSON-LD only', () => {
    const parsed = page({
      jsonLd: [{
        raw: '', valid: true, error: null,
        parsed: {
          '@context': 'https://schema.org',
          '@type': 'Product',
          name: ' Touring Helmet ',
          offers: { '@type': 'Offer', price: '129.90', priceCurrency: 'EUR', availability: 'https://schema.org/InStock' },
          relatedLink: { '@type': 'Article', author: 'Not the page author' },
        },
      }],
      structuredData: { ...page().structuredData, primaryTypes: ['Product'], jsonLdTypes: ['Product', 'Offer', 'Article'] },
    });
    const facts = extractIeaFacts({ observationId: 'obs-product-jsonld', page: parsed });
    const roleFacts = facts.filter((fact) => fact.family === 'role_specific_content_facts');
    expect(roleFacts.map((fact) => [fact.predicate, fact.value]).sort()).toEqual([
      ['offer_availability', 'https://schema.org/InStock'],
      ['offer_currency', 'EUR'],
      ['offer_price', '129.90'],
      ['product_name', 'Touring Helmet'],
    ]);
    expect(roleFacts.every((fact) => fact.provenance.includes('json_ld'))).toBe(true);
  });

  it('extracts Article author, publication date and body presence from a primary JSON-LD node', () => {
    const parsed = page({
      jsonLd: [{
        raw: '', valid: true, error: null,
        parsed: { '@graph': [
          { '@type': 'WebPage', mainEntity: { '@id': '#article' } },
          { '@id': '#article', '@type': 'NewsArticle', author: { '@type': 'Person', name: 'Ada Writer' }, datePublished: '2026-12-20', articleBody: 'Full article text' },
        ] },
      }],
      structuredData: { ...page().structuredData, primaryTypes: ['NewsArticle'], jsonLdTypes: ['WebPage', 'NewsArticle', 'Person'] },
    });
    const facts = extractIeaFacts({ observationId: 'obs-article-jsonld', page: parsed });
    expect(facts.filter((fact) => fact.family === 'role_specific_content_facts')
      .map((fact) => [fact.predicate, fact.value]).sort()).toEqual([
      ['article_author', 'Ada Writer'],
      ['article_body_presence', 'present'],
      ['article_date', '2026-12-20'],
    ]);
  });

  it('extracts Service proposition and provider from stored JSON-LD', () => {
    const parsed = page({
      jsonLd: [{
        raw: '', valid: true, error: null,
        parsed: { '@type': 'Service', description: 'Motorcycle maintenance', provider: { '@type': 'Organization', name: 'Example Garage' } },
      }],
      structuredData: { ...page().structuredData, primaryTypes: ['Service'], jsonLdTypes: ['Service', 'Organization'] },
    });
    const facts = extractIeaFacts({ observationId: 'obs-service-jsonld', page: parsed });
    expect(facts.filter((fact) => fact.family === 'role_specific_content_facts')
      .map((fact) => [fact.predicate, fact.value]).sort()).toEqual([
      ['service_proposition', 'Motorcycle maintenance'],
      ['service_provider', 'Example Garage'],
    ]);
  });

  it('preserves an explicit Service.provider Organization @id relationship from the stored JSON-LD graph', () => {
    const parsed = page({
      jsonLd: [{
        raw: '', valid: true, error: null,
        parsed: { '@graph': [
          { '@type': 'Service', description: 'Motorcycle maintenance', provider: { '@id': '#organization' } },
          { '@type': 'Organization', '@id': '#organization', name: 'Example Garage' },
        ] },
      }],
      structuredData: { ...page().structuredData, primaryTypes: ['Service'], jsonLdTypes: ['Service', 'Organization'] },
    });
    const facts = extractIeaFacts({ observationId: 'obs-service-provider-id', page: parsed });
    const relationship = facts.filter((fact) => fact.predicate === 'service_provider_entity');

    expect(relationship).toHaveLength(1);
    expect(relationship[0]).toMatchObject({
      family: 'structured_semantic_data',
      scope: 'page',
      subject: 'https://example.com/products/item',
      value: 'https://example.com/products/item#organization',
      signalId: 'jsonld_service_provider_entity',
      provenance: ['json_ld'],
    });
    expect(relationship[0]?.entityTypes).toEqual(['service']);
    expect(relationship[0]?.contradictionKey).toBeNull();
  });

  it('does not infer Service.provider identity from names, unresolved ids, or LocalBusiness entities', () => {
    const cases = [
      {
        provider: { '@type': 'Organization', name: 'Example Garage' },
        declared: [],
      },
      {
        provider: { '@id': '#missing' },
        declared: [],
      },
      {
        provider: { '@id': '#local' },
        declared: [{ '@type': 'LocalBusiness', '@id': '#local', name: 'Example Garage' }],
      },
      {
        provider: { '@type': 'LocalBusiness', '@id': '#local' },
        declared: [{ '@type': 'Organization', '@id': '#local', name: 'Example Garage' }],
      },
    ];
    for (const [index, scenario] of cases.entries()) {
      const parsed = page({
        jsonLd: [{
          raw: '', valid: true, error: null,
          parsed: { '@graph': [
            { '@type': 'Service', provider: scenario.provider },
            ...scenario.declared,
          ] },
        }],
        structuredData: { ...page().structuredData, primaryTypes: ['Service'], jsonLdTypes: ['Service', 'Organization', 'LocalBusiness'] },
      });
      const facts = extractIeaFacts({ observationId: `obs-service-provider-negative-${index}`, page: parsed });
      expect(facts.some((fact) => fact.predicate === 'service_provider_entity')).toBe(false);
    }
  });

  it('extracts explicit Service provider ContactPoint methods and values as multi-valued facts', () => {
    const parsed = page({
      jsonLd: [{
        raw: '', valid: true, error: null,
        parsed: {
          '@type': 'Service',
          provider: {
            '@type': 'Organization',
            name: 'Example Garage',
            contactPoint: [
              { '@type': 'ContactPoint', telephone: '+380441234567' },
              { '@type': 'ContactPoint', email: 'service@example.com' },
            ],
          },
        },
      }],
      structuredData: { ...page().structuredData, primaryTypes: ['Service'], jsonLdTypes: ['Service', 'Organization', 'ContactPoint'] },
    });
    const facts = extractIeaFacts({ observationId: 'obs-service-contact', page: parsed });
    const contactFacts = facts.filter((fact) => ['contact_method', 'contact_point'].includes(fact.predicate));

    expect(contactFacts.map((fact) => [fact.predicate, fact.value]).sort()).toEqual([
      ['contact_method', 'email'],
      ['contact_method', 'telephone'],
      ['contact_point', 'email:service@example.com'],
      ['contact_point', 'telephone:+380441234567'],
    ]);
    expect(contactFacts.every((fact) => fact.contradictionKey === null)).toBe(true);
    expect(contactFacts.every((fact) => fact.provenance.includes('json_ld'))).toBe(true);
    expect(getIeaFactCardinality('contact_method')).toBe('multiple');
    expect(getIeaFactCardinality('contact_point')).toBe('multiple');
  });

  it('extracts ordered breadcrumb labels and positions from explicit BreadcrumbList nodes', () => {
    const parsed = page({
      jsonLd: [{
        raw: '', valid: true, error: null,
        parsed: { '@graph': [
          {
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'Home', item: { '@id': 'https://example.com/' } },
              { '@type': 'ListItem', position: 2, item: { '@type': 'Thing', name: 'Products' } },
              { '@type': 'ListItem', position: 3, name: 'Item' },
            ],
          },
          { '@type': 'WebPage', hasPart: { '@type': 'BreadcrumbList', itemListElement: [{ position: 99, name: 'Unrelated' }] } },
        ] },
      }],
    });
    const facts = extractIeaFacts({ observationId: 'obs-breadcrumb-jsonld', page: parsed });
    const breadcrumbFacts = facts.filter((fact) => ['breadcrumb_item', 'breadcrumb_position'].includes(fact.predicate));

    expect(breadcrumbFacts.filter((fact) => fact.predicate === 'breadcrumb_item').map((fact) => fact.value)).toEqual([
      '1:Home',
      '2:Products',
      '3:Item',
    ]);
    expect(breadcrumbFacts.filter((fact) => fact.predicate === 'breadcrumb_position').map((fact) => fact.value)).toEqual([
      '1',
      '2',
      '3',
    ]);
    expect(breadcrumbFacts.every((fact) => fact.contradictionKey === null)).toBe(true);
    expect(breadcrumbFacts.every((fact) => fact.provenance.includes('json_ld'))).toBe(true);
    expect(getIeaFactCardinality('breadcrumb_item')).toBe('multiple');
    expect(getIeaFactCardinality('breadcrumb_position')).toBe('multiple');
    expect(breadcrumbFacts.some((fact) => fact.value.includes('Unrelated'))).toBe(false);
  });

  it('extracts parent URL directories as multi-valued supporting context, excluding the leaf slug', () => {
    const parsed = page({
      sourceUrl: 'https://example.com/shop/motorcycles/helmet-model?campaign=spring#details',
    });
    const facts = extractIeaFacts({ observationId: 'obs-url-directories', page: parsed });
    const directories = facts.filter((fact) => fact.predicate === 'url_directory');

    expect(directories.map((fact) => fact.value)).toEqual(['motorcycles', 'shop']);
    expect(directories.every((fact) => fact.family === 'url_path_structure')).toBe(true);
    expect(directories.every((fact) => fact.contradictionKey === null)).toBe(true);
    expect(directories.every((fact) => fact.provenance.includes('url_path'))).toBe(true);
    expect(directories.some((fact) => fact.value.includes('helmet-model') || fact.value.includes('campaign'))).toBe(false);
    expect(getIeaFactCardinality('url_directory')).toBe('multiple');
  });

  it('does not emit URL directory facts for a root URL or a single-segment path', () => {
    for (const sourceUrl of ['https://example.com/', 'https://example.com/product']) {
      const facts = extractIeaFacts({ observationId: 'obs-url-root', page: page({ sourceUrl }) });
      expect(facts.some((fact) => fact.predicate === 'url_directory')).toBe(false);
    }
  });

  it('does not extract nested, invalid, secondary or ambiguous JSON-LD entities as page-role facts', () => {
    const parsed = page({
      jsonLd: [
        { raw: '', valid: true, error: null, parsed: { '@type': 'Product', name: 'Primary product', relatedItem: { '@type': 'Article', author: 'Nested author' } } },
        { raw: '', valid: false, error: 'invalid JSON', parsed: { '@type': 'Product', name: 'Invalid product' } },
      ],
      structuredData: { ...page().structuredData, primaryTypes: ['Product', 'Article'], jsonLdTypes: ['Product', 'Article'] },
    });
    const facts = extractIeaFacts({ observationId: 'obs-jsonld-guard', page: parsed });
    expect(facts.filter((fact) => fact.family === 'role_specific_content_facts')).toHaveLength(0);
  });


  it('extracts stable Organization facts and merges repeated observations across pages', () => {
    const jsonLd = [{
      raw: '', valid: true, error: null,
      parsed: { '@type': 'Organization', '@id': 'https://example.com/#org', name: 'Example Ltd', legalName: 'Example Limited' },
    }];
    const first = extractIeaFacts({ observationId: 'obs-home', page: page({ sourceUrl: 'https://example.com/', jsonLd }) });
    const second = extractIeaFacts({ observationId: 'obs-about', page: page({ sourceUrl: 'https://example.com/about', jsonLd }) });
    const merged = mergeIeaFacts([first, second]);
    const name = merged.find((fact) => fact.predicate === 'organization_name');

    expect(merged.filter((fact) => fact.predicate === 'organization_name')).toHaveLength(1);
    expect(name?.scope).toBe('site_entity');
    expect(name?.subject).toBe('https://example.com/#org');
    expect(name?.sourceObservations).toEqual([
      { observationId: 'obs-about', sourceUrl: 'https://example.com/about' },
      { observationId: 'obs-home', sourceUrl: 'https://example.com/' },
    ]);
  });

  it('does not merge same-name Organizations with different identifiers or Organizations without identifiers', () => {
    const sameNameDifferentIds = page({ jsonLd: [{
      raw: '', valid: true, error: null,
      parsed: [
        { '@type': 'Organization', '@id': 'https://example.com/#one', name: 'Same Name' },
        { '@type': 'Organization', '@id': 'https://example.com/#two', name: 'Same Name' },
      ],
    }] });
    const facts = extractIeaFacts({ observationId: 'obs-distinct-orgs', page: sameNameDifferentIds });
    expect(facts.filter((fact) => fact.predicate === 'organization_name').map((fact) => fact.subject).sort())
      .toEqual(['https://example.com/#one', 'https://example.com/#two']);

    const noId = page({ jsonLd: [{
      raw: '', valid: true, error: null,
      parsed: { '@type': 'Organization', name: 'Unidentified Organization' },
    }] });
    expect(extractIeaFacts({ observationId: 'obs-no-org-id', page: noId })
      .some((fact) => fact.scope === 'site_entity')).toBe(false);
  });

  it('resolves relative Organization identifiers and preserves single-value contradictions', () => {
    const relative = page({ jsonLd: [{
      raw: '', valid: true, error: null,
      parsed: { '@type': 'Organization', '@id': '../../#org', legalName: 'Example One' },
    }] });
    const absolute = page({ sourceUrl: 'https://example.com/about', jsonLd: [{
      raw: '', valid: true, error: null,
      parsed: { '@type': 'Organization', '@id': 'https://example.com/#org', legalName: 'Example Two' },
    }] });
    const first = extractIeaFacts({ observationId: 'obs-relative', page: relative });
    const second = extractIeaFacts({ observationId: 'obs-absolute', page: absolute });
    const legalNames = mergeIeaFacts([first, second]).filter((fact) => fact.predicate === 'organization_legal_name');

    expect(legalNames).toHaveLength(2);
    expect(legalNames.map((fact) => fact.subject)).toEqual(['https://example.com/#org', 'https://example.com/#org']);
    expect(new Set(legalNames.map((fact) => fact.contradictionKey)).size).toBe(1);
  });


  it('preserves case distinctions in site-entity values while keeping page fact normalization unchanged', () => {
    const lower = createIeaFactIdentity({ scope: 'site_entity', subject: 'https://example.com/#org', predicate: 'organization_legal_name', value: 'Example Ltd' });
    const upper = createIeaFactIdentity({ scope: 'site_entity', subject: 'https://example.com/#org', predicate: 'organization_legal_name', value: 'EXAMPLE LTD' });
    const pageLower = createIeaFactIdentity({ scope: 'page', subject: 'https://example.com/', predicate: 'schema_type', value: 'Product' });
    const pageUpper = createIeaFactIdentity({ scope: 'page', subject: 'https://example.com/', predicate: 'schema_type', value: 'product' });

    expect(lower.factKey).not.toBe(upper.factKey);
    expect(pageLower.factKey).toBe(pageUpper.factKey);
  });

  it('keeps sameAs and inLanguage values multi-valued without contradiction keys', () => {
    const parsed = page({ jsonLd: [{
      raw: '', valid: true, error: null,
      parsed: [
        { '@type': 'Organization', '@id': 'https://example.com/#org', sameAs: ['https://social.example/org', 'https://profiles.example/org'] },
        { '@type': 'WebSite', '@id': 'https://example.com/#website', inLanguage: ['uk', 'en'] },
      ],
    }] });
    const facts = extractIeaFacts({ observationId: 'obs-multi', page: parsed });
    const multi = facts.filter((fact) => ['organization_same_as', 'website_in_language'].includes(fact.predicate));

    expect(multi).toHaveLength(4);
    expect(multi.every((fact) => fact.contradictionKey === null)).toBe(true);
    expect(getIeaFactCardinality('organization_same_as')).toBe('multiple');
    expect(getIeaFactCardinality('website_in_language')).toBe('multiple');
  });

  it('uses WebSite url only as identity fallback and prefers explicit @id when present', () => {
    const parsed = page({ jsonLd: [{
      raw: '', valid: true, error: null,
      parsed: [
        { '@type': 'WebSite', url: 'https://example.com/', name: 'Fallback site' },
        { '@type': 'WebSite', '@id': 'https://example.com/#site', url: 'https://example.com/', name: 'Explicit site' },
      ],
    }] });
    const facts = extractIeaFacts({ observationId: 'obs-website-id', page: parsed });
    const names = facts.filter((fact) => fact.predicate === 'website_name');

    expect(names.map((fact) => fact.subject).sort()).toEqual(['https://example.com/', 'https://example.com/#site']);
  });

  it('extracts publisher as an Organization relationship and ignores unresolved name-only references', () => {
    const parsed = page({ jsonLd: [{
      raw: '', valid: true, error: null,
      parsed: { '@graph': [
        { '@type': 'WebSite', '@id': '#website', publisher: { '@id': '#publisher' } },
        { '@type': 'Organization', '@id': '#publisher', name: 'Publisher' },
        { '@type': 'WebSite', '@id': '#unresolved-site', publisher: { name: 'Guessed Publisher' } },
      ] },
    }] });
    const facts = extractIeaFacts({ observationId: 'obs-publisher', page: parsed });
    const publisher = facts.filter((fact) => fact.predicate === 'website_publisher');

    expect(publisher).toHaveLength(1);
    expect(publisher[0]?.subject).toBe('https://example.com/products/item#website');
    expect(publisher[0]?.value).toBe('https://example.com/products/item#publisher');
  });

  it('excludes LocalBusiness descendants and non-Organization entity types from site identity', () => {
    const parsed = page({ jsonLd: [{
      raw: '', valid: true, error: null,
      parsed: [
        { '@type': 'LocalBusiness', '@id': '#local', name: 'Local' },
        { '@type': 'AutomotiveBusiness', '@id': '#auto', name: 'Auto' },
        { '@type': 'Restaurant', '@id': '#restaurant', name: 'Restaurant' },
        { '@type': 'Person', '@id': '#person', name: 'Person' },
        { '@type': 'Service', '@id': '#service', name: 'Service' },
        { '@type': 'Product', '@id': '#product', name: 'Product' },
        { '@type': 'Corporation', '@id': '#corp', name: 'Corporation' },
      ],
    }] });
    const facts = extractIeaFacts({ observationId: 'obs-entity-types', page: parsed });
    const names = facts.filter((fact) => ['organization_name', 'website_name'].includes(fact.predicate));

    expect(names.map((fact) => fact.value)).toEqual(['Corporation']);
    expect(names[0]?.subject).toBe('https://example.com/products/item#corp');
  });

  it('preserves observed facts from partially extracted structured data without inventing missing properties', () => {
    const partial = page({
      structuredData: {
        ...page().structuredData,
        types: ['Product'],
        primaryTypes: ['Product'],
        jsonLdTypes: ['Product'],
      },
      jsonLd: [{
        raw: '',
        valid: true,
        error: null,
        parsed: { '@type': 'Product', name: 'Touring helmet' },
      }],
      semanticStructure: {
        ...page().semanticStructure,
        metadataTraversalTruncated: true,
      },
    });

    const facts = extractIeaFacts({ observationId: 'obs-partial-schema', page: partial });
    const completeness = getIeaExtractionCompleteness(partial);

    expect(completeness.structuredData).toBe('partial');
    expect(facts.some((fact) => fact.predicate === 'product_name'
      && fact.value === 'Touring helmet'
      && fact.polarity === 'supports')).toBe(true);
    expect(facts.some((fact) => fact.predicate === 'offer_price')).toBe(false);
    expect(facts.some((fact) => fact.polarity === 'contradicts')).toBe(false);
  });

  it('distinguishes absent structured data from an observed negative fact', () => {
    const absent = page({
      structuredData: {
        ...page().structuredData,
        types: [],
        primaryTypes: [],
        jsonLdTypeCount: 0,
        productEntityCount: 0,
      },
      jsonLd: [],
      semanticStructure: {
        ...page().semanticStructure,
        traversalTruncated: false,
        metadataTraversalTruncated: false,
      },
      diagnostics: { ...page().diagnostics, textExtractionTruncated: false },
    });
    const facts = extractIeaFacts({ observationId: 'obs-no-schema', page: absent });

    expect(facts.some((fact) => fact.polarity === 'contradicts')).toBe(false);
    expect(facts.some((fact) => fact.predicate === 'schema_type')).toBe(false);
    expect(getIeaExtractionCompleteness(absent)).toEqual({
      document: 'complete',
      structuredData: 'complete',
      mainContent: 'unknown',
    });
  });

  it('preserves conflicting single-value observations without converting absence into conflict', () => {
    const first = page({
      jsonLd: [{
        raw: '', valid: true, error: null,
        parsed: { '@type': 'Organization', '@id': 'https://example.com/#org', legalName: 'Example One' },
      }],
    });
    const second = page({
      sourceUrl: 'https://example.com/about',
      jsonLd: [{
        raw: '', valid: true, error: null,
        parsed: { '@type': 'Organization', '@id': 'https://example.com/#org', legalName: 'Example Two' },
      }],
    });
    const firstFacts = extractIeaFacts({ observationId: 'obs-org-home', page: first });
    const secondFacts = extractIeaFacts({ observationId: 'obs-org-about', page: second });
    const merged = mergeIeaFacts([firstFacts, secondFacts])
      .filter((fact) => fact.predicate === 'organization_legal_name');

    expect(merged).toHaveLength(2);
    expect(new Set(merged.map((fact) => fact.contradictionKey)).size).toBe(1);
    expect(merged.every((fact) => fact.polarity === 'supports')).toBe(true);

    const noObservation = extractIeaFacts({
      observationId: 'obs-org-absent',
      page: page({ jsonLd: [] }),
    });
    expect(noObservation.some((fact) => fact.predicate === 'organization_legal_name')).toBe(false);
  });

  it('prefers explicit primary signals and resolves equal-priority metadata deterministically', () => {
    const base = extractIeaFacts({
      observationId: 'obs-primary-base',
      page: page(),
    }).find((fact) => fact.predicate === 'schema_type');
    expect(base).toBeDefined();
    if (!base) throw new Error('Expected a schema type fact.');

    const primaryZ: IeaExtractedFact = {
      ...base,
      signalId: 'explicit_primary_entity_type',
      explanation: 'Primary entity evidence Z.',
      sourceObservationId: 'obs-primary-z',
      sourceUrl: 'https://example.com/z',
      sourceObservations: [{ observationId: 'obs-primary-z', sourceUrl: 'https://example.com/z' }],
    };
    const primaryA: IeaExtractedFact = {
      ...base,
      signalId: 'explicit_primary_entity_type',
      explanation: 'Primary entity evidence A.',
      sourceObservationId: 'obs-primary-a',
      sourceUrl: 'https://example.com/a',
      sourceObservations: [{ observationId: 'obs-primary-a', sourceUrl: 'https://example.com/a' }],
    };
    const generic: IeaExtractedFact = {
      ...base,
      signalId: 'aggregate_schema_type',
      explanation: 'Aggregate schema type.',
      sourceObservationId: 'obs-aggregate',
      sourceUrl: 'https://example.com/aggregate',
      sourceObservations: [{ observationId: 'obs-aggregate', sourceUrl: 'https://example.com/aggregate' }],
    };

    const forward = mergeIeaFacts([[generic], [primaryZ], [primaryA]]);
    const reverse = mergeIeaFacts([[primaryA], [primaryZ], [generic]]);

    expect(forward).toEqual(reverse);
    expect(forward[0]).toMatchObject({
      signalId: 'explicit_primary_entity_type',
      explanation: 'Primary entity evidence A.',
    });
  });

  it('does not assign classifier weights during extraction', () => {
    const evidence = toIeaRoleEvidence(extractIeaFacts({ observationId: 'obs-1', page: page() }));
    expect(evidence.every((item) => item.contribution === 0)).toBe(true);
  });

  it('extracts a complete visible DOM product inventory without ItemList markup', () => {
    const parsed = page({
      structuredData: { ...page().structuredData, types: [], primaryTypes: [], jsonLdTypes: [], productEntityCount: 0 },
      jsonLd: [],
      mainContent: {
        hasMainLandmark: false,
        headings: [{ level: 1, text: 'Сумки-чохли' }],
        links: [
          { href: '/case-one', resolvedUrl: 'https://example.com/case-one', text: 'Сумка 130 см', rel: [], hreflang: null, target: null, type: null, linkKind: 'anchor', isInternal: true },
          { href: '/case-two', resolvedUrl: 'https://example.com/case-two', text: 'Сумка 90 см', rel: [], hreflang: null, target: null, type: null, linkKind: 'anchor', isInternal: true },
          { href: '/case-three', resolvedUrl: 'https://example.com/case-three', text: 'Сумка піксель', rel: [], hreflang: null, target: null, type: null, linkKind: 'anchor', isInternal: true },
        ],
        text: 'Сумки-чохли. Сортувати. Показано з 1 по 3 із 3.',
        textTruncated: false,
        extractionComplete: true,
        hasListingControls: true,
        listingItems: [
          { name: 'Сумка 130 см', url: 'https://example.com/case-one', priceText: '4500 грн' },
          { name: 'Сумка 90 см', url: 'https://example.com/case-two', priceText: '4500 грн' },
          { name: 'Сумка піксель', url: 'https://example.com/case-three', priceText: '4500 грн' },
        ],
      },
      semanticStructure: { ...page().semanticStructure, traversalTruncated: false, metadataTraversalTruncated: false },
      diagnostics: { ...page().diagnostics, textExtractionTruncated: false },
    });
    expect(getIeaListingEvidenceCompleteness(parsed)).toBe('complete');
    const facts = extractIeaFacts({ observationId: 'obs-dom-listing', page: parsed });
    expect(facts.filter((fact) => fact.predicate === 'listing_item_url')).toHaveLength(3);
    expect(facts.filter((fact) => fact.predicate === 'listing_item_url').every((fact) => fact.provenance.includes('dom_structure'))).toBe(true);
    expect(facts.find((fact) => fact.predicate === 'listing_item_count')?.value).toBe('3');
  });


  it('marks main-content evidence partial when its bounded text was truncated', () => {
    const parsed = page({
      mainContent: {
        hasMainLandmark: true,
        headings: [{ level: 1, text: 'Services' }],
        links: [],
        text: 'Bounded service description',
        textTruncated: true,
        extractionComplete: true,
      },
    });

    const snapshot = extractIeaPageSnapshot({ observationId: 'obs-main-truncated', page: parsed });

    expect(snapshot.mainContentText).toBe('Bounded service description');
    expect(snapshot.mainContentTextTruncated).toBe(true);
    expect(snapshot.completeness.mainContent).toBe('partial');
  });

  it('keeps legacy main-content snapshots readable without inventing text completeness', () => {
    const parsed = page({
      mainContent: {
        hasMainLandmark: true,
        headings: [{ level: 1, text: 'Services' }],
        links: [],
        extractionComplete: true,
      },
    });

    const snapshot = extractIeaPageSnapshot({ observationId: 'obs-main-legacy', page: parsed });

    expect(snapshot.mainContentText).toBeNull();
    expect(snapshot.mainContentTextTruncated).toBeNull();
    expect(snapshot.completeness.mainContent).toBe('complete');
  });

});
