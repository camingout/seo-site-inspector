import type {
  IeaEvidenceFamily,
  IeaEvidencePolarity,
  IeaExtractionCompleteness,
  IeaFactSource,
  IeaRoleEvidence,
} from '@seo-inspector/shared';
import type { ParsedPage } from '@seo-inspector/crawler';
import { createIeaFactIdentity, getIeaFactOwnership } from './fact-identity.js';

export interface IeaExtractedFact {
  factKey: string;
  contradictionKey: string | null;
  family: IeaEvidenceFamily;
  signalId: string;
  polarity: IeaEvidencePolarity;
  sourceObservationId: string;
  sourceUrl: string;
  explanation: string;
  value: string;
  subject: string;
  predicate: string;
  scope: 'page' | 'site_entity';
  provenance: IeaFactSource[];
  sourceObservations?: Array<{ observationId: string; sourceUrl: string }>;
  entityTypes?: string[];
}

export interface ExtractIeaFactsInput {
  observationId: string;
  page: ParsedPage;
}

function normalizedType(value: string): string {
  return value.trim()
    .replace(/^https?:\/\/(?:www\.)?schema\.org\//i, '')
    .replace(/^schema\.org\//i, '')
    .replace(/^schema:/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

// Only semantic types that map to mutually exclusive page roles participate
// in primary-role conflict detection. Supporting graph nodes such as WebPage,
// WebSite, BreadcrumbList, ImageObject, Person, and FAQPage may coexist.
const PRIMARY_PAGE_ROLE_MAP: Readonly<Record<string, string>> = {
  product: 'product_detail',
  article: 'article',
  newsarticle: 'article',
  blogposting: 'article',
  service: 'service_detail',
  collectionpage: 'category_listing',
  itemlist: 'category_listing',
  contactpage: 'contact',
  aboutpage: 'about_organization',
};
const PRIMARY_PAGE_ROLE_TYPES = new Set(Object.keys(PRIMARY_PAGE_ROLE_MAP));

type JsonLdRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonLdRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonLdRecord
    : null;
}

function asRecords(value: unknown): JsonLdRecord[] {
  return (Array.isArray(value) ? value : [value])
    .map(asRecord)
    .filter((item): item is JsonLdRecord => item !== null);
}

function scalarValues(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value])
    .filter((item): item is string | number => typeof item === 'string' || typeof item === 'number')
    .map((item) => String(item).trim())
    .filter(Boolean);
}

function namedValues(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value];
  return values.flatMap((item) => {
    if (typeof item === 'string') return item.trim() ? [item.trim()] : [];
    const record = asRecord(item);
    return record ? scalarValues(record.name) : [];
  });
}

const ORGANIZATION_TYPES = new Set([
  'organization', 'airline', 'consortium', 'corporation', 'educationalorganization',
  'fundingscheme', 'governmentorganization', 'librarysystem', 'medicalorganization',
  'ngo', 'newsmediaorganization', 'onlinebusiness', 'performinggroup', 'project',
  'researchorganization', 'sportsorganization', 'workersunion',
]);

const LOCAL_BUSINESS_TYPES = new Set([
  'localbusiness', 'animalshelter', 'automotivebusiness', 'autobodyshop', 'autodealer',
  'autopartsstore', 'autorental', 'autorepair', 'autowash', 'gasstation', 'motorcycledealer',
  'motorcyclerepair', 'childcare', 'dentist', 'drycleaningorlaundry', 'emergencyservice',
  'firestation', 'hospital', 'policestation', 'employmentagency', 'entertainmentbusiness',
  'adultentertainment', 'amusementpark', 'artgallery', 'casino', 'comedyclub', 'movietheater',
  'nightclub', 'financialservice', 'accountingservice', 'automatedteller', 'bank',
  'insuranceagency', 'foodestablishment', 'bakery', 'barorpub', 'brewery', 'cafeorcoffeeshop',
  'distillery', 'fastfoodrestaurant', 'icecreamshop', 'restaurant', 'winery', 'governmentoffice',
  'healthandbeautybusiness', 'beautysalon', 'dayspa', 'hairsalon', 'healthclub', 'nailsalon',
  'tattooparlor', 'homeandconstructionbusiness', 'electrician', 'generalcontractor', 'hvacbusiness',
  'housepainter', 'locksmith', 'movingcompany', 'plumber', 'roofingcontractor', 'internetcafe',
  'legalservice', 'attorney', 'notary', 'library', 'lodgingbusiness', 'bedandbreakfast',
  'campground', 'hostel', 'hotel', 'motel', 'resort', 'medicalbusiness', 'communityhealth',
  'diagnosticlab', 'medicalclinic', 'pharmacy', 'physician', 'veterinarycare', 'professionalservice',
  'radiostation', 'realestateagent', 'recyclingcenter', 'selfstorage', 'shoppingcenter',
  'sportsactivitylocation', 'bowlingalley', 'exercisegym', 'golfcourse', 'publicswimmingpool',
  'skiresort', 'sportsclub', 'stadiumorarena', 'tenniscomplex', 'store', 'bikestore', 'bookstore',
  'clothingstore', 'computerstore', 'departmentstore', 'electronicsstore', 'florist', 'furniturestore',
  'gardenstore', 'grocerystore', 'hardwarestore', 'hobbyshop', 'homegoodsstore', 'jewelrystore',
  'liquorstore', 'mensclothingstore', 'mobilephonestore', 'movierentalstore', 'musicstore',
  'officeequipmentstore', 'outletstore', 'pawnshop', 'petstore', 'shoestore', 'sportinggoodsstore',
  'tireshop', 'toystore', 'wholesalestore', 'televisionstation', 'touristinformationcenter',
  'travelagency',
]);

function schemaTypes(entity: JsonLdRecord): string[] {
  return (Array.isArray(entity['@type']) ? entity['@type'] : [entity['@type']])
    .filter((value): value is string => typeof value === 'string')
    .map(normalizedType)
    .filter(Boolean);
}

function isOrganizationEntity(entity: JsonLdRecord): boolean {
  const types = schemaTypes(entity);
  return types.length > 0
    && !types.some((type) => LOCAL_BUSINESS_TYPES.has(type))
    && types.every((type) => ORGANIZATION_TYPES.has(type));
}

function absoluteIdentifier(value: unknown, sourceUrl: string): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    return new URL(value.trim(), sourceUrl).toString();
  } catch {
    return null;
  }
}

function absoluteWebUrl(value: unknown, sourceUrl: string): string | null {
  const resolved = absoluteIdentifier(value, sourceUrl);
  if (!resolved) return null;
  try {
    const parsed = new URL(resolved);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function referenceValue(value: unknown, sourceUrl: string): string | null {
  if (typeof value === 'string') return absoluteIdentifier(value, sourceUrl);
  const record = asRecord(value);
  if (!record) return null;
  return absoluteIdentifier(record['@id'] ?? record.url, sourceUrl);
}

function siteEntityPropertyValues(predicate: string, value: unknown, sourceUrl: string): string[] {
  const values = Array.isArray(value) ? value : [value];
  if (predicate === 'organization_url' || predicate === 'website_url') {
    return [...new Set(values.map((item) => absoluteWebUrl(item, sourceUrl)).filter((item): item is string => item !== null))].sort();
  }
  if (predicate === 'organization_logo') {
    return [...new Set(values.map((item) => referenceValue(item, sourceUrl)).filter((item): item is string => item !== null))];
  }
  if (predicate === 'organization_same_as' || predicate === 'website_in_language') {
    return [...new Set(values.flatMap((item) => {
      if (typeof item !== 'string' || !item.trim()) return [];
      const normalized = predicate === 'organization_same_as'
        ? absoluteIdentifier(item, sourceUrl)
        : item.trim().split(' ').filter(Boolean).join('-').toLowerCase();
      return normalized ? [normalized] : [];
    }))].sort();
  }
  return [...new Set(values
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim().split(' ').filter(Boolean).join(' ')))].sort();
}

/** Extract site identity only from independently declared, eligible JSON-LD entities. */
function extractSiteEntityJsonLdFacts(input: {
  page: ParsedPage;
  observationId: string;
  add: (fact: Omit<IeaExtractedFact, 'factKey' | 'contradictionKey'>) => void;
}): void {
  const { page, observationId, add } = input;
  const entities = page.jsonLd
    .filter((block) => block.valid && block.parsed !== null)
    .flatMap((block) => jsonLdEntityRecords(block.parsed));
  const eligible = entities.filter((entity) =>
    schemaTypes(entity).includes('website') || isOrganizationEntity(entity));
  const byId = new Map<string, JsonLdRecord>();
  for (const entity of eligible) {
    const id = absoluteIdentifier(entity['@id'], page.sourceUrl);
    if (id) byId.set(id, entity);
  }

  const emit = (entityId: string, predicate: string, rawValue: unknown, entityType: string) => {
    const values = siteEntityPropertyValues(predicate, rawValue, page.sourceUrl);
    for (const value of values) {
      add({
        family: 'structured_semantic_data',
        subject: entityId,
        predicate,
        scope: 'site_entity',
        entityTypes: [entityType],
        signalId: `jsonld_${predicate}`,
        polarity: 'supports',
        sourceObservationId: observationId,
        sourceUrl: page.sourceUrl,
        explanation: 'Факт ідентичності сайту витягнуто зі збереженого JSON-LD.',
        value,
        provenance: ['json_ld'],
      });
    }
  };

  for (const entity of eligible) {
    const types = schemaTypes(entity);
    const isWebsite = types.includes('website');
    const isOrganization = !isWebsite && isOrganizationEntity(entity);
    const explicitId = absoluteIdentifier(entity['@id'], page.sourceUrl);
    const websiteUrl = absoluteWebUrl(entity.url, page.sourceUrl);
    const entityId = explicitId ?? (isWebsite ? websiteUrl : null);
    if (!entityId) continue;

    if (isOrganization) {
      emit(entityId, 'organization_name', entity.name, types.find((type) => ORGANIZATION_TYPES.has(type)) ?? 'organization');
      emit(entityId, 'organization_url', entity.url, types.find((type) => ORGANIZATION_TYPES.has(type)) ?? 'organization');
      emit(entityId, 'organization_legal_name', entity.legalName, types.find((type) => ORGANIZATION_TYPES.has(type)) ?? 'organization');
      emit(entityId, 'organization_description', entity.description, types.find((type) => ORGANIZATION_TYPES.has(type)) ?? 'organization');
      emit(entityId, 'organization_logo', entity.logo, types.find((type) => ORGANIZATION_TYPES.has(type)) ?? 'organization');
      emit(entityId, 'organization_same_as', entity.sameAs, types.find((type) => ORGANIZATION_TYPES.has(type)) ?? 'organization');
      continue;
    }

    emit(entityId, 'website_name', entity.name, 'website');
    emit(entityId, 'website_url', entity.url, 'website');
    emit(entityId, 'website_in_language', entity.inLanguage, 'website');

    const publishers = Array.isArray(entity.publisher) ? entity.publisher : [entity.publisher];
    for (const publisher of publishers) {
      const publisherRecord = asRecord(publisher);
      const publisherId = referenceValue(publisher, page.sourceUrl);
      if (!publisherId) continue;
      const resolvedPublisher = byId.get(publisherId) ?? publisherRecord;
      if (!resolvedPublisher || !isOrganizationEntity(resolvedPublisher)) continue;
      const resolvedId = absoluteIdentifier(resolvedPublisher['@id'], page.sourceUrl) ?? publisherId;
      emit(entityId, 'website_publisher', resolvedId, 'website');
    }
  }
}

/** Read only independent JSON-LD nodes, never arbitrary nested properties. */
function jsonLdEntityRecords(value: unknown): JsonLdRecord[] {
  const records: JsonLdRecord[] = [];
  const visit = (item: unknown) => {
    if (Array.isArray(item)) {
      for (const entry of item) visit(entry);
      return;
    }
    const record = asRecord(item);
    if (!record) return;
    if (record['@type']) records.push(record);
    if (record['@graph']) visit(record['@graph']);
  };
  visit(value);
  return records;
}

function singleDistinct(values: readonly string[]): string | null {
  const unique = [...new Set(values.map((value) => value.trim()).filter(Boolean))];
  return unique.length === 1 ? unique[0]! : null;
}

interface IeaItemListEntry { name: string | null; url: string | null; position: string | null }

function itemListRecords(page: ParsedPage): JsonLdRecord[] {
  const records = page.jsonLd
    .filter((block) => block.valid && block.parsed !== null)
    .flatMap((block) => jsonLdEntityRecords(block.parsed));
  const lists = records.flatMap((record) => {
    const ownTypes = schemaTypes(record);
    const nestedMainEntities = asRecords(record.mainEntity).filter((entity) => schemaTypes(entity).includes('itemlist'));
    return [...(ownTypes.includes('itemlist') ? [record] : []), ...nestedMainEntities];
  });
  return [...new Set(lists)];
}

function itemListEntries(list: JsonLdRecord, sourceUrl: string): IeaItemListEntry[] {
  return asRecords(list.itemListElement).map((entry) => {
    const item = asRecord(entry.item);
    const rawUrl = entry.url ?? item?.url ?? item?.['@id'] ?? (typeof entry.item === 'string' ? entry.item : null);
    return {
      name: singleDistinct([...scalarValues(entry.name), ...namedValues(entry.item)]),
      url: absoluteWebUrl(rawUrl, sourceUrl),
      position: singleDistinct(scalarValues(entry.position)),
    };
  });
}

/**
 * Listing completeness is independent from prose completeness. A bounded or
 * truncated category description can coexist with a complete, independently
 * corroborated ItemList inventory.
 */
export function getIeaListingEvidenceCompleteness(page: ParsedPage): 'complete' | 'partial' | 'unknown' {
  const lists = itemListRecords(page);
  if (lists.length === 0) {
    const visibleItems = page.mainContent?.listingItems ?? [];
    if (visibleItems.length === 0) return 'unknown';
    if (page.semanticStructure?.metadataTraversalTruncated === true
      || !page.mainContent?.extractionComplete
      || !page.mainContent.hasListingControls
      || visibleItems.length < 3
      || new Set(visibleItems.map((item) => item.url)).size !== visibleItems.length
      || visibleItems.some((item) => !item.name.trim() || !item.priceText.trim() || !absoluteWebUrl(item.url, page.sourceUrl))) return 'partial';
    const visibleItemUrls = new Set(visibleItems.map((item) => item.url));
    const corroboratedUrls = new Set(page.mainContent.links
      .filter((link) => link.isInternal === true && link.resolvedUrl && visibleItemUrls.has(link.resolvedUrl))
      .map((link) => link.resolvedUrl));
    if (corroboratedUrls.size < 2) return 'partial';
    return 'complete';
  }
  if (page.semanticStructure?.metadataTraversalTruncated === true) return 'partial';

  const bestList = [...lists].sort((left, right) =>
    asRecords(right.itemListElement).length - asRecords(left.itemListElement).length,
  )[0]!;
  const entries = itemListEntries(bestList, page.sourceUrl);
  const declaredCount = scalarValues(bestList.numberOfItems).map(Number).find(Number.isFinite);
  if (entries.length < 2 || entries.some((entry) => !entry.name || !entry.url)) return 'partial';
  if (declaredCount !== undefined && declaredCount !== entries.length) return 'partial';
  if (!page.mainContent?.extractionComplete) return 'partial';

  const itemUrls = new Set(entries.map((entry) => entry.url!));
  const visibleMatches = new Set(page.mainContent.links
    .filter((link) => link.isInternal === true && link.resolvedUrl && itemUrls.has(link.resolvedUrl))
    .map((link) => link.resolvedUrl));
  return visibleMatches.size >= 2 ? 'complete' : 'partial';
}

function extractPrimaryJsonLdRoleFacts(input: {
  page: ParsedPage;
  observationId: string;
  add: (fact: Omit<IeaExtractedFact, 'factKey' | 'contradictionKey'>) => void;
}): void {
  const { page, observationId, add } = input;
  const primaryTypes = new Set((page.structuredData.primaryTypes ?? []).map(normalizedType).filter(Boolean));
  const rolePrimaryTypes = new Set([...primaryTypes].filter((type) => PRIMARY_PAGE_ROLE_TYPES.has(type)));
  const primaryRoles = new Set([...rolePrimaryTypes].map((type) => PRIMARY_PAGE_ROLE_MAP[type]));
  if (primaryRoles.size !== 1) return;
  const primaryRole = [...primaryRoles][0];

  const entities = page.jsonLd
    .filter((block) => block.valid && block.parsed !== null)
    .flatMap((block) => jsonLdEntityRecords(block.parsed))
    .filter((entity) => {
      const types = (Array.isArray(entity['@type']) ? entity['@type'] : [entity['@type']])
        .filter((type): type is string => typeof type === 'string')
        .map(normalizedType);
      return types.some((type) => rolePrimaryTypes.has(type));
    });
  const itemLists = primaryRole === 'category_listing' ? itemListRecords(page) : [];
  if (entities.length === 0 && itemLists.length === 0) return;

  const addRoleFact = (predicate: string, value: string | null, explanation: string) => {
    if (!value) return;
    add({
      family: 'role_specific_content_facts',
      subject: page.sourceUrl,
      predicate,
      scope: 'page',
      signalId: `jsonld_${predicate}`,
      polarity: 'supports',
      sourceObservationId: observationId,
      sourceUrl: page.sourceUrl,
      explanation,
      value,
      provenance: ['json_ld'],
    });
  };
  const entityTypes = (entity: JsonLdRecord) =>
    (Array.isArray(entity['@type']) ? entity['@type'] : [entity['@type']])
      .filter((type): type is string => typeof type === 'string')
      .map(normalizedType);

  if (primaryRole === 'category_listing') {
    const entries = itemLists.flatMap((list) => itemListEntries(list, page.sourceUrl));
    const declaredCounts = itemLists.flatMap((list) => scalarValues(list.numberOfItems));
    const itemCount = singleDistinct(declaredCounts) ?? String(entries.length);
    addRoleFact('listing_item_count', itemCount,
      'Кількість позицій товарного ItemList витягнуто зі збереженого JSON-LD.');
    for (const entry of entries) {
      addRoleFact('listing_item_name', entry.name,
        'Назву позиції товарного ItemList витягнуто зі збереженого JSON-LD.');
      addRoleFact('listing_item_url', entry.url,
        'URL позиції товарного ItemList витягнуто зі збереженого JSON-LD.');
    }
  }

  if (primaryRole === 'product_detail') {
    addRoleFact('product_name', singleDistinct(entities.flatMap((entity) => scalarValues(entity.name))),
      'Назву Product витягнуто зі збереженого JSON-LD.');
    const offers = entities.flatMap((entity) => asRecords(entity.offers));
    const eligibleOffers = offers.filter((offer) => {
      if (!offer['@type']) return true;
      const types = entityTypes(offer);
      return types.includes('offer') || types.includes('aggregateoffer');
    });
    addRoleFact('offer_price', singleDistinct(eligibleOffers.flatMap((offer) => scalarValues(offer.price))),
      'Ціну Offer витягнуто зі збереженого JSON-LD.');
    addRoleFact('offer_currency', singleDistinct(eligibleOffers.flatMap((offer) => scalarValues(offer.priceCurrency))),
      'Валюту Offer витягнуто зі збереженого JSON-LD.');
    addRoleFact('offer_availability', singleDistinct(eligibleOffers.flatMap((offer) => scalarValues(offer.availability))),
      'Наявність Offer витягнуто зі збереженого JSON-LD.');
  }

  if (primaryRole === 'article') {
    addRoleFact('article_author', singleDistinct(entities.flatMap((entity) => namedValues(entity.author))),
      'Автор Article витягнутий зі збереженого JSON-LD.');
    addRoleFact('article_date', singleDistinct(entities.flatMap((entity) => scalarValues(entity.datePublished))),
      'Дату публікації Article витягнуто зі збереженого JSON-LD.');
    const hasArticleBody = entities.some((entity) => scalarValues(entity.articleBody).length > 0);
    addRoleFact('article_body_presence', hasArticleBody ? 'present' : null,
      'Наявність articleBody визначена зі збереженого JSON-LD.');
  }

  if (primaryRole === 'service_detail') {
    addRoleFact('service_proposition', singleDistinct(entities.flatMap((entity) => scalarValues(entity.description))),
      'Опис Service витягнуто зі збереженого JSON-LD.');
    addRoleFact('service_provider', singleDistinct(entities.flatMap((entity) => namedValues(entity.provider))),
      'Постачальника Service витягнуто зі збереженого JSON-LD.');

    // Resolve Service.provider only through an independently declared eligible
    // Organization node in the same stored JSON-LD graph. Names are never used
    // to establish identity, and LocalBusiness entities remain excluded.
    const declaredOrganizations = new Map<string, JsonLdRecord>();
    const declaredEntities = page.jsonLd
      .filter((block) => block.valid && block.parsed !== null)
      .flatMap((block) => jsonLdEntityRecords(block.parsed));
    for (const declared of declaredEntities) {
      if (!isOrganizationEntity(declared)) continue;
      const id = absoluteIdentifier(declared['@id'], page.sourceUrl);
      if (id) declaredOrganizations.set(id, declared);
    }
    const providerIds = new Set<string>();
    for (const service of entities) {
      for (const provider of Array.isArray(service.provider) ? service.provider : [service.provider]) {
        const providerRecord = asRecord(provider);
        if (providerRecord && providerRecord['@type'] && !isOrganizationEntity(providerRecord)) continue;
        const providerId = referenceValue(provider, page.sourceUrl);
        if (providerId && declaredOrganizations.has(providerId)) providerIds.add(providerId);
      }
    }
    for (const providerId of [...providerIds].sort()) {
      add({
        family: 'structured_semantic_data',
        subject: page.sourceUrl,
        predicate: 'service_provider_entity',
        scope: 'page',
        signalId: 'jsonld_service_provider_entity',
        polarity: 'supports',
        sourceObservationId: observationId,
        sourceUrl: page.sourceUrl,
        explanation: 'Зв’язок Service.provider з окремо оголошеною Organization встановлено за явним @id у збереженому JSON-LD.',
        value: providerId,
        provenance: ['json_ld'],
        entityTypes: ['service'],
      });
    }

    const providers = entities.flatMap((entity) => asRecords(entity.provider));
    const contactPoints = providers.flatMap((provider) => asRecords(provider.contactPoint));
    const contactMethods = new Set<string>();
    const contactValues = new Set<string>();
    for (const contactPoint of contactPoints) {
      for (const method of ['email', 'telephone', 'url'] as const) {
        for (const value of scalarValues(contactPoint[method])) {
          contactMethods.add(method);
          contactValues.add(`${method}:${value}`);
        }
      }
    }
    for (const method of [...contactMethods].sort()) {
      addRoleFact('contact_method', method, 'Канал зв’язку Service витягнуто з ContactPoint у збереженому JSON-LD.');
    }
    for (const value of [...contactValues].sort()) {
      addRoleFact('contact_point', value, 'Контактні дані Service витягнуто з ContactPoint у збереженому JSON-LD.');
    }
  }
}


/** Extract only explicit BreadcrumbList/ListItem nodes from valid stored JSON-LD. */
function extractBreadcrumbJsonLdFacts(input: {
  page: ParsedPage;
  observationId: string;
  add: (fact: Omit<IeaExtractedFact, 'factKey' | 'contradictionKey'>) => void;
}): void {
  const { page, observationId, add } = input;
  const breadcrumbLists = page.jsonLd
    .filter((block) => block.valid && block.parsed !== null)
    .flatMap((block) => jsonLdEntityRecords(block.parsed))
    .filter((entity) => {
      const types = (Array.isArray(entity['@type']) ? entity['@type'] : [entity['@type']])
        .filter((type): type is string => typeof type === 'string')
        .map(normalizedType);
      return types.includes('breadcrumblist');
    });

  for (const breadcrumbList of breadcrumbLists) {
    for (const listItem of asRecords(breadcrumbList.itemListElement)) {
      const position = singleDistinct(scalarValues(listItem.position));
      const item = listItem.item;
      const label = singleDistinct([
        ...scalarValues(listItem.name),
        ...namedValues(item),
        ...(typeof item === 'string' ? scalarValues(item) : []),
      ]);
      if (position) {
        add({
          family: 'breadcrumb_hierarchy_context',
          subject: page.sourceUrl,
          predicate: 'breadcrumb_position',
          scope: 'page',
          signalId: 'jsonld_breadcrumb_position',
          polarity: 'supports',
          sourceObservationId: observationId,
          sourceUrl: page.sourceUrl,
          explanation: 'Позицію елемента BreadcrumbList витягнуто зі збереженого JSON-LD.',
          value: position,
          provenance: ['json_ld'],
        });
      }
      if (label) {
        add({
          family: 'breadcrumb_hierarchy_context',
          subject: page.sourceUrl,
          predicate: 'breadcrumb_item',
          scope: 'page',
          signalId: 'jsonld_breadcrumb_item',
          polarity: 'supports',
          sourceObservationId: observationId,
          sourceUrl: page.sourceUrl,
          explanation: 'Назву елемента BreadcrumbList витягнуто зі збереженого JSON-LD.',
          value: position ? `${position}:${label}` : label,
          provenance: ['json_ld'],
        });
      }
    }
  }
}


/** Extract parent path segments as supporting context; never use the leaf slug. */
function extractUrlDirectoryFacts(input: {
  page: ParsedPage;
  observationId: string;
  add: (fact: Omit<IeaExtractedFact, 'factKey' | 'contradictionKey'>) => void;
}): void {
  const { page, observationId, add } = input;
  let segments: string[];
  try {
    segments = new URL(page.sourceUrl).pathname.split('/').filter(Boolean);
  } catch {
    return;
  }
  for (const rawSegment of segments.slice(0, -1)) {
    let value: string;
    try {
      value = decodeURIComponent(rawSegment).trim();
    } catch {
      value = rawSegment.trim();
    }
    if (!value) continue;
    add({
      family: 'url_path_structure',
      subject: page.sourceUrl,
      predicate: 'url_directory',
      scope: 'page',
      signalId: 'url_parent_directory',
      polarity: 'supports',
      sourceObservationId: observationId,
      sourceUrl: page.sourceUrl,
      explanation: 'Сегмент батьківського каталогу URL збережено як допоміжний контекст; кінцевий slug не використовується.',
      value,
      provenance: ['url_path'],
    });
  }
}

/**
 * Describes which parts of the stored page snapshot were fully available to
 * extraction. Missing completeness metadata in older snapshots stays unknown.
 */
export function getIeaExtractionCompleteness(page: ParsedPage): IeaExtractionCompleteness {
  const traversalTruncated = page.semanticStructure?.traversalTruncated;
  const textExtractionTruncated = page.diagnostics?.textExtractionTruncated;
  const metadataTraversalTruncated = page.semanticStructure?.metadataTraversalTruncated;

  return {
    document: traversalTruncated === true || textExtractionTruncated === true
      ? 'partial'
      : traversalTruncated === false && textExtractionTruncated === false
        ? 'complete'
        : 'unknown',
    structuredData: metadataTraversalTruncated === true
      ? 'partial'
      : metadataTraversalTruncated === false
        ? 'complete'
        : 'unknown',
    mainContent: page.mainContent
      ? page.mainContent.extractionComplete && page.mainContent.textTruncated !== true ? 'complete' : 'partial'
      : 'unknown',
  };
}

/**
 * Extracts only facts already present in a ParsedPage snapshot.
 * It performs no I/O and deliberately does not infer roles or score evidence.
 */
export function extractIeaFacts(input: ExtractIeaFactsInput): IeaExtractedFact[] {
  const { page, observationId } = input;
  const facts = new Map<string, IeaExtractedFact>();
  const add = (fact: Omit<IeaExtractedFact, 'factKey' | 'contradictionKey'>) => {
    const ownership = getIeaFactOwnership(fact.predicate);
    if (ownership !== fact.family) {
      throw new Error(`IEA fact predicate "${fact.predicate}" is not owned by family "${fact.family}".`);
    }
    const { factKey, contradictionKey } = createIeaFactIdentity({
      scope: fact.scope,
      subject: fact.subject,
      predicate: fact.predicate,
      value: fact.value,
    });
    const sourceObservation = { observationId: fact.sourceObservationId, sourceUrl: fact.sourceUrl };
    const existing = facts.get(factKey);
    if (existing) {
      existing.provenance = [...new Set([...existing.provenance, ...fact.provenance])].sort();
      existing.entityTypes = [...new Set([...(existing.entityTypes ?? []), ...(fact.entityTypes ?? [])])].sort();
      existing.sourceObservations = mergeSourceObservations(existing.sourceObservations ?? [], [sourceObservation]);
      // Preserve the semantic distinction that this fact represents the parser's
      // explicit primary entity, even when its identity was first created by the
      // aggregate schema-type observation above.
      if (fact.signalId === 'explicit_primary_entity_type') {
        existing.signalId = fact.signalId;
        existing.explanation = fact.explanation;
      }
      return;
    }
    facts.set(factKey, {
      ...fact,
      factKey,
      contradictionKey,
      provenance: [...new Set(fact.provenance)].sort(),
      sourceObservations: [sourceObservation],
    });
  };

  const sourceTypeEntries: Array<[IeaFactSource, readonly string[]]> = [
    ['json_ld', page.structuredData.jsonLdTypes ?? []],
    ['microdata', page.structuredData.microdataTypes ?? []],
    ['rdfa', page.structuredData.rdfaTypes ?? []],
  ];
  const structuredTypeSources = new Map<string, Set<IeaFactSource>>();

  for (const [source, values] of sourceTypeEntries) {
    for (const rawType of values) {
      const type = normalizedType(rawType);
      if (!type) continue;
      const sources = structuredTypeSources.get(type) ?? new Set<IeaFactSource>();
      sources.add(source);
      structuredTypeSources.set(type, sources);
    }
  }

  const aggregateTypes = new Set([
    ...page.structuredData.types,
    ...(page.structuredData.primaryTypes ?? []),
  ].map(normalizedType).filter(Boolean));

  for (const type of [...aggregateTypes].sort()) {
    const provenance = structuredTypeSources.get(type);
    add({
      family: 'structured_semantic_data',
      subject: page.sourceUrl,
      predicate: 'schema_type',
      scope: 'page',
      signalId: `schema_type:${type}`,
      polarity: 'supports',
      sourceObservationId: observationId,
      sourceUrl: page.sourceUrl,
      explanation: `Наявна Schema.org сутність типу ${type}.`,
      value: type,
      provenance: provenance?.size ? [...provenance] : ['legacy_aggregate'],
    });
  }

  extractSiteEntityJsonLdFacts({ page, observationId, add });
  extractPrimaryJsonLdRoleFacts({ page, observationId, add });
  const itemListUrls = new Set(itemListRecords(page)
    .flatMap((list) => itemListEntries(list, page.sourceUrl))
    .map((entry) => entry.url)
    .filter((url): url is string => url !== null));
  if (itemListUrls.size > 0 && page.mainContent) {
    for (const link of page.mainContent.links) {
      if (link.isInternal !== true || !link.resolvedUrl || !itemListUrls.has(link.resolvedUrl)) continue;
      add({
        family: 'role_specific_content_facts',
        subject: page.sourceUrl,
        predicate: 'listing_item_url',
        scope: 'page',
        signalId: 'visible_listing_item_url',
        polarity: 'supports',
        sourceObservationId: observationId,
        sourceUrl: page.sourceUrl,
        explanation: 'Посилання на товарну позицію ItemList також присутнє у видимому основному вмісті сторінки.',
        value: link.resolvedUrl,
        provenance: ['main_content'],
      });
    }
  }
  if (itemListUrls.size === 0 && getIeaListingEvidenceCompleteness(page) === 'complete' && page.mainContent?.listingItems) {
    const items = page.mainContent.listingItems;
    add({
      family: 'role_specific_content_facts', subject: page.sourceUrl, predicate: 'listing_item_count',
      scope: 'page', signalId: 'visible_dom_listing_item_count', polarity: 'supports',
      sourceObservationId: observationId, sourceUrl: page.sourceUrl,
      explanation: 'Кількість повторюваних видимих товарних карток визначено за структурою DOM та цінами.',
      value: String(items.length), provenance: ['dom_structure'],
    });
    for (const item of items) {
      add({
        family: 'role_specific_content_facts', subject: page.sourceUrl, predicate: 'listing_item_name',
        scope: 'page', signalId: 'visible_dom_listing_item_name', polarity: 'supports',
        sourceObservationId: observationId, sourceUrl: page.sourceUrl,
        explanation: 'Назву позиції витягнуто з повторюваної видимої товарної картки.',
        value: item.name, provenance: ['dom_structure'],
      });
      add({
        family: 'role_specific_content_facts', subject: page.sourceUrl, predicate: 'listing_item_url',
        scope: 'page', signalId: 'visible_dom_listing_item_url', polarity: 'supports',
        sourceObservationId: observationId, sourceUrl: page.sourceUrl,
        explanation: 'URL позиції витягнуто з повторюваної видимої товарної картки.',
        value: item.url, provenance: ['dom_structure'],
      });
    }
  }
  extractUrlDirectoryFacts({ page, observationId, add });
  extractBreadcrumbJsonLdFacts({ page, observationId, add });

  for (const relationship of page.structuredDataRelationships) {
    if (relationship.kind !== 'breadcrumb') continue;
    const target = relationship.targetUrl;
    add({
      family: 'breadcrumb_hierarchy_context',
      subject: page.sourceUrl,
      predicate: 'breadcrumb_target',
      scope: 'page',
      signalId: 'structured_breadcrumb_target',
      polarity: 'supports',
      sourceObservationId: observationId,
      sourceUrl: page.sourceUrl,
      explanation: 'BreadcrumbList містить посилання на сторінку ієрархії.',
      value: target,
      provenance: ['structured_relationship'],
    });
  }

  const mainEntityTypes = [...new Set((page.structuredData.primaryTypes ?? [])
    .map(normalizedType)
    .filter((type) => PRIMARY_PAGE_ROLE_TYPES.has(type)))].sort();
  const mainEntityRoles = new Set(mainEntityTypes.map((type) => PRIMARY_PAGE_ROLE_MAP[type]));
  const [primaryEntityType] = mainEntityTypes;
  if (mainEntityRoles.size === 1 && primaryEntityType) {
    add({
      family: 'structured_semantic_data',
      subject: page.sourceUrl,
      predicate: 'schema_type',
      scope: 'page',
      signalId: 'explicit_primary_entity_type',
      polarity: 'supports',
      sourceObservationId: observationId,
      sourceUrl: page.sourceUrl,
      explanation: 'Парсер визначив одну явну основну Schema.org сутність сторінки.',
      value: primaryEntityType,
      provenance: [...(structuredTypeSources.get(primaryEntityType) ?? new Set<IeaFactSource>(['legacy_aggregate']))],
    });
  } else if (mainEntityRoles.size > 1) {
    const conflictProvenance = new Set<IeaFactSource>();
    for (const type of mainEntityTypes) {
      for (const source of structuredTypeSources.get(type) ?? (['legacy_aggregate'] as IeaFactSource[])) conflictProvenance.add(source);
    }
    add({
      family: 'structured_semantic_data',
      subject: page.sourceUrl,
      predicate: 'primary_entity_type_conflict',
      scope: 'page',
      signalId: 'conflicting_primary_entity_types',
      polarity: 'contradicts',
      sourceObservationId: observationId,
      sourceUrl: page.sourceUrl,
      explanation: 'Структуровані дані містять кілька несумісних кандидатів основної сутності.',
      value: mainEntityTypes.sort().join('|'),
      provenance: [...conflictProvenance],
    });
  }

  if (page.mainContent) {
    if (page.mainContent.hasMainLandmark) {
      add({
        family: 'main_content_semantics',
        subject: page.sourceUrl,
        predicate: 'main_landmark',
        scope: 'page',
        signalId: 'main_landmark_present',
        polarity: 'supports',
        sourceObservationId: observationId,
        sourceUrl: page.sourceUrl,
        explanation: 'Документ містить семантичну область основного вмісту <main>.',
        value: 'present',
        provenance: ['main_content'],
      });
    }
    for (const heading of page.mainContent.headings) {
      const value = heading.text.trim().replace(/\s+/g, ' ');
      if (!value) continue;
      add({
        family: 'main_content_semantics',
        subject: page.sourceUrl,
        predicate: `main_heading_h${heading.level}`,
        scope: 'page',
        signalId: `main_heading_h${heading.level}`,
        polarity: 'supports',
        sourceObservationId: observationId,
        sourceUrl: page.sourceUrl,
        explanation: `Заголовок H${heading.level} витягнуто саме з основного вмісту сторінки.`,
        value,
        provenance: ['main_content'],
      });
    }

    for (const link of page.mainContent.links) {
      if (link.isInternal !== true || !link.resolvedUrl) continue;
      add({
        family: 'internal_link_relationships',
        subject: page.sourceUrl,
        predicate: 'main_content_link_target',
        scope: 'page',
        signalId: 'main_content_internal_link_target',
        polarity: 'supports',
        sourceObservationId: observationId,
        sourceUrl: page.sourceUrl,
        explanation: 'Внутрішню ціль посилання витягнуто з основного вмісту сторінки.',
        value: link.resolvedUrl,
        provenance: ['main_content'],
      });
    }
  }

  return [...facts.values()].sort((a, b) =>
    a.family.localeCompare(b.family) || a.factKey.localeCompare(b.factKey),
  );
}

function mergeSourceObservations(
  left: Array<{ observationId: string; sourceUrl: string }>,
  right: Array<{ observationId: string; sourceUrl: string }>,
): Array<{ observationId: string; sourceUrl: string }> {
  const unique = new Map<string, { observationId: string; sourceUrl: string }>();
  for (const item of [...left, ...right]) unique.set(`${item.observationId}\\u0000${item.sourceUrl}`, item);
  return [...unique.values()].sort((a, b) =>
    a.observationId.localeCompare(b.observationId) || a.sourceUrl.localeCompare(b.sourceUrl),
  );
}

/** Merge facts from multiple stored page snapshots by their stable fact identity. */
export function mergeIeaFacts(factGroups: readonly (readonly IeaExtractedFact[])[]): IeaExtractedFact[] {
  const merged = new Map<string, IeaExtractedFact>();
  for (const fact of factGroups.flat()) {
    const existing = merged.get(fact.factKey);
    if (!existing) {
      merged.set(fact.factKey, {
        ...fact,
        provenance: [...new Set(fact.provenance)].sort(),
        entityTypes: [...new Set(fact.entityTypes ?? [])].sort(),
        sourceObservations: mergeSourceObservations(
          fact.sourceObservations ?? [{ observationId: fact.sourceObservationId, sourceUrl: fact.sourceUrl }],
          [],
        ),
      });
      continue;
    }
    existing.provenance = [...new Set([...existing.provenance, ...fact.provenance])].sort();
    existing.entityTypes = [...new Set([...(existing.entityTypes ?? []), ...(fact.entityTypes ?? [])])].sort();
    existing.sourceObservations = mergeSourceObservations(
      existing.sourceObservations ?? [{ observationId: existing.sourceObservationId, sourceUrl: existing.sourceUrl }],
      fact.sourceObservations ?? [{ observationId: fact.sourceObservationId, sourceUrl: fact.sourceUrl }],
    );
    // A merged fact must not depend on which page group happened to arrive first.
    // Keep the explicit primary-entity semantic when present; otherwise select a
    // stable representative signal and its matching explanation.
    const existingSignalPriority = existing.signalId === 'explicit_primary_entity_type' ? 0 : 1;
    const incomingSignalPriority = fact.signalId === 'explicit_primary_entity_type' ? 0 : 1;
    const signalOrder = fact.signalId.localeCompare(existing.signalId)
      || fact.explanation.localeCompare(existing.explanation);
    if (
      incomingSignalPriority < existingSignalPriority
      || (incomingSignalPriority === existingSignalPriority && signalOrder < 0)
    ) {
      existing.signalId = fact.signalId;
      existing.explanation = fact.explanation;
    }
    const first = existing.sourceObservations[0];
    if (first) {
      existing.sourceObservationId = first.observationId;
      existing.sourceUrl = first.sourceUrl;
    }
  }
  return [...merged.values()].sort((a, b) => a.factKey.localeCompare(b.factKey));
}

/** Convert extracted facts to the shared evidence contract without assigning weight. */
export function toIeaRoleEvidence(facts: readonly IeaExtractedFact[]): IeaRoleEvidence[] {
  return facts.map((fact) => ({
    family: fact.family,
    signalId: fact.signalId,
    polarity: fact.polarity,
    contribution: 0,
    sourceObservationId: fact.sourceObservationId,
    sourceUrl: fact.sourceUrl,
    explanation: fact.explanation,
    factKey: fact.factKey,
    provenance: fact.provenance,
  }));
}
