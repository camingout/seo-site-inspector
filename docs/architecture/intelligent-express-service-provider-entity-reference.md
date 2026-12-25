# Intelligent Express Audit — Service provider entity-reference facts

Status: extraction contract and implementation; this document does not define classifier qualification or scoring.

## Purpose

Preserve an explicit Schema.org `Service.provider` relationship to an independently declared, site-eligible `Organization` entity in the already stored JSON-LD snapshot. This closes an identity-provenance gap: a provider display name is not a stable entity relationship.

## Extraction contract

- Read only valid JSON-LD already parsed in the observed page snapshot. Do not fetch, retry, expand crawl scope, or inspect other page content.
- Consider only independently declared JSON-LD root entities and explicit `@graph` nodes when resolving provider identity.
- A target entity must satisfy the existing site-entity Organization eligibility contract: an explicit, resolvable `@id` and an eligible Organization type. `LocalBusiness` and its descendants are excluded.
- Resolve relative identifiers against the observed page URL using the existing identifier resolver.
- A `Service.provider` reference is emitted only when its explicit `@id` resolves to one of those eligible Organization nodes in the same stored JSON-LD graph.
- If the provider object explicitly declares a type that is not eligible, reject it even if an identifier happens to match an eligible Organization node.
- Name-only provider objects, name matches, unresolved identifiers, and inferred identities never produce this relationship fact.
- Preserve the existing page-scoped `service_provider` display-name fact independently; it is not interchangeable with the identity relationship.
- The new `service_provider_entity` fact is page-scoped, has the page URL as subject and the stable Organization identifier as value, and retains JSON-LD provenance and the source observation.
- Multiple explicit providers remain multiple facts. No name-based merging is performed.

## Boundaries

This fact records only the explicit structured-data relationship. It does not establish that the Organization is a domain-wide service provider, does not equate `WebSite.publisher` with `Service.provider`, and does not satisfy the service site-type rule by itself.

This change assigns predicate ownership to the structured semantic data family but introduces no score, contribution, penalty, role decision, or site-type qualification behavior. Any use in the service candidate rule requires the separately approved classifier contract and fixture review.

No crawler, network, persistence, database, UI, or Technical Health Score behavior changes.
