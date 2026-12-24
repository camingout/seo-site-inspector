# Intelligent Express Audit — site-entity fact contract

Status: design contract; extraction implementation is not authorized by this document alone.
Related: `intelligent-express-template-classifier.md`, `intelligent-express-evidence-readiness.md`, and the fact identity/ownership policy.

## 1. Purpose and boundary

This contract defines how site-level identity facts may be extracted from structured data already present in a persisted crawl snapshot. It closes the current modeling gap between page-scoped facts and the `site_entity` scope.

The extractor remains read-only and deterministic. It may inspect only valid JSON-LD already parsed and stored for an observed page. It must not fetch URLs, expand the crawl, inspect CSS or shared navigation, infer identity from a footer, or write to persistence.

This contract does not define classifier contributions, contradiction penalties, site-type qualification, or any other scoring behavior. Organization/WebSite facts alone do not qualify a site as `corporate`.

## 2. Eligible entity types

The initial site-entity candidates are:

- `WebSite`;
- `Organization` and its general Schema.org subtypes, except `LocalBusiness` and every subtype of `LocalBusiness`.

The following are not eligible as site-level identity entities under this contract:

- `LocalBusiness` and its subtypes;
- `Person`;
- `Service`;
- `Product`;
- arbitrary nested objects that are not independently identified eligible entities.

Excluding LocalBusiness is intentional: a local business entity may describe one location or service operation and must not automatically become the domain-wide organization identity. Such entities can remain available to page-level or separately modeled entity extraction.

Entity type resolution must use the normalized Schema.org type already stored in the snapshot. Do not infer eligibility from a name, URL, page role, or property shape.

## 3. Entity identity and scope

A site-entity fact is emitted only when its subject can be identified reliably.

### 3.1 Preferred identity

1. Prefer an explicit entity `@id`.
2. Resolve relative `@id` values against the URL of the observed page containing the JSON-LD node, producing an absolute identifier.
3. Normalize the resolved identifier consistently before identity comparison. Do not discard meaningful path, query, or fragment components unless an already-approved global URI normalization rule explicitly requires it.
4. For a `WebSite` entity only, if `@id` is absent, its valid `url` property may serve as the stable identity, normalized as an absolute URL.
5. An Organization without an explicit stable `@id` has no cross-page site-entity identity under this contract.

A page URL, organization name, hostname inferred from a name, or matching property set is not a substitute for a stable entity identifier. In particular, do not merge two entities merely because their names or URLs appear similar.

### 3.2 Unresolved identity

If an eligible entity has no reliable identity:

- do not emit it as a cross-page `site_entity` fact;
- do not merge it with an entity observed on another page;
- retain page-scoped extraction only if an existing page-fact contract independently permits it;
- record the omission as an identity-resolution limitation, not as evidence that the property is absent.

### 3.3 Fact identity

For a resolved entity, use the stable entity identifier as the fact subject and `site_entity` as the fact scope. The fact key therefore identifies the same entity/property/value across different page observations.

The existing fact identity format remains authoritative: scope + subject + predicate + normalized value. The contradiction identity for single-valued properties remains scope + subject + predicate.

Repeated observations of the same entity property/value across pages merge provenance from distinct source observations; they do not create additional independent facts. Distinct values of a single-valued property retain both observations under the same contradiction identity.

## 4. Initial property allowlist

Only the following properties are in the initial contract. Unknown or unlisted properties must not be recursively extracted or treated as site identity facts.

| Entity | Property | Cardinality / treatment |
| --- | --- | --- |
| Organization | `name` | Single-valued |
| Organization | `url` | Single-valued |
| Organization | `legalName` | Single-valued |
| Organization | `description` | Single-valued |
| Organization | `logo` | Single-valued identity/reference value; do not recursively extract arbitrary ImageObject properties |
| Organization | `sameAs` | Multi-valued; each normalized identifier is a separate value, no contradiction key |
| WebSite | `name` | Single-valued |
| WebSite | `url` | Single-valued; also the identity fallback described above |
| WebSite | `inLanguage` | Multi-valued; each normalized language value is separate, no contradiction key |
| WebSite | `publisher` | Entity relationship; preserve the referenced entity identity, not just its display name |

Property values must be normalized deterministically while preserving semantic distinctions. Do not treat missing, empty, malformed, and conflicting values as equivalent.

### 4.1 Relationship handling

`WebSite.publisher` is a relationship, not a plain publisher-name string.

- When it references an eligible entity with a resolvable `@id`, emit a relationship fact whose value is that entity identifier.
- When it references an inline eligible entity, resolve it only if that entity has a stable identity under section 3.
- If the reference cannot be resolved reliably, do not replace it with a guessed name-based identity.
- Do not recursively traverse the publisher object to extract arbitrary properties.
- Do not infer or create an Organization entity solely from a publisher name.

This preserves the distinction between the website and the organization that publishes it.

## 5. Deduplication, provenance, and contradictions

- The same entity/property/value observed on multiple pages produces one logical fact with multiple provenance observations.
- Duplicate JSON-LD representations of that same fact do not increase its count or scoring contribution.
- Different values for a single-valued property share one contradiction identity; preserve both values and their provenance.
- Multi-valued properties (`sameAs`, `inLanguage`) do not produce contradictions merely because multiple values exist.
- A missing property on one page is not a contradiction to a value observed on another page.
- A malformed or unresolved property is not evidence of absence.
- Contradictions must not be silently resolved by preferring the homepage, the most frequent value, or the latest observation.

This contract defines fact identity and preservation only. Any scoring ownership or penalty remains governed by the separately approved calibration policy.

## 6. Source eligibility and extraction constraints

Eligible source nodes are valid JSON-LD root entities and explicit nodes in `@graph`, consistent with the existing structured-data extraction boundary.

Do not recursively interpret arbitrary nested JSON objects as independent entities. A nested object may be considered only when it is an explicitly allowed relationship value (currently `WebSite.publisher`) and independently satisfies the identity rules.

The extractor must preserve the source observation ID, source page URL, structured-data representation/source metadata already available, entity type, entity identifier, predicate, and normalized value.

No Microdata, RDFa, visible-text, Open Graph, footer, or navigation extraction is introduced by this contract. Those remain separate evidence-readiness gaps.

## 7. Required fixture coverage

Add source-attributed fixtures and tests for:

1. The same Organization with the same explicit `@id` repeated on multiple pages: one logical fact per property/value with merged provenance.
2. The same Organization name but different explicit `@id` values: entities remain separate.
3. An Organization with no `@id`: no cross-page merge by name.
4. Relative and absolute `@id` values resolving to the same absolute identifier under the documented normalization rule.
5. One entity with conflicting single-valued `legalName` values: both values retained under one contradiction identity.
6. Multiple `sameAs` values: separate multi-valued facts, no contradiction.
7. A WebSite without `@id` but with a valid `url`: URL supplies its stable identity.
8. A WebSite with both `@id` and `url`: `@id` remains the identity subject; `url` remains a property.
9. A WebSite publisher reference to an identified Organization: relationship points to that entity identity.
10. An unresolved publisher reference: no name-based guessed relationship.
11. LocalBusiness and its subtypes, Person, Service, and Product: excluded from site-level identity extraction.
12. Organization/WebSite facts on a site that also has ecommerce or service pages: these facts alone do not create a corporate site-type candidate.
13. Missing properties, malformed values, and incomplete structured-data extraction: no false absence or contradiction.
14. Repeated JSON-LD representations of the same property/value: provenance merges without duplicate logical facts.

Fixtures must remain descriptive and source-attributed. They must not introduce weights, candidate scores, thresholds, or new site-type rules.

## 8. Explicit non-goals

- No classifier scoring, evidence contributions, contradiction penalties, confidence changes, or site-type rule changes.
- No automatic `corporate` qualification from Organization/WebSite facts.
- No extraction from LocalBusiness or its subtypes as site-level identity.
- No arbitrary nested-object traversal.
- No visible-text, Open Graph, Microdata, RDFa, CSS, navigation, header, or footer extraction.
- No network requests, extra crawl, crawl-scope changes, database writes/migrations, UI changes, Health Score changes, or deployment.

## 9. Approval boundary

This document records the approved design contract for site-entity facts. It authorizes review and fixture design against the contract. Implementation should be proposed as a separate, narrowly scoped change and must remain limited to stored snapshot data. Classifier scoring and calibration remain blocked on their own explicit design approvals.
