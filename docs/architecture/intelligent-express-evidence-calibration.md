# IEA page-role scoring calibration — stage 2

Status: implemented as a conservative, versioned family-budget policy; empirical real-site validation remains outstanding.

## Version

- Scoring policy: `2026-12-26.family-budget.v1`.
- Eligibility and source-independence policy remains `2026-12-26.v3`.

## Evidence eligibility and independence

Only `structured_semantic_data`, `main_content_semantics`, and `role_specific_content_facts` are qualifying families. Breadcrumb hierarchy, internal links, and URL path are supporting-only. Repeated meaningful template structure remains inactive.

Independence is source-aware. JSON-LD, Microdata, RDFa, and legacy aggregate structured markup collapse into one `structured_markup` group. Visible main-content evidence is a separate group. Multiple facts, headings, or schema properties from one source do not create multiple independent groups. Duplicate representations of one normalized fact retain provenance but do not multiply evidence.

Missing facts are neutral. Incomplete or unknown extraction cannot be treated as evidence of absence. Multi-valued predicates such as `schema_type`, `organization_same_as`, `website_in_language`, and `main_content_link_target` do not become contradictions merely because multiple values exist. Different values for a single-valued predicate share one contradiction identity.

## Scoring model

The shared assessor's existing family caps are used as the maximum contribution budget for each evidence family. A family receives its budget once per candidate when at least one positive observation exists. Additional observations in that same family receive zero, so repeated headings, repeated schema properties, and multiple pattern matches cannot manufacture extra votes.

| Evidence family | One-time budget | Eligibility |
| --- | ---: | --- |
| `structured_semantic_data` | 20 | Qualifying |
| `main_content_semantics` | 25 | Qualifying |
| `role_specific_content_facts` | 20 | Qualifying |
| `breadcrumb_hierarchy_context` | 10 | Supporting only |
| `internal_link_relationships` | 10 | Supporting only |
| `url_path_structure` | 5 | Supporting only |

The maximum raw score remains 90. The three qualifying families contribute 65 raw points (72 normalized), enough to cross the existing 65-point selection threshold, but only if source independence, candidate margin, extraction completeness, and contradiction gates also pass. A single family cannot cross the threshold. Supporting-only families can help rank candidates but cannot satisfy the qualifying-family gate.

Within a family, the representative observation is selected by stable ordering of signal ID, fact key, and deduplication key. This makes scoring independent of extraction order. The budget is not multiplied by the number of observations.

## Contradictions

No numeric contradiction penalty is introduced in this version. The currently executable primary-entity conflict is already a hard abstention gate in the assessor. Applying an additional penalty would double-count the same conflict. Other contradiction classes do not yet have sufficiently complete executable snapshot fixtures to justify numeric penalties. Contradictory observations never receive positive contributions.

## Fixture coverage and boundaries

Executable policy tests cover:
- positive product, article, and service candidates grounded in the corresponding reviewed calibration scenarios, with three qualifying families and two independent source groups;
- repeated observations within one family receiving no additional budget;
- structured-only plus URL-context evidence abstaining;
- equally supported competing roles abstaining on the existing margin gate;
- contradictory observations receiving no positive contribution.

The broader classifier calibration fixtures continue to cover missing/malformed structured data, misleading slugs and global navigation, duplicate visible/structured facts, incomplete extraction, failed/redirect-only pages, and ambiguous role pairs. They remain ground-truth scenarios rather than synthetic extractor output.

This policy calibrates the aggregation boundary, not the accuracy of upstream extraction or lexical patterns. In particular, homepage and category-listing role coverage remains limited by the current evidence extractor; this policy does not infer those roles from root URLs, breadcrumbs, or URL paths alone.

## Validation still required

- Run the full repository CI suite on the policy branch.
- Validate precision/abstention on a reviewed set of real sites and representative page templates.
- Add snapshot-level fixtures for additional contradiction classes before introducing numeric penalties.
- Extend grounded visible evidence for homepage and category-listing roles before claiming complete role coverage.

Site-type qualification remains a separate rules engine and is not scored by this policy.
