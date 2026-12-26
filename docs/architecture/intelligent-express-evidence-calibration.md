# IEA page-role evidence calibration — stage 1

Status: implemented calibration policy for evidence eligibility and independence. Numeric contributions and candidate scoring remain intentionally unimplemented.

## Version

- Fact ownership / eligibility policy: `2026-12-26.v3`.
- This version changes interpretation metadata only. It does not change extracted facts, persistence, or the public assessment schema.

## Family eligibility

| Evidence family | Eligibility | Rationale |
| --- | --- | --- |
| `structured_semantic_data` | Qualifying | Explicit semantic entity/type and properties; source provenance is retained. |
| `main_content_semantics` | Qualifying | Semantics observed inside the main content boundary. |
| `role_specific_content_facts` | Qualifying | Facts directly describing a product, article, service, or contact action. |
| `breadcrumb_hierarchy_context` | Supporting only | Useful hierarchy corroboration, but can describe navigation taxonomy rather than the page's primary purpose. |
| `internal_link_relationships` | Supporting only | Useful relationship context; links alone do not establish the current page's role. |
| `url_path_structure` | Supporting only | Parent path segments are weak context and must never qualify a role by themselves. |
| Repeated meaningful template structure | Inactive | Selection diversity only; never page-role evidence. |

The three qualifying families are eligibility classes, not an unconditional guarantee of source independence. Independence is source-aware: structured semantic facts and role-specific facts extracted from the same structured markup channel (`json_ld`, `microdata`, `rdfa`, or legacy aggregate) share the `structured_markup` independence group. Thus a Product type plus a Product name from the same JSON-LD source cannot count as two independent sources. If a deduplicated fact is observed in both structured markup and visible main content, its provenance maps to both groups; the helper returns the full set rather than arbitrarily discarding one source. Multiple structured formats still collapse into the single `structured_markup` group. Role-specific facts without attributable provenance are grouped together as unattributed; missing source data never creates an extra independent group. Visible main-content semantics and visible role-specific facts share `visible_main_content`; evidence from that visible source can be independent of structured markup. Multiple facts, headings, schema types, or observations inside one independence group still represent **one independent source**, not multiple votes. Duplicate representations of the same normalized fact continue to share one `factKey`; provenance is retained but does not multiply evidence.

## Contradictions and cardinality

- A different value for a single-valued predicate shares one `contradictionKey`; the conflict must be handled once for that predicate/subject, not once per representation.
- Multi-valued predicates (for example `schema_type`, `organization_same_as`, `website_in_language`, and `main_content_link_target`) intentionally have no contradiction key merely because they have several values.
- Explicit `primary_entity_type_conflict` remains a separately extracted contradiction signal.
- Missing facts are not negative evidence. Incomplete or unknown extraction cannot be used to infer absence.

## What this stage does not calibrate

No numeric contribution, family weight, contradiction penalty, score normalization, or confidence threshold is introduced here. The existing design gates remain requirements for the later shared assessor: normalized score at least 65, a lead of at least 12 over the next candidate, at least two independent families, at least one qualifying family, and no unresolved contradiction that invalidates a required precondition.

The current stored snapshot does not yet provide typed visible-content equivalents for all structured product/article/service facts, nor general visible-vs-structured contradiction extraction. Therefore assigning numeric weights now would imply calibration evidence that the extractor and fixtures do not yet contain. Those missing observations must remain explicit calibration gaps rather than being simulated.

## Validation covered by this stage

- Versioned family eligibility is executable and tested.
- Context-only families cannot satisfy the qualifying-family gate.
- Structured type and role properties from the same markup source collapse to one independence group.
- Visible main-content evidence remains independent from structured markup evidence.\n- Unattributed role-specific facts cannot manufacture independence when source provenance is missing.
- Same normalized fact identity remains source-independent.
- URL identity normalization preserves case-sensitive path, query, and fragment components while normalizing URL host syntax.
- Parent URL directory values retain case so distinct routes cannot collapse into one contextual fact.
- Single-valued conflicts share a contradiction key.
- Multi-valued facts do not become contradictions solely due to coexistence.
- Unassigned predicates remain unclassified; no implicit family fallback is allowed.

## Next calibration gate

Before numeric scoring, extend the fixture harness with executable snapshot-level positive, negative, ambiguous, contradiction, and incomplete cases for each page role. Where visible facts cannot be produced from current stored fields, keep the case marked not-yet-executable; do not invent extraction output. Then calibrate contributions against those cases and measure false-positive abstention behavior. Site-type qualification remains a separate rules engine and is outside this page-role calibration.
