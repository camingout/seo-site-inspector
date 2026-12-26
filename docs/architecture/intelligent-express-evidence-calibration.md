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


## Shadow runtime integration

The analysis pipeline now invokes the versioned scoring policy against the already-parsed crawl snapshot and exposes an in-memory `ieaShadow` diagnostic on `AuditAnalysisResult`. The diagnostic is deliberately not copied into the SEO report, check results, persistence rows, or Health Score.

The runtime enforces the IEA 25-URL ceiling before classification:
- Template Deep Audit uses only its explicit, already-bounded representative URL plan.
- Other crawls are evaluated only when the complete distinct parsed-page inventory fits within 25 URLs.
- Larger crawls are skipped as a whole; the runtime never takes an arbitrary first-25 subset.
- No network access, extra crawl, database write, or migration is performed by this evaluation.
- Per-page evaluation errors are isolated and cannot fail the technical audit finalization.

## Real-page replay coverage

A source-backed replay fixture was added for `https://www.uberem.com.ua/prybyrannya-kvartyr/`. Its Service identity fields are grounded in the user's prior template-audit observation; visible text is transcribed from the publicly rendered page observed on 2026-12-26. The fixture is an excerpt-based replay, not a byte-for-byte archive of the full response HTML. It runs through the actual crawler HTML parser, IEA fact extractor, evidence combiner, scoring policy, and shared assessor.

This verifies that the observed service-page pattern can reach `service_detail` when the parser contributes the main-content semantic family in addition to structured markup and role-specific content. The earlier hand-built minimal snapshot intentionally remains an abstention test because it omits that third qualifying family.

This replay is useful integration evidence but is not a substitute for a preserved full `ParsedPage` artifact from the user's original crawl. Before activation, add byte-for-byte or serialized `ParsedPage` captures for additional real service, product, and article templates, and review homepage/category abstentions separately.


### Generic WebPage markup and role-specific text

A generic `schema_type=webpage` fact may be attached as structured-source context only after visible main-content signals have already produced a role candidate. It does not create a candidate or identify the role by itself. This gives a service page a path to classification without requiring a Schema.org `Service` entity: generic WebPage markup can provide the independent structured source, while main-content semantics and role-specific text establish the actual service proposition. The shared assessor still enforces the existing score, margin, completeness, and source-independence gates.

The runtime test replaces the Service entity in the Uberem source-backed replay with a generic WebPage node and verifies that the same visible service content can still qualify as `service_detail`. This is a controlled schema-variant test, not a claim that the live Uberem page was captured with only WebPage markup.


### Service-detail versus homepage disambiguation

A real Uberem homepage replay contains substantial shared service copy, service-process verbs, and generic WebPage/BreadcrumbList markup, but its H1 is a broad homepage proposition rather than one service. The process/outcome text rule therefore now requires a service-specific H1 as well as multiple process/delivery signals. Body copy, FAQs, or shared service sections alone cannot promote the homepage to `service_detail`.

The source-backed homepage replay is expected to abstain. The service detail replay remains positive, including its generic-WebPage-only schema variant. This protects the no-`Service`-schema path without treating generic sitewide service copy as a detail-page signal.
