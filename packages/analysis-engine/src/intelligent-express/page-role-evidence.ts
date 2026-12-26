import type { IeaEvidenceFamily, IeaFactSource, IeaExtractionCompleteness, IeaPageRole } from '@seo-inspector/shared';
import type { IeaExtractedFact } from './fact-extractor.js';
import type { IeaExtractedPageSnapshot } from './snapshot-extractor.js';
import { assessIeaStructuralPage } from './structural-classifier.js';
import { assessIeaTextContent, type IeaTextSignal } from './text-content-classifier.js';

export interface IeaPageRoleEvidenceObservation {
  id: string;
  family: IeaEvidenceFamily;
  signalId: string;
  polarity: 'supports' | 'contradicts';
  sourceObservationId: string;
  sourceUrl: string;
  sourceObservations?: Array<{ observationId: string; sourceUrl: string }>;
  explanation: string;
  factKey?: string;
  contradictionKey?: string | null;
  provenance?: IeaFactSource[];
  sourceSpanIds?: string[];
  deduplicationKey: string;
}

export interface IeaPageRoleEvidenceCandidate {
  role: Exclude<IeaPageRole, 'unknown' | 'other'>;
  structuralHint: boolean;
  evidence: IeaPageRoleEvidenceObservation[];
  evidenceFamilies: IeaEvidenceFamily[];
}

export interface IeaPageRoleEvidenceBundle {
  pageUrl: string;
  layer: 'combined_page_role_evidence_v1';
  structuralStatus: ReturnType<typeof assessIeaStructuralPage>['status'];
  textDisposition: ReturnType<typeof assessIeaTextContent>['disposition'];
  completeness: IeaExtractionCompleteness;
  listingEvidenceCompleteness?: 'complete' | 'partial' | 'unknown';
  candidates: IeaPageRoleEvidenceCandidate[];
  contextualSignals: IeaTextSignal[];
  unresolvedStructuralConflicts: Array<{
    signalId: string;
    factKey: string;
    sourceObservationId: string;
    sourceUrl: string;
    explanation: string;
  }>;
  crossLayerDisagreements: Array<{
    structuralRole: IeaPageRoleEvidenceCandidate['role'];
    textRole: IeaPageRoleEvidenceCandidate['role'];
    structuralSignalIds: string[];
    textSignalIds: string[];
    explanation: string;
  }>;
  requiresCalibratedSharedAssessment: true;
}

function factEvidence(fact: IeaExtractedFact): IeaPageRoleEvidenceObservation[] {
  const sources = fact.sourceObservations?.length
    ? [...fact.sourceObservations].sort((left, right) =>
        left.observationId.localeCompare(right.observationId) || left.sourceUrl.localeCompare(right.sourceUrl),
      )
    : [{ observationId: fact.sourceObservationId, sourceUrl: fact.sourceUrl }];
  const primarySource = sources[0]!;
  return [{
    id: `fact:${fact.factKey}`,
    family: fact.family,
    signalId: fact.signalId,
    polarity: fact.polarity,
    sourceObservationId: primarySource.observationId,
    sourceUrl: primarySource.sourceUrl,
    sourceObservations: sources,
    explanation: fact.explanation,
    factKey: fact.factKey,
    contradictionKey: fact.contradictionKey,
    provenance: [...fact.provenance],
    deduplicationKey: `fact:${fact.factKey}`,
  }];
}

const ROLE_SPECIFIC_FACT_ROLES: Readonly<Record<string, IeaPageRoleEvidenceCandidate['role']>> = {
  product_name: 'product_detail',
  listing_item_count: 'category_listing',
  listing_item_name: 'category_listing',
  listing_item_url: 'category_listing',
  offer_price: 'product_detail',
  offer_currency: 'product_detail',
  offer_availability: 'product_detail',
  article_author: 'article',
  article_date: 'article',
  article_body_presence: 'article',
  service_proposition: 'service_detail',
  service_provider: 'service_detail',
  contact_method: 'service_detail',
  contact_point: 'service_detail',
};

function roleSpecificFacts(
  facts: readonly IeaExtractedFact[],
  pageUrl: string,
  role: IeaPageRoleEvidenceCandidate['role'],
): IeaExtractedFact[] {
  return facts.filter((fact) =>
    fact.scope === 'page'
    && fact.subject === pageUrl
    && fact.family === 'role_specific_content_facts'
    && ROLE_SPECIFIC_FACT_ROLES[fact.predicate] === role,
  );
}

function mainContentSemanticsFacts(
  facts: readonly IeaExtractedFact[],
  pageUrl: string,
): IeaExtractedFact[] {
  return facts.filter((fact) =>
    fact.scope === 'page'
    && fact.subject === pageUrl
    && fact.family === 'main_content_semantics',
  );
}

function genericPageContextFacts(
  facts: readonly IeaExtractedFact[],
  pageUrl: string,
): IeaExtractedFact[] {
  // Generic WebPage markup is not a role hint and never creates a candidate.
  // Once visible main-content evidence has independently produced a role
  // candidate, it may corroborate that page snapshot as a separate structured
  // source. This allows strong service/product content to be assessed
  // without requiring a role-specific Schema.org type such as Service.
  return facts.filter((fact) =>
    fact.scope === 'page'
    && fact.subject === pageUrl
    && fact.family === 'structured_semantic_data'
    && fact.predicate === 'schema_type'
    && fact.value === 'webpage',
  );
}

function textEvidence(signal: IeaTextSignal): IeaPageRoleEvidenceObservation | null {
  if (signal.status !== 'candidate' || signal.evidenceFamily === null) return null;
  return {
    id: signal.id,
    family: signal.evidenceFamily,
    signalId: signal.signalId,
    polarity: 'supports',
    sourceObservationId: signal.sourceObservationId,
    sourceUrl: signal.sourceUrl,
    explanation: signal.explanation,
    sourceSpanIds: [...signal.sourceSpanIds],
    // Text classifier signals are extracted from the visible main-content snapshot.
    // Keep that provenance explicit so the shared assessor can distinguish it
    // from structured markup even when both describe the same page fact.
    provenance: ['main_content'],
    deduplicationKey: `text:${signal.deduplicationKey}`,
  };
}

/**
 * Combines attributable Layer 1 facts and Layer 2 content signals into one
 * evidence bundle. It deliberately does not score, rank, or select a role.
 */
export function assessIeaPageRoleEvidence(input: {
  observationId: string;
  htmlLang: string | null;
  snapshot: IeaExtractedPageSnapshot;
}): IeaPageRoleEvidenceBundle {
  const structural = assessIeaStructuralPage(input.snapshot);
  const text = assessIeaTextContent({
    pageUrl: input.snapshot.pageUrl,
    observationId: input.observationId,
    htmlLang: input.htmlLang,
    spans: input.snapshot.mainContentSpans ?? [],
    completeness: input.snapshot.completeness.mainContent,
  });

  const candidates = new Map<IeaPageRoleEvidenceCandidate['role'], IeaPageRoleEvidenceCandidate>();
  for (const hint of structural.candidates) {
    // Attach independently extracted role-specific facts to the matching
    // structural hint. The primary type establishes only a hint; these facts
    // remain separately attributable evidence and are never promoted to a score.
    const matchedFacts = [
      ...input.snapshot.facts.filter((fact) => hint.factKeys.includes(fact.factKey)),
      ...roleSpecificFacts(input.snapshot.facts, input.snapshot.pageUrl, hint.role),
      ...mainContentSemanticsFacts(input.snapshot.facts, input.snapshot.pageUrl),
    ];
    const evidence = [...new Map(matchedFacts.map((fact) => [fact.factKey, fact])).values()]
      .flatMap(factEvidence);
    candidates.set(hint.role, {
      role: hint.role,
      structuralHint: true,
      evidence,
      evidenceFamilies: [...new Set(evidence.map((item) => item.family))].sort(),
    });
  }


  const domListingFacts = roleSpecificFacts(input.snapshot.facts, input.snapshot.pageUrl, 'category_listing')
    .filter((fact) => fact.provenance.includes('dom_structure'));
  const domListingUrls = new Set(domListingFacts
    .filter((fact) => fact.predicate === 'listing_item_url')
    .map((fact) => fact.value));
  if (input.snapshot.listingEvidenceCompleteness === 'complete' && domListingUrls.size >= 3) {
    const supportingContextFacts = input.snapshot.facts.filter((fact) =>
      fact.scope === 'page'
      && fact.subject === input.snapshot.pageUrl
      && ['internal_link_relationships', 'url_path_structure'].includes(fact.family),
    );
    const matchedFacts = [
      ...domListingFacts,
      ...mainContentSemanticsFacts(input.snapshot.facts, input.snapshot.pageUrl),
      ...supportingContextFacts,
    ];
    const evidence = [...new Map(matchedFacts.map((fact) => [fact.factKey, fact])).values()]
      .flatMap(factEvidence);
    const existing = candidates.get('category_listing');
    const merged = [...(existing?.evidence ?? []), ...evidence];
    const unique = [...new Map(merged.map((item) => [item.deduplicationKey, item])).values()]
      .sort((left, right) => left.family.localeCompare(right.family)
        || left.signalId.localeCompare(right.signalId)
        || left.deduplicationKey.localeCompare(right.deduplicationKey));
    candidates.set('category_listing', {
      role: 'category_listing',
      structuralHint: true,
      evidence: unique,
      evidenceFamilies: [...new Set(unique.map((item) => item.family))].sort(),
    });
  }

  const contextualSignals: IeaTextSignal[] = [];
  for (const signal of text.signals) {
    if (signal.status !== 'candidate' || signal.evidenceFamily === null) {
      contextualSignals.push(signal);
      continue;
    }
    const evidence = textEvidence(signal);
    if (!evidence) continue;
    const existing = candidates.get(signal.role);
    // Text can establish a candidate even when structured data is absent.
    // In that case, retain matching same-page role facts in the same bundle;
    // they corroborate the text candidate but cannot create one on their own.
    const roleFacts = roleSpecificFacts(input.snapshot.facts, input.snapshot.pageUrl, signal.role)
      .flatMap(factEvidence);
    const mainContentFacts = mainContentSemanticsFacts(input.snapshot.facts, input.snapshot.pageUrl)
      .flatMap(factEvidence);
    const pageContextFacts = genericPageContextFacts(input.snapshot.facts, input.snapshot.pageUrl)
      .flatMap(factEvidence);
    const merged = [...(existing?.evidence ?? []), ...roleFacts, ...mainContentFacts, ...pageContextFacts, evidence];
    const unique = new Map(merged.map((item) => [item.deduplicationKey, item]));
    const orderedEvidence = [...unique.values()].sort((left, right) =>
      left.family.localeCompare(right.family)
      || left.signalId.localeCompare(right.signalId)
      || left.deduplicationKey.localeCompare(right.deduplicationKey),
    );
    candidates.set(signal.role, {
      role: signal.role,
      structuralHint: existing?.structuralHint ?? false,
      evidence: orderedEvidence,
      evidenceFamilies: [...new Set(orderedEvidence.map((item) => item.family))].sort(),
    });
  }

  const crossLayerDisagreements = structural.candidates.flatMap((structuralHint) => {
    const textSignals = text.signals.filter((signal) =>
      signal.status === 'candidate' && signal.role !== structuralHint.role,
    );
    const byRole = new Map<IeaPageRoleEvidenceCandidate['role'], IeaTextSignal[]>();
    for (const signal of textSignals) {
      const existing = byRole.get(signal.role) ?? [];
      existing.push(signal);
      byRole.set(signal.role, existing);
    }
    return [...byRole.entries()].map(([textRole, signals]) => ({
      structuralRole: structuralHint.role,
      textRole,
      structuralSignalIds: [...structuralHint.signalIds].sort(),
      textSignalIds: [...new Set(signals.map((signal) => signal.signalId))].sort(),
      explanation: 'Структурна підказка та текстові сигнали вказують на різні ролі; обидва шари збережено без автоматичного пріоритету або взаємного скасування.',
    }));
  }).sort((left, right) =>
    left.structuralRole.localeCompare(right.structuralRole) || left.textRole.localeCompare(right.textRole),
  );

  const unresolvedStructuralConflicts = input.snapshot.facts
    .filter((fact) => fact.predicate === 'primary_entity_type_conflict' && fact.polarity === 'contradicts')
    .map((fact) => ({
      signalId: fact.signalId,
      factKey: fact.factKey,
      sourceObservationId: fact.sourceObservationId,
      sourceUrl: fact.sourceUrl,
      explanation: fact.explanation,
    }))
    .sort((left, right) => left.factKey.localeCompare(right.factKey));

  return {
    pageUrl: input.snapshot.pageUrl,
    layer: 'combined_page_role_evidence_v1',
    structuralStatus: structural.status,
    textDisposition: text.disposition,
    completeness: { ...input.snapshot.completeness },
    listingEvidenceCompleteness: input.snapshot.listingEvidenceCompleteness ?? 'unknown',
    candidates: [...candidates.values()].sort((left, right) => left.role.localeCompare(right.role)),
    contextualSignals: contextualSignals.sort((left, right) =>
      left.role.localeCompare(right.role) || left.patternId.localeCompare(right.patternId),
    ),
    unresolvedStructuralConflicts,
    crossLayerDisagreements,
    requiresCalibratedSharedAssessment: true,
  };
}
