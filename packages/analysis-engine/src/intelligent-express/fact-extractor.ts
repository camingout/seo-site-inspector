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
  scope: 'page';
  provenance: IeaFactSource[];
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
      ? page.mainContent.extractionComplete ? 'complete' : 'partial'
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
    const existing = facts.get(factKey);
    if (existing) {
      existing.provenance = [...new Set([...existing.provenance, ...fact.provenance])].sort();
      return;
    }
    facts.set(factKey, { ...fact, factKey, contradictionKey, provenance: [...new Set(fact.provenance)].sort() });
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

  extractPrimaryJsonLdRoleFacts({ page, observationId, add });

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

  const mainEntityTypes = [...new Set((page.structuredData.primaryTypes ?? []).map(normalizedType).filter(Boolean))];
  const [primaryEntityType] = mainEntityTypes;
  if (mainEntityTypes.length === 1 && primaryEntityType) {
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
  } else if (mainEntityTypes.length > 1) {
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
  }

  return [...facts.values()].sort((a, b) =>
    a.family.localeCompare(b.family) || a.factKey.localeCompare(b.factKey),
  );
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
