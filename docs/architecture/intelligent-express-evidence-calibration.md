# IEA page-role scoring calibration — stage 2

Status: implemented as a conservative, versioned family-budget policy; empirical real-site validation remains outstanding.

## Version

- Scoring policy: `2026-12-26.family-budget.v3`.
- Eligibility and source-independence policy remains `2026-12-26.v5`.

## Evidence eligibility and independence

Only `structured_semantic_data`, `main_content_semantics`, and `role_specific_content_facts` are qualifying families. Breadcrumb hierarchy, internal links, and URL path are supporting-only. Repeated meaningful template structure remains inactive.

Independence is source-aware. JSON-LD, Microdata, RDFa, and legacy aggregate structured markup collapse into one `structured_markup` group. Visible main-content evidence is a separate group. Multiple facts, headings, or schema properties from one source do not create multiple independent groups. Duplicate representations of one normalized fact retain provenance but do not multiply evidence.

Missing facts are neutral. Incomplete or unknown extraction cannot be treated as evidence of absence. A bounded repeated-card DOM inventory is tracked separately from visible prose: `dom_structure` provenance forms the `visible_dom_structure` group, while headings and links remain in `visible_main_content`. A DOM-derived category candidate requires at least three unique same-site product URLs, non-empty names and prices, visible listing controls or pagination, and complete extraction. Multi-valued predicates such as `schema_type`, `organization_same_as`, `website_in_language`, and `main_content_link_target` do not become contradictions merely because multiple values exist. Different values for a single-valued predicate share one contradiction identity.

## Scoring model

The shared assessor's existing family caps are used as the maximum contribution budget for each evidence family. A family receives its budget once per candidate when at least one positive observation exists. Additional observations in that same family receive zero, so repeated headings, repeated schema properties, and multiple pattern matches cannot manufacture extra votes.

| Evidence family | One-time budget | Eligibility |
| --- | ---: | --- |
| `structured_semantic_data` | 20 | Qualifying |
| `main_content_semantics` | 25 | Qualifying |
| `role_specific_content_facts` | 20 normally; 25 for a complete DOM-derived category inventory | Qualifying |
| `breadcrumb_hierarchy_context` | 5 | Supporting only |
| `internal_link_relationships` | 10 | Supporting only |
| `url_path_structure` | 5 | Supporting only |

The maximum raw score remains 90. The ordinary three-family path contributes 65 raw points (72 normalized). A DOM-derived category listing uses 25 points for the repeated-card inventory, 25 for main-content semantics, and 10 for corroborating internal links (60 raw; 67 normalized). It must still pass independent-representation, candidate-margin, extraction-completeness, and contradiction gates. A single family cannot cross the threshold. Supporting-only families can help rank candidates but cannot satisfy the qualifying-family gate.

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

## Real-page snapshot coverage

Three exact IEA-relevant projections of stored `ParsedPage` objects were added from completed audits already present in the user's Neon database. The projections retain the fields consumed by the IEA extractor (source URL, language, JSON-LD, structured data and relationships, main-content text/headings/links, semantic structure, and extraction diagnostics). The original raw HTML was not retained in `page_observations`; these are exact stored parser outputs, not byte-for-byte HTML archives. No new audit, crawl, database write, or migration was performed.

- `https://www.uberem.com.ua/b2b/artmall/`: complete main-content extraction and explicit Service JSON-LD. This is the positive real `service_detail` snapshot.
- `https://www.uberem.com.ua/`: the stored homepage has a WebSite/WebPage/LocalBusiness/BreadcrumbList graph and a truncated main-content text snapshot. It must abstain because the main-content evidence is partial.
- `https://shchilno.pp.ua/product/ud-001`: the stored product page has Product and BreadcrumbList JSON-LD, but no stored `mainContent` projection. It must abstain because main-content completeness is unknown.

The controlled Uberem schema-variant test removes the Service entity and leaves generic WebPage markup while retaining the observed service-page text. It verifies the no-`Service`-schema path, but it is a controlled replay rather than another stored real snapshot.

The stored-audit records still do not contain complete positive product/article snapshots. To fill that gap without Production DB writes, three pages were captured locally with the same crawler/parser and added as exact IEA-consumed projections in `captured-real-page-snapshots.ts`:

- `https://shchilno.pp.ua/product/ud-001`: positive real `product_detail`, score 72 (medium), all completeness gates passed.
- `https://www.uberem.com.ua/blog/yak-pozbutysya-plisnyavy/`: positive real `article` without an Article/BlogPosting schema type, after correcting graph-conflict handling and Ukrainian editorial text evidence.
- `https://poplava.pp.ua/gun-cases/`: abstains with `no_supported_candidate`. The ParsedPage has no main landmark and its main-content extraction is empty despite document-level heading/link/image counts. This is an upstream content-extraction limitation, not evidence that the category classifier rejected usable content.

The capture fixtures retain the parsed JSON-LD nodes and fields consumed by IEA; raw JSON-LD strings and unrelated diagnostics are omitted. They are local network captures, not stored Production audit observations or raw HTML archives. The older stored Poplava product observations still lack `mainContent` and remain legacy abstention cases.

### Local capture calibration findings

The blog snapshot exposed a false contradiction: supporting graph nodes (`WebPage`, `WebSite`, `BreadcrumbList`, `ImageObject`, `Person`) were being treated as mutually exclusive primary page roles. Conflict detection now considers only schema types mapped to distinct supported page roles. Equivalent schema types that map to the same role do not conflict; genuinely incompatible role-bearing types still do.

The article text layer now recognizes explanatory headings such as `як позбутися`, and editorial section headings such as `звідки береться` and `покроково`. The article signal belongs to `role_specific_content_facts`, distinct from the general main-content heading/landmark family. The real captured article now passes the shared family-budget score and hard gates without requiring an Article schema type.

Category-listing activation remains blocked: the P-LAVA capture contains no usable main-content projection, and there is not yet a positive real category-listing snapshot with complete evidence. A parser fallback for pages without a semantic `<main>` landmark, followed by another real capture and a broader precision/abstention review, is still required.

### Generic WebPage markup and role-specific text

A generic `schema_type=webpage` fact may be attached as structured-source context only after visible main-content signals have already produced a role candidate. It does not create a candidate or identify the role by itself. This gives a service page a path to classification without requiring a Schema.org `Service` entity: generic WebPage markup can provide the independent structured source, while main-content semantics and role-specific text establish the actual service proposition. The shared assessor still enforces the existing score, margin, completeness, and source-independence gates.

The runtime test replaces the Service entity in the Uberem source-backed replay with a generic WebPage node and verifies that the same visible service content can still qualify as `service_detail`. This is a controlled schema-variant test, not a claim that the live Uberem page was captured with only WebPage markup.


### Service-detail versus homepage disambiguation

The stored Uberem homepage snapshot contains substantial shared service copy and a broad homepage H1, but its main-content text is truncated. The process/outcome text rule therefore now requires a service-specific H1 as well as multiple process/delivery signals. Body copy, FAQs, or shared service sections alone cannot promote the homepage to `service_detail`.

The stored homepage snapshot is expected to abstain due incomplete main-content evidence. The service detail replay remains positive, including its generic-WebPage-only schema variant. This protects the no-`Service`-schema path without treating generic sitewide service copy as a detail-page signal.


### Capturing missing real product/article snapshots locally

An opt-in Vitest harness, `capture-real-page-snapshots.test.ts`, uses the existing crawler and parser to fetch explicitly supplied public URLs and writes the IEA-relevant `ParsedPage` projection plus shadow assessment to a local JSON file. It does not create an application audit, call the web app, connect to Neon, or deploy. It is skipped in normal CI unless `IEA_SNAPSHOT_URLS` is supplied.

Example from the repository root:

```bash
IEA_SNAPSHOT_URLS='https://shchilno.pp.ua/product/ud-001,https://www.uberem.com.ua/blog/yak-pozbutysya-plisnyavy/' \
IEA_SNAPSHOT_OUTPUT='/tmp/iea-real-page-snapshots.json' \
corepack pnpm --filter @seo-inspector/analysis-engine exec vitest run src/intelligent-express/capture-real-page-snapshots.test.ts --testTimeout=60000
```

This provides a no-database-write path to capture current product and article pages with the same parser used by the audit. The resulting JSON can be reviewed and then promoted into deterministic fixtures. Do not add volatile page content to fixtures without reviewing the evidence and removing unnecessary personal/contact data.
## Listing-specific completeness and evidence (2026-12-26)

Category-listing prose completeness is not interchangeable with listing-inventory completeness.
A bounded category description may be truncated while a structured ItemList inventory is
complete and corroborated by visible main-content links. The IEA snapshot therefore carries
a separate listingEvidenceCompleteness dimension; the ordinary document and structured-data
completeness gates remain mandatory.

A structured listing inventory is complete only when:
- an explicit ItemList is present (including a typed mainEntity nested under CollectionPage);
- at least two entries have both a name and an absolute HTTP(S) target URL;
- numberOfItems, when declared, matches the parsed entry count;
- extraction is complete and at least two inventory URLs are also present among internal links
  extracted from visible main content.

The same listing_item_url fact identity is used for JSON-LD and visible-link observations.
This allows the evidence to retain both provenances without counting multiple list entries as
independent votes. JSON-LD-backed role facts remain in the structured-markup independence group;
visible-link corroboration contributes visible-main-content provenance.

For category_listing only, the shared assessor may tolerate partial category prose when
the separate listing-inventory completeness gate passes. Other page roles continue to require
all existing document, structured-data, and main-content completeness dimensions to be complete.
A mismatched declared ItemList count or insufficient visible-link corroboration preserves
abstention with incomplete_evidence.

Real fixture: https://sapfira.org.ua/uplotnitel-dlja-dverej/ has 13 named ItemList entries,
including a mixed composition, and 13 corresponding visible internal targets. Its main-content
text is truncated, but the item inventory is complete. The existing P-LAVA fixture remains an
abstention case because its captured IEA projection has no usable main-content inventory and no
structured ItemList.
