import type { IeaPageRole } from '@seo-inspector/shared';
import type { IeaExtractedFact } from './fact-extractor.js';
import type { IeaExtractedPageSnapshot } from './snapshot-extractor.js';

export interface IeaStructuralRoleHint {
  role: Exclude<IeaPageRole, 'unknown' | 'other'>;
  signalIds: string[];
  factKeys: string[];
  sourceObservationIds: string[];
  sourceUrls: string[];
  explanation: string;
}

export type IeaStructuralAssessmentStatus =
  | 'hints_available'
  | 'no_structural_hint'
  | 'conflicting_structural_hints';

export interface IeaStructuralPageAssessment {
  pageUrl: string;
  layer: 'structural_v1';
  status: IeaStructuralAssessmentStatus;
  /** These are preliminary hints, never final page-role classifications. */
  candidates: IeaStructuralRoleHint[];
  /** The next classifier layer must still run; this layer never claims completeness. */
  requiresFurtherClassification: true;
}

const PRIMARY_TYPE_ROLE: Readonly<Record<string, IeaStructuralRoleHint['role']>> = {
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

function isRootUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.pathname === '/' || url.pathname === '';
  } catch {
    return false;
  }
}

function isPrimaryTypeFact(fact: IeaExtractedFact): boolean {
  return fact.predicate === 'schema_type' && fact.signalId === 'explicit_primary_entity_type';
}

function toHint(role: IeaStructuralRoleHint['role'], facts: readonly IeaExtractedFact[], explanation: string): IeaStructuralRoleHint {
  return {
    role,
    signalIds: [...new Set(facts.map((fact) => fact.signalId))].sort(),
    factKeys: [...new Set(facts.map((fact) => fact.factKey))].sort(),
    sourceObservationIds: [...new Set(facts.flatMap((fact) =>
      (fact.sourceObservations ?? [{ observationId: fact.sourceObservationId, sourceUrl: fact.sourceUrl }])
        .map((source) => source.observationId),
    ))].sort(),
    sourceUrls: [...new Set(facts.map((fact) => fact.sourceUrl))].sort(),
    explanation,
  };
}

/**
 * Produces structural role hints from facts already extracted from the stored
 * IEA snapshot. It does not inspect raw HTML, perform I/O, score candidates,
 * select a primary role, or infer that a missing schema type disproves a role.
 */
export function assessIeaStructuralPage(
  snapshot: Pick<IeaExtractedPageSnapshot, 'pageUrl' | 'facts'>,
): IeaStructuralPageAssessment {
  const grouped = new Map<IeaStructuralRoleHint['role'], IeaExtractedFact[]>();
  const primaryTypeFacts = snapshot.facts.filter(isPrimaryTypeFact);

  for (const fact of primaryTypeFacts) {
    const role = PRIMARY_TYPE_ROLE[fact.value.trim().toLowerCase().replace(/[^a-z0-9]/g, '')];
    if (!role) continue;
    const existing = grouped.get(role) ?? [];
    existing.push(fact);
    grouped.set(role, existing);
  }

  // A root URL alone is not evidence of a homepage. Require independently
  // extracted site identity from the same stored page snapshot.
  if (isRootUrl(snapshot.pageUrl)) {
    const identityFacts = snapshot.facts.filter((fact) =>
      fact.scope === 'site_entity'
      && ['website_name', 'website_url', 'organization_name', 'organization_legal_name'].includes(fact.predicate),
    );
    if (identityFacts.length > 0) grouped.set('home', identityFacts);
  }

  const candidates = [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([role, facts]) => toHint(
      role,
      facts,
      role === 'service_detail'
        ? 'Знайдено явну основну Service-сутність у структурованих даних. Її відсутність не виключає сервісну сторінку.'
        : role === 'home'
          ? 'Кореневу сторінку підтверджено незалежними фактами ідентичності сайту.'
          : 'Знайдено явну основну семантичну сутність, що відповідає попередній підказці ролі.',
    ));

  const hasPrimaryConflict = snapshot.facts.some((fact) =>
    fact.predicate === 'primary_entity_type_conflict' && fact.polarity === 'contradicts',
  );
  const status: IeaStructuralAssessmentStatus = hasPrimaryConflict
    ? 'conflicting_structural_hints'
    : candidates.length > 0
      ? 'hints_available'
      : 'no_structural_hint';

  return {
    pageUrl: snapshot.pageUrl,
    layer: 'structural_v1',
    status,
    candidates,
    requiresFurtherClassification: true,
  };
}
