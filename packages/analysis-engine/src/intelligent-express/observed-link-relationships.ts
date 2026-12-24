import { isWithinCrawlScope, normalizeUrl } from '@seo-inspector/crawler';
import type { IeaExtractedFact } from './fact-extractor.js';

export type IeaObservedLinkStatus = 'observed' | 'not_observed' | 'out_of_scope' | 'invalid_target';

export interface IeaObservedLinkRelationship {
  sourceUrl: string;
  targetUrl: string;
  status: IeaObservedLinkStatus;
  factKeys: string[];
  sourceObservations: Array<{ observationId: string; sourceUrl: string }>;
}

export interface ResolveIeaObservedLinksInput {
  facts: readonly IeaExtractedFact[];
  observedPageUrls: readonly string[];
  scopeStartUrl: string;
}

export interface IeaObservedLinkResolution {
  relationships: IeaObservedLinkRelationship[];
  ignoredOutOfScopeSourceCount: number;
}

/**
 * Joins extracted main-content link targets to the supplied observed-page inventory.
 * This is a pure snapshot operation: it never fetches, expands, or classifies targets.
 */
export function resolveIeaObservedLinks(input: ResolveIeaObservedLinksInput): IeaObservedLinkResolution {
  const normalizeInScope = (value: string): string | null => {
    try {
      const normalized = normalizeUrl(value);
      return isWithinCrawlScope(normalized, input.scopeStartUrl) ? normalized : null;
    } catch {
      return null;
    }
  };

  const observedUrls = new Set(
    input.observedPageUrls
      .map(normalizeInScope)
      .filter((url): url is string => url !== null),
  );

  const relationships = new Map<string, IeaObservedLinkRelationship>();
  const outOfScopeSources = new Set<string>();

  for (const fact of input.facts) {
    if (fact.predicate !== 'main_content_link_target' || fact.scope !== 'page') continue;

    const sourceUrl = normalizeInScope(fact.sourceUrl);
    if (!sourceUrl) {
      outOfScopeSources.add(fact.sourceUrl);
      continue;
    }

    let targetUrl: string;
    let status: IeaObservedLinkStatus;
    try {
      targetUrl = normalizeUrl(fact.value);
      status = isWithinCrawlScope(targetUrl, input.scopeStartUrl)
        ? observedUrls.has(targetUrl) ? 'observed' : 'not_observed'
        : 'out_of_scope';
    } catch {
      targetUrl = fact.value;
      status = 'invalid_target';
    }

    const key = JSON.stringify([sourceUrl, targetUrl, status]);
    const existing = relationships.get(key);
    const observations = fact.sourceObservations
      ?? [{ observationId: fact.sourceObservationId, sourceUrl: fact.sourceUrl }];

    if (existing) {
      existing.factKeys = [...new Set([...existing.factKeys, fact.factKey])].sort();
      const merged = new Map(existing.sourceObservations.map((item) => [
        `${item.observationId}\u0000${item.sourceUrl}`, item,
      ]));
      for (const item of observations) merged.set(`${item.observationId}\u0000${item.sourceUrl}`, item);
      existing.sourceObservations = [...merged.values()].sort((a, b) =>
        a.observationId.localeCompare(b.observationId) || a.sourceUrl.localeCompare(b.sourceUrl),
      );
      continue;
    }

    relationships.set(key, {
      sourceUrl,
      targetUrl,
      status,
      factKeys: [fact.factKey],
      sourceObservations: [...observations].sort((a, b) =>
        a.observationId.localeCompare(b.observationId) || a.sourceUrl.localeCompare(b.sourceUrl),
      ),
    });
  }

  return {
    relationships: [...relationships.values()].sort((a, b) =>
      a.sourceUrl.localeCompare(b.sourceUrl)
      || a.targetUrl.localeCompare(b.targetUrl)
      || a.status.localeCompare(b.status),
    ),
    ignoredOutOfScopeSourceCount: outOfScopeSources.size,
  };
}
