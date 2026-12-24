export type PageTemplateType =
  | 'product'
  | 'product_listing'
  | 'article'
  | 'service'
  | 'organization'
  | 'local_business'
  | 'event'
  | 'recipe'
  | 'job'
  | 'profile'
  | 'webpage'
  | 'unknown';

export interface StructuredDataSummary {
  types: string[];
  /** Schema types identified as the page's main entity; empty means ambiguous. */
  primaryTypes?: string[];
  jsonLdTypeCount: number;
  microdataTypeCount: number;
  rdfaTypeCount: number;
  invalidJsonLdCount: number;
  itemScopeCount: number;
  /** Number of independently declared Product entities in Microdata/RDFa (not JSON-LD graph children). */
  productEntityCount: number;
  /** Whether an ItemList/CollectionPage explicitly contains Product list items. */
  hasProductListSchema?: boolean;
  /** Source-specific normalized type observations; optional for legacy crawl snapshots. */
  jsonLdTypes?: string[];
  microdataTypes?: string[];
  rdfaTypes?: string[];
  vocabularies: string[];
}

export interface PageTemplateSignal {
  type: PageTemplateType;
  confidence: number;
  evidence: string[];
  schemaTypes: string[];
  platformHints: string[];
  structuralFingerprint: string[];
}

function localTypeName(value: string): string {
  const trimmed = value.trim().replace(/[\/#]+$/, '');
  const tail = trimmed.split(/[\/#:]/).filter(Boolean).at(-1) ?? trimmed;
  return tail.toLowerCase();
}

const SUPPORTING_SCHEMA_TYPES = new Set([
  'webpage', 'website', 'webpageelement', 'organization', 'person',
  'breadcrumblist', 'sitenavigationelement', 'offer', 'aggregateoffer',
  'brand', 'imageobject', 'review', 'aggregaterating', 'rating',
  'postaladdress', 'contactpoint',
]);

interface JsonLdEntityRecord {
  id: string | null;
  types: string[];
  mainEntityRefs: string[];
  inlineMainEntityTypes: string[];
  listedItemTypes: string[];
  hasMainEntityOfPage: boolean;
}

function readInlineEntityTypes(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value];
  return values.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const rawType = (item as Record<string, unknown>)['@type'];
    return (Array.isArray(rawType) ? rawType : [rawType])
      .filter((type): type is string => typeof type === 'string' && Boolean(type.trim()))
      .map(localTypeName);
  });
}

function readListedItemTypes(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value];
  return values.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const record = item as Record<string, unknown>;
    const rawType = record['@type'];
    const ownTypes = (Array.isArray(rawType) ? rawType : [rawType])
      .filter((type): type is string => typeof type === 'string' && Boolean(type.trim()))
      .map(localTypeName);
    return [
      ...ownTypes,
      ...readListedItemTypes(record['item']),
      ...readListedItemTypes(record['itemListElement']),
    ];
  });
}

function readEntityReferences(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value];
  return values.flatMap((item) => {
    if (typeof item === 'string' && item.trim()) return [item.trim()];
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const id = (item as Record<string, unknown>)['@id'];
      if (typeof id === 'string' && id.trim()) return [id.trim()];
    }
    return [];
  });
}

function collectJsonLdEntities(value: unknown, output: JsonLdEntityRecord[], seen: Set<object>): void {
  if (!value || typeof value !== 'object' || seen.has(value as object)) return;
  seen.add(value as object);
  if (Array.isArray(value)) {
    for (const item of value) collectJsonLdEntities(item, output, seen);
    return;
  }

  const record = value as Record<string, unknown>;
  const rawType = record['@type'];
  const types = (Array.isArray(rawType) ? rawType : [rawType])
    .filter((type): type is string => typeof type === 'string' && Boolean(type.trim()))
    .map(localTypeName);
  if (types.length > 0) {
    const id = record['@id'];
    output.push({
      id: typeof id === 'string' && id.trim() ? id.trim() : null,
      types,
      mainEntityRefs: readEntityReferences(record['mainEntity']),
      inlineMainEntityTypes: readInlineEntityTypes(record['mainEntity']),
      listedItemTypes: types.some((type) => type === 'itemlist' || type === 'collectionpage')
        ? readListedItemTypes(record['itemListElement'])
        : [],
      hasMainEntityOfPage: readEntityReferences(record['mainEntityOfPage']).length > 0,
    });
  }

  // Only graph members are independent entities. Do not recurse through
  // itemListElement, item, publisher, author, or other descriptive properties.
  const graph = record['@graph'];
  if (graph && typeof graph === 'object') collectJsonLdEntities(graph, output, seen);
}

function resolveExplicitPrimaryTypes(candidateTypes: readonly string[]): Set<string> {
  const uniqueTypes = new Set(candidateTypes);
  const contentTypes = new Set([...uniqueTypes].filter((type) => !SUPPORTING_SCHEMA_TYPES.has(type)));
  if (contentTypes.size === 1) return contentTypes;
  if (contentTypes.size > 1) return new Set();
  return uniqueTypes.size === 1 ? uniqueTypes : new Set();
}

function collectJsonLdTypeSummary(jsonLd: Array<{ parsed: unknown | null; valid: boolean }>): {
  types: Set<string>;
  primaryTypes: Set<string>;
  hasProductListSchema: boolean;
} {
  const entities: JsonLdEntityRecord[] = [];
  for (const block of jsonLd) {
    if (block.valid) collectJsonLdEntities(block.parsed, entities, new Set());
  }

  const inlineMainEntityTypes = entities.flatMap((entity) => entity.inlineMainEntityTypes);
  const types = new Set([...entities.flatMap((entity) => entity.types), ...inlineMainEntityTypes]);
  const entitiesById = new Map(
    entities.filter((entity) => entity.id).map((entity) => [entity.id!, entity]),
  );
  const mainEntityRefs = entities.flatMap((entity) => entity.mainEntityRefs);
  const explicitlyLinked = mainEntityRefs.flatMap((id) => {
    const entity = entitiesById.get(id);
    return entity?.types ?? [];
  });
  if (explicitlyLinked.length > 0 || inlineMainEntityTypes.length > 0) {
    return {
      types,
      primaryTypes: resolveExplicitPrimaryTypes([...explicitlyLinked, ...inlineMainEntityTypes]),
      hasProductListSchema: entities.some((entity) =>
        entity.listedItemTypes.includes('product') || entity.listedItemTypes.includes('individualproduct'),
      ),
    };
  }

  // An entity that declares mainEntityOfPage identifies itself as the page's
  // principal subject (common Article -> WebPage graph direction).
  const mainEntityOfPageTypes = entities
    .filter((entity) => entity.hasMainEntityOfPage)
    .flatMap((entity) => entity.types);
  if (mainEntityOfPageTypes.length > 0) {
    return {
      types,
      primaryTypes: resolveExplicitPrimaryTypes(mainEntityOfPageTypes),
      hasProductListSchema: entities.some((entity) =>
        entity.listedItemTypes.includes('product') || entity.listedItemTypes.includes('individualproduct'),
      ),
    };
  }

  // Without an explicit relationship, ignore common supporting graph nodes
  // when one clear content entity remains. Do not guess between competing
  // content entities such as Article and Product.
  const entityTypes = entities.flatMap((entity) => entity.types);
  const contentTypes = new Set(entityTypes.filter((type) => !SUPPORTING_SCHEMA_TYPES.has(type)));
  // Collection schemas are useful listing signals, but an unrelated ItemList
  // can also appear on an Article or other content page (for example, related
  // resources). Prefer the collection only when Product is the sole other
  // content entity type; competing content entities remain ambiguous.
  const collectionTypes = new Set([...contentTypes].filter((type) => type === 'itemlist' || type === 'collectionpage'));
  const nonProductContentTypes = new Set(
    [...contentTypes].filter((type) => type !== 'itemlist' && type !== 'collectionpage' && type !== 'product' && type !== 'individualproduct'),
  );
  const hasProductListSchema = entities.some((entity) =>
    entity.listedItemTypes.includes('product') || entity.listedItemTypes.includes('individualproduct'),
  );
  if (collectionTypes.size > 0 && nonProductContentTypes.size > 0) {
    return { types, primaryTypes: new Set(), hasProductListSchema };
  }
  if (collectionTypes.size > 0) return { types, primaryTypes: collectionTypes, hasProductListSchema };
  if (contentTypes.size === 1) return { types, primaryTypes: contentTypes, hasProductListSchema };
  if (contentTypes.size > 1) return { types, primaryTypes: new Set(), hasProductListSchema };

  // An Organization or Person can itself be the subject when no other entity
  // type is present in the graph.
  return { types, primaryTypes: new Set(types), hasProductListSchema };
}

export function summarizeStructuredData(input: {
  jsonLd: Array<{ parsed: unknown | null; valid: boolean }>;
  microdataTypes?: readonly string[];
  rdfaTypes?: readonly string[];
  itemScopeCount?: number;
  vocabularies?: readonly string[];
}): StructuredDataSummary {
  const jsonLdSummary = collectJsonLdTypeSummary(input.jsonLd);
  const types = jsonLdSummary.types;
  const jsonLdHasContentEntity = [...jsonLdSummary.types]
    .some((type) => !SUPPORTING_SCHEMA_TYPES.has(type));
  const primaryTypes = new Set(jsonLdSummary.primaryTypes);
  const nonJsonLdPrimaryCandidates = new Set<string>();
  for (const value of [...(input.microdataTypes ?? []), ...(input.rdfaTypes ?? [])]) {
    for (const type of value.split(/\s+/).filter(Boolean)) {
      const normalized = localTypeName(type);
      types.add(normalized);
      if (!SUPPORTING_SCHEMA_TYPES.has(normalized)) nonJsonLdPrimaryCandidates.add(normalized);
    }
  }

  // An explicit JSON-LD main entity takes precedence over Microdata/RDFa
  // supporting entities. If JSON-LD contains competing content entities,
  // keep the primary type ambiguous rather than letting secondary markup
  // arbitrarily resolve the conflict. Otherwise use a single unambiguous
  // Microdata/RDFa type as the fallback.
  if (primaryTypes.size === 0 && !jsonLdHasContentEntity && nonJsonLdPrimaryCandidates.size === 1) {
    for (const type of nonJsonLdPrimaryCandidates) primaryTypes.add(type);
  }
  return {
    types: [...types].sort(),
    primaryTypes: [...primaryTypes].sort(),
    hasProductListSchema: jsonLdSummary.hasProductListSchema,
    jsonLdTypes: [...jsonLdSummary.types].sort(),
    microdataTypes: [...new Set((input.microdataTypes ?? []).flatMap((value) =>
      value.split(/\\s+/).filter(Boolean).map(localTypeName),
    ))].sort(),
    rdfaTypes: [...new Set((input.rdfaTypes ?? []).flatMap((value) =>
      value.split(/\\s+/).filter(Boolean).map(localTypeName),
    ))].sort(),
    jsonLdTypeCount: input.jsonLd.filter((item) => item.valid && item.parsed !== null).length,
    microdataTypeCount: input.microdataTypes?.length ?? 0,
    rdfaTypeCount: input.rdfaTypes?.length ?? 0,
    invalidJsonLdCount: input.jsonLd.filter((item) => !item.valid).length,
    itemScopeCount: input.itemScopeCount ?? 0,
    // Microdata and RDFa may both describe the same primary entity. Count
    // repeated Product entities within each syntax independently to avoid
    // treating one entity expressed in both syntaxes as a listing.
    productEntityCount: Math.max(
      (input.microdataTypes ?? []).flatMap((value) => value.split(/\s+/).filter(Boolean))
        .filter((value) => localTypeName(value) === 'product').length,
      (input.rdfaTypes ?? []).flatMap((value) => value.split(/\s+/).filter(Boolean))
        .filter((value) => localTypeName(value) === 'product').length,
    ),
    vocabularies: [...new Set(input.vocabularies ?? [])].sort(),
  };
}

export function inferPageTemplateSignal(input: {
  structuredData: StructuredDataSummary;
  elementCounts: Record<string, number>;
  hasFilterControls?: boolean;
  hasProductCards?: boolean;
  hasProductGallery?: boolean;
  hasProductPrice?: boolean;
  platformHints?: readonly string[];
  structuralFingerprint?: readonly string[];
}): PageTemplateSignal {
  const types = new Set(input.structuredData.primaryTypes ?? input.structuredData.types);
  const scores = new Map<PageTemplateType, { score: number; evidence: string[] }>();
  const add = (type: PageTemplateType, points: number, evidence: string) => {
    const current = scores.get(type) ?? { score: 0, evidence: [] };
    current.score += points;
    current.evidence.push(evidence);
    scores.set(type, current);
  };

  // Repeated Product Microdata/RDFa entities usually describe product cards on
  // a listing page, not the page's primary entity. JSON-LD graph children are
  // already excluded by collectJsonLdTypes above.
  const repeatedProductEntities = input.structuredData.productEntityCount >= 2;
  if ((types.has('product') || types.has('individualproduct')) && !repeatedProductEntities) add('product', 8, 'Schema.org Product');
  if (repeatedProductEntities) add('product_listing', 7, 'Виявлено кілька окремих Schema.org Product-сутностей (ознака товарного списку)');
  if (types.has('productgroup')) add('product', 6, 'Schema.org ProductGroup');
  if (types.has('offer') || types.has('aggregateoffer')) add('product', 2, 'Schema.org Offer');
  const hasProductEntityInGraph = input.structuredData.types.includes('product');
  const hasProductListSchema = input.structuredData.hasProductListSchema === true || hasProductEntityInGraph;
  if (types.has('itemlist') && hasProductListSchema) {
    add('product_listing', 5, 'Schema.org ItemList із Product-сутностями');
  }
  if (types.has('collectionpage') && hasProductListSchema) {
    add('product_listing', 3, 'Schema.org CollectionPage із Product-сутностями');
  }
  if (types.has('article') || types.has('blogposting') || types.has('newsarticle')) add('article', 8, 'Schema.org Article');
  if (types.has('service')) add('service', 8, 'Schema.org Service');
  if (types.has('localbusiness')) add('local_business', 8, 'Schema.org LocalBusiness');
  if (types.has('organization')) add('organization', 6, 'Schema.org Organization');
  if (types.has('event')) add('event', 8, 'Schema.org Event');
  if (types.has('recipe')) add('recipe', 8, 'Schema.org Recipe');
  if (types.has('jobposting')) add('job', 8, 'Schema.org JobPosting');
  if (types.has('person')) add('profile', 5, 'Schema.org Person');
  if (types.has('webpage') || types.has('webpageelement')) add('webpage', 1, 'Schema.org WebPage');

  if (input.hasProductCards) add('product_listing', 3, 'Виявлено повторювані картки товарів');
  if (input.hasFilterControls) add('product_listing', 2, 'Виявлено елементи фільтрації');
  if (input.hasProductGallery) add('product', 3, 'Виявлено галерею зображень товару');
  if (input.hasProductPrice) add('product', 2, 'Виявлено ціновий блок товару');
  if ((input.elementCounts['article'] ?? 0) > 0) add('article', 1, 'HTML article');
  if ((input.elementCounts['form'] ?? 0) > 0 && input.hasFilterControls) add('product_listing', 1, 'Форма фільтрації');

  const ranked = [...scores.entries()].sort((a, b) => b[1].score - a[1].score);
  const winner = ranked[0];
  const platformHints = [...new Set(input.platformHints ?? [])].sort();
  const structuralFingerprint = [...new Set(input.structuralFingerprint ?? [])].sort();
  if (!winner) return { type: 'unknown', confidence: 0, evidence: [], schemaTypes: input.structuredData.types, platformHints, structuralFingerprint };

  const secondScore = ranked[1]?.[1].score ?? 0;
  const confidence = Math.max(0, Math.min(0.99, winner[1].score / (winner[1].score + secondScore + 2)));
  return {
    type: winner[0],
    confidence: Number(confidence.toFixed(2)),
    evidence: winner[1].evidence,
    schemaTypes: input.structuredData.types,
    platformHints,
    structuralFingerprint,
  };
}
