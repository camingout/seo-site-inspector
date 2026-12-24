# Intelligent Express evidence readiness

Status: implementation inventory only. This document does not approve scoring weights, family ownership, contradiction penalties, site-type thresholds, or changes to the classifier contract.

## Purpose

The calibration fixtures describe the scenarios the classifier must handle. Before numeric calibration, each signal must be traceable to an existing persisted crawl-snapshot field, its extraction completeness, and the code that normalizes it.

This inventory distinguishes:

- **Available in snapshot** — a field exists on `ParsedPage`.
- **Extracted for IEA** — `extractIeaFacts` currently emits a normalized fact from that field.
- **Not yet represented** — the snapshot may contain relevant information, but the current extractor does not emit the required normalized fact.
- **Must remain excluded** — the signal is explicitly disallowed by the classifier contract.

## Current snapshot and IEA extraction coverage

| Evidence / context | Snapshot source | Current IEA fact extraction | Readiness / limitation |
| --- | --- | --- | --- |
| Main landmark | `ParsedPage.mainContent.hasMainLandmark` | `main_landmark` in `main_content_semantics` | Extracted; presence only, not proof of a particular role. |
| Main-content headings | `ParsedPage.mainContent.headings` | `main_heading_h1/h2/...` in `main_content_semantics` | Extracted as text facts; no heading-purpose interpretation or general body-text extraction. |
| Main-content links | `ParsedPage.mainContent.links` | `main_content_link_target` in `internal_link_relationships` | Resolved links explicitly marked internal are extracted. External and unresolved links are ignored; global/page-wide navigation links are not substituted. |
| Structured Schema.org types | `ParsedPage.structuredData.types` and `primaryTypes` | `schema_type` in `structured_semantic_data`; conflicting primary types have a separate contradiction fact | Extracted at type level. Multiple legitimate schema types remain multi-valued; entity-property facts are separate. |
| Breadcrumb relationship | Valid stored JSON-LD `BreadcrumbList.itemListElement` and `structuredDataRelationships` | `breadcrumb_target`, `breadcrumb_item`, and `breadcrumb_position` in `breadcrumb_hierarchy_context` | Target plus explicit ordered item labels/positions are extracted. Semantic alignment with visible content and observed-page relationship joins are not yet implemented. |
| Product identity | Valid stored JSON-LD primary `Product` entity | `product_name` in `role_specific_content_facts` | Extracted only when exactly one primary structured-data type is established and a single distinct name is available. It is not yet aligned with visible main-content identity. |
| Price / availability / Offer | `offers` on the matching primary JSON-LD `Product` entity | `offer_price`, `offer_currency`, `offer_availability` in `role_specific_content_facts` | Extracted from eligible Offer/AggregateOffer records only when one distinct value is available. No visible-vs-structured contradiction comparison yet. |
| Article author / date / body | Valid stored JSON-LD primary `Article`, `NewsArticle`, or `BlogPosting` entity | `article_author`, `article_date`, `article_body_presence` in `role_specific_content_facts` | Structured facts only; no general visible-content extraction or visible-vs-structured comparison. |
| Service proposition / provider context | Valid stored JSON-LD primary `Service` entity | `service_proposition`, `service_provider` in `role_specific_content_facts` | Structured description/provider name only; no visible main-content proposition extraction or alignment. |
| Service contact methods / ContactPoint | `provider.contactPoint` on the matching primary JSON-LD `Service` entity | `contact_method`, `contact_point` in `role_specific_content_facts` | Email, telephone, and URL channels are extracted as multi-valued facts. Visible contact details and action semantics are not extracted. |
| Organization / WebSite identity | Structured data summary and parsed JSON-LD | Schema type only, if present | Organization/WebSite identity properties and site-entity scope are not normalized. |
| In-main internal relationships | `ParsedPage.mainContent.links` plus the supplied already-observed page inventory | Per-page `main_content_link_target` facts; `resolveIeaObservedLinks` joins targets to the supplied inventory | Observed, unobserved-in-sample, out-of-scope, and invalid targets remain distinct. Unobserved means only that the target is absent from this snapshot; it is not a broken-link finding. The resolver preserves source fact/observation provenance and performs no fetches or role inference. |
| URL path structure | `ParsedPage.sourceUrl` | `url_directory` in `url_path_structure` | Parent path segments only; final slug, query, and fragment are excluded. Supporting context only; never sufficient alone. |
| Language declarations | `ParsedPage.htmlLang` and `ParsedPage.hreflang` | `assessIeaLanguages` in `analysis-engine` | Extracts observed language tags and assesses only hreflang targets already in the supplied snapshot. Distinguishes confirmed vs declaration-only multilingual evidence, checks target language and reciprocity, and excludes out-of-scope targets. URL-prefix and language-switcher evidence are not yet included. |
| Extraction completeness | `mainContent.extractionComplete`, diagnostics, parser state | Returned alongside facts by `extractIeaPageSnapshot` as document / structured-data / main-content completeness | Completeness is an envelope-level result, not duplicated onto every fact. Older snapshots without metadata remain `unknown`; missing evidence must not be treated as absence when extraction is incomplete or unknown. |
| Global navigation / header / footer | `ParsedPage.links` and parsed document | Must not be emitted as classifier evidence | Explicitly excluded from page-role and site-type evidence. |
| CSS classes, IDs, styling hooks, CSS framework | Raw HTML parser inputs | Must not be emitted or used as fingerprints | Explicitly excluded, including for template classification. |
| Platform hints / legacy template signals | `pageTemplateSignal` | Not used by IEA fact extractor | Must not be silently promoted into classifier evidence; selector hints remain separate from final roles. |

## Fact identity and provenance gaps to resolve before scoring

1. **Fact key scope:** the current extractor builds a key from page subject, predicate, and normalized value. It currently emits only page-scoped facts. The architecture contract also describes page/site-entity scope; site-level identity facts need an explicit subject/scope model before they can be scored.
2. **Representation provenance:** duplicate extracted facts merge provenance for repeated structured-data representations (JSON-LD, Microdata, RDFa) when they resolve to the same normalized fact. Visible-text, Open Graph and metadata representations are not yet extracted as typed facts, so cross-representation deduplication remains unimplemented.
3. **Contradiction representation:** extracted facts carry a contradiction key for single-valued predicates; multi-valued predicates such as `schema_type`, `url_directory`, breadcrumbs, main-content links, and contact channels deliberately do not. Conflicting primary Schema.org types remain an explicit contradiction fact. General conflicting observations across visible and structured representations are not yet extracted.
4. **Structured-data granularity:** selected role-specific properties are now extracted from already-parsed, valid JSON-LD root entities and explicit `@graph` nodes. The extraction deliberately does not recursively interpret arbitrary nested objects. Microdata/RDFa equivalents for these role-specific properties and broader entity relationships are not yet normalized.
5. **Visible content granularity:** main-scoped headings and resolved internal links are extracted, but general main-body text and typed visible facts such as product identity, price, article author/date, service proposition, and contact actions are not. Any future extraction must preserve the main-content boundary and completeness state.
6. **Relationship joins:** main-content link targets can now be joined to the supplied observed-page inventory by `resolveIeaObservedLinks`. Role/site interpretation remains pending; the resolver reports inventory membership only and must not fetch counterparts or unselected URLs.
7. **Primary entity ambiguity:** role-specific JSON-LD facts are emitted only when the stored primary structured-data type resolves to exactly one distinct type. Multiple or conflicting primary types do not authorize selecting one entity family by guesswork.

## Fixture readiness assessment

| Fixture group | Current readiness | Why |
| --- | --- | --- |
| CSS / framework / slug / global-navigation invariance | Ready as exclusion assertions | These are perturbations and must remain outside evidence. Parent URL directories are supporting context only; the leaf slug remains excluded. |
| Main-content vs shared site chrome | Partially ready | Main-scoped headings and internal-link targets are extracted; general body text and relationship joins are not. |
| Duplicate visible / structured values | Not ready end-to-end | Structured representations retain provenance, but typed visible facts and cross-representation identity are not yet implemented. |
| Contradictory visible / structured values | Not ready end-to-end | General conflicting-observation representation across visible and structured sources is absent. |
| Product / article / service / contact roles | Partially ready | Selected role-specific JSON-LD facts are extracted, but visible main-content facts and structured-to-visible alignment are missing. |
| Breadcrumb context | Partially ready | Target, ordered labels, and positions are extracted; visible semantic alignment and relationship corroboration are not. |
| Site-type qualification | Not ready for behavioral calibration | Fixtures still need concrete qualifying page/fact IDs and independent corroborating facts for the site-type edge cases. |
| Incomplete / failed / redirect-only observations | Partially ready | Completeness is available in the snapshot extraction envelope; end-to-end classifier handling and concrete fixture linkage still need verification. |
| 25-URL / hreflang inventory constraints | Separate selector/coverage concern | These must be tested against the selected snapshot inventory, not simulated as page-role evidence. |

## Safe sequencing

1. Keep fixture examples descriptive and source-attributed; update them only when a concrete fact can be traced to an existing stored snapshot field and extraction behavior. Do not add weights.
2. Continue extraction only for fields already present in the stored crawl snapshot. Preserve provenance and completeness. No network access, extra crawl, persistence, or database changes.
3. Add or extend tests proving fact identity, provenance retention, contradiction grouping, main-content scoping, primary-entity ambiguity handling, and exclusion invariance.
4. Review and approve the versioned fact-key ownership map and site-type qualification edge cases.
5. Only after those decisions are approved, calibrate family contributions, contradiction penalties, and role thresholds against concrete fixtures.

## Explicit non-goals

- No numeric contributions, penalties, candidate scores, or calibration constants.
- No classifier or site-type decision implementation.
- No activation of repeated-template evidence.
- No CSS, classes, IDs, styling, raw markup similarity, global navigation, or arbitrary DOM-count signals.
- No network requests, crawl expansion, database schema/migrations/writes, UI, Health Score changes, or deployment.
