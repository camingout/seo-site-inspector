# Intelligent Express evidence readiness

Status: implementation inventory only. This document does not approve scoring weights, family ownership, contradiction penalties, site-type thresholds, or changes to the classifier contract.

## Purpose

The calibration fixtures describe the scenarios the classifier must handle, but their current `evidence` entries are scenario labels rather than concrete snapshot facts. Before numeric calibration, each signal must be traceable to an existing persisted crawl-snapshot field, its extraction completeness, and the code that normalizes it.

This inventory distinguishes:

- **Available in snapshot** — a field exists on `ParsedPage`.
- **Extracted for IEA** — `extractIeaFacts` currently emits a normalized fact from that field.
- **Not yet represented** — the fixture needs evidence that the current snapshot/extractor does not provide as an IEA fact.
- **Must remain excluded** — the signal is explicitly disallowed by the classifier contract.

## Current snapshot and IEA extraction coverage

| Evidence / context | Snapshot source | Current IEA fact extraction | Readiness / limitation |
| --- | --- | --- | --- |
| Main landmark | `ParsedPage.mainContent.hasMainLandmark` | `main_landmark` in `main_content_semantics` | Extracted; presence only, not proof of a particular role. |
| Main-content headings | `ParsedPage.mainContent.headings` | `main_heading_h1/h2/...` in `main_content_semantics` | Extracted as text facts; no heading-purpose interpretation or body text. |
| Main-content links | `ParsedPage.mainContent.links` | Not emitted | Snapshot has main-scoped links; relationship-aware processing is still needed. Do not substitute page-wide/global navigation links. |
| Structured Schema.org types | `ParsedPage.structuredData.types` and `primaryTypes` | `schema_type` in `structured_semantic_data`; multiple primary types create a contradiction fact | Extracted at type level; entity properties and relation to visible main content are not represented. |
| Breadcrumb relationship | `ParsedPage.structuredDataRelationships` where kind is `breadcrumb` | `breadcrumb_target` in `breadcrumb_hierarchy_context` | Target URL only; breadcrumb labels, ordered trail, and semantic alignment need richer normalized facts before calibration. |
| Product identity | Structured data summary / raw JSON-LD | No dedicated IEA fact | Not yet represented as a normalized product entity identity linked to main content. |
| Price / availability / Offer | Structured data summary / raw JSON-LD | No dedicated IEA fact | Not yet represented as normalized, source-attributed offer facts; visible-vs-structured contradiction cannot yet be calibrated end-to-end. |
| Article author / date / body | Structured data and main content | No dedicated IEA fact | Not yet represented; global dates and unrelated Article nodes must be excluded. |
| Service proposition / provider context | Main content and structured data | No dedicated IEA fact | Not yet represented as distinct service and provider facts. |
| Contact methods / ContactPoint | Structured data and main content | No dedicated IEA fact | Not yet represented with main-content scope and action semantics. |
| Organization / WebSite identity | Structured data and page content | Schema type only, if present | Type presence is available; identity facts and site-entity scope are not normalized. |
| In-main internal relationships | `ParsedPage.mainContent.links` plus observed page inventory | Not emitted | Requires joining only already-observed snapshot pages; no new requests or crawl expansion. |
| URL path structure | `ParsedPage.sourceUrl` | `url_directory` in `url_path_structure` | Parent path segments only; final slug, query, and fragment are excluded. Supporting context only; never sufficient alone. |
| Extraction completeness | `mainContent.extractionComplete`, diagnostics and parser state | Not included on each extracted fact | Must be carried into the classifier input so absence is not inferred from incomplete extraction. |
| Global navigation / header / footer | `ParsedPage.links` and parsed document | Must not be emitted as classifier evidence | Explicitly excluded from page-role and site-type evidence. |
| CSS classes, IDs, styling hooks, CSS framework | Raw HTML parser inputs | Must not be emitted or used as fingerprints | Explicitly excluded, including for template classification. |
| Platform hints / legacy template signals | `pageTemplateSignal` | Not used by IEA fact extractor | Must not be silently promoted into classifier evidence; selector hints remain separate from final roles. |

## Fact identity and provenance gaps to resolve before scoring

1. **Fact key scope:** the current extractor builds a key from page subject, predicate, and normalized value. It currently emits only page-scoped facts. The architecture contract also describes page/site-entity scope; site-level identity facts need an explicit subject/scope model before they can be scored.
2. **Representation provenance:** duplicate extracted facts now merge JSON-LD, Microdata and RDFa provenance under one fact key. Visible-text, Open Graph and metadata representations are not yet extracted as typed facts, so their end-to-end deduplication remains unimplemented.
3. **Contradiction representation:** extracted facts now carry a contradiction key for single-valued predicates; multi-valued `schema_type` deliberately has no contradiction key. Conflicting primary Schema.org types remain an explicit contradiction fact. General cross-representation conflicting observations are not yet extracted.
4. **Structured-data granularity:** `structuredData.types` is a summary. Role-specific properties (Product name, Offer price/availability, Article author/date, Service provider, ContactPoint) need normalized extraction from the already-parsed structured data without fetching or executing scripts.
5. **Visible content granularity:** main headings and links are available, but main body text and typed facts such as product/service/contact propositions are not currently emitted. Any new extraction must preserve the main-content boundary and completeness state.
6. **Relationship joins:** main-content links are already captured by the crawler, but resolving their role/site relationships must use only the existing observed inventory and must not fetch counterparts or unselected URLs.

## Fixture readiness assessment

| Fixture group | Current readiness | Why |
| --- | --- | --- |
| CSS / framework / slug / global-navigation invariance | Ready as exclusion assertions | These are perturbations and must remain outside evidence. |
| Main-content vs shared site chrome | Partially ready | Main-scoped headings and links exist; only headings currently become IEA facts. |
| Duplicate visible / structured values | Not ready end-to-end | The extractor lacks typed visible/structured product facts and retained provenance. |
| Contradictory visible / structured values | Not ready end-to-end | Generic conflicting-observation representation is absent. |
| Product / article / service / contact roles | Partially ready | Main headings and Schema.org type names exist, but role-specific facts and main-content alignment are missing. |
| Breadcrumb context | Partially ready | Breadcrumb target URL is extracted, but trail semantics and relationship corroboration are not. |
| Site-type qualification | Not ready for behavioral calibration | Fixtures have abstract labels, not concrete qualifying page/fact IDs and independent corroborating facts. |
| Incomplete / failed / redirect-only observations | Partially ready | Parser diagnostics and main-content completeness exist; they are not yet assembled into an IEA page-evidence envelope. |
| 25-URL / hreflang inventory constraints | Separate selector/coverage concern | These must be tested against the selected snapshot inventory, not simulated as page-role evidence. |

## Safe sequencing

1. Continue enriching fixtures with concrete, source-attributed normalized fact examples. The first examples now reference existing `ParsedPage` fields only; role-specific visible/structured facts that are not yet extracted remain scenario labels until the snapshot extraction work adds them. Parent URL directory segments are now represented as supporting context, while the final slug remains excluded. Keep fixtures descriptive; no weights.
2. Extend extraction only for fields already present in the stored crawl snapshot. Preserve source provenance and completeness. No network access, extra crawl, persistence, or database changes.
3. Add tests proving fact identity, provenance retention, contradiction grouping, main-content scoping, and exclusion invariance.
4. Review and approve the versioned fact-key ownership map and site-type qualification edge cases.
5. Only after those decisions are approved, calibrate family contributions, contradiction penalties, and role thresholds against the concrete fixtures.

## Explicit non-goals

- No numeric contributions, penalties, candidate scores, or calibration constants.
- No classifier or site-type decision implementation.
- No activation of repeated-template evidence.
- No CSS, classes, IDs, styling, raw markup similarity, global navigation, or arbitrary DOM-count signals.
- No network requests, crawl expansion, database schema/migrations/writes, UI, Health Score changes, or deployment.
