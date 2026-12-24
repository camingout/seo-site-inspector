import type {
  IeaEvidenceFamily,
  IeaEvidencePolarity,
  IeaRoleEvidence,
} from '@seo-inspector/shared';
import type { ParsedPage } from '@seo-inspector/crawler';

export interface IeaExtractedFact {
  factKey: string;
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
}

export interface ExtractIeaFactsInput {
  observationId: string;
  page: ParsedPage;
}

function normalizedType(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function stableFactKey(subject: string, predicate: string, value: string): string {
  return [subject.trim(), predicate.trim(), value.trim().toLowerCase().replace(/\s+/g, ' ')].join(':');
}

/**
 * Extracts only facts already present in a ParsedPage snapshot.
 * It performs no I/O and deliberately does not infer roles or score evidence.
 */
export function extractIeaFacts(input: ExtractIeaFactsInput): IeaExtractedFact[] {
  const { page, observationId } = input;
  const facts = new Map<string, IeaExtractedFact>();
  const add = (fact: Omit<IeaExtractedFact, 'factKey'>) => {
    const factKey = stableFactKey(fact.subject, fact.predicate, fact.value);
    if (!facts.has(factKey)) facts.set(factKey, { ...fact, factKey });
  };

  const schemaTypes = new Set([
    ...page.structuredData.types,
    ...(page.structuredData.primaryTypes ?? []),
  ].map(normalizedType).filter(Boolean));

  for (const type of [...schemaTypes].sort()) {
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
    });
  }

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
    });
  } else if (mainEntityTypes.length > 1) {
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
      });
    }
    for (const heading of page.mainContent.headings) {
      const value = heading.text.trim().replace(/\\s+/g, ' ');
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
  }));
}
