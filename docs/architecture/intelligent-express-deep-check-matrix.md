# Intelligent Express Audit — deep-check matrix

Status: design proposal; implementation is intentionally not started  
Related: GitHub issue #1 and `intelligent-express-audit.md`

This matrix turns the initial deep-check families into explicit, reviewable contracts. It defines what may be concluded from the bounded Express snapshot, what evidence is required, and when a check must abstain. It does not authorize new fetching, change technical checks, add scoring, or prescribe persistence/UI implementation.

## 1. Evaluation contract

Every check result must carry:

- stable check identifier and matrix version;
- subject page URL and the classifier's selected primary page role (or `unknown`), confidence band, and normalized score. A selected role is usable only when the classifier's hard gates pass; `Low`, `Unsupported`, and abstained/`unknown` results are not selected roles;
- disposition: `error`, `warning`, `recommendation`, `not_applicable`, or `insufficient_data`;
- concise explanation and evidence references to stored observations;
- optional affected URL(s) and relationship role;
- reason when not evaluated.

A check may emit more than one finding only when the findings describe distinct defects. Repeated evidence for the same defect on one page must be consolidated. Findings across pages may be grouped only when they share a demonstrable root cause; do not infer shared causes from matching text alone.

### Evidence rules

1. Use only facts in the IEA input snapshot and existing base-audit results.
2. Do not make network requests, infer response state from a URL, or treat absent extracted data as proof of absence unless extraction completeness is known.
3. Distinguish observed false from unknown/not observed. Missing optional structured data is not automatically an error.
4. Preserve source and target URLs for relationship findings.
5. Role-specific checks run only when the classifier has selected that exact primary role at `High` or `Medium` confidence and all classifier hard gates pass. `Medium` is eligible only when every hard gate passes; the score band alone never makes a role eligible. If another role is confidently selected, the check is `not_applicable`. If the classifier returns `unknown`, `Low`, `Unsupported`, or abstains because of a close candidate/conflict/incomplete evidence, return `insufficient_data`. Do not use site type or preliminary selector hints as a substitute for a selected page role.
6. Findings already produced by base technical checks should be referenced/reused, not duplicated under a new IEA identifier. IEA may add role context or summarize their relevance.
7. No IEA disposition changes the technical Health Score.

## 2. Shared page checks

| Check ID | Applies to | Required evidence | Error / warning condition | Abstain / not applicable |
| --- | --- | --- | --- | --- |
| `iea.page.title_context` | All selected HTML pages | Extracted title and extraction-completeness flag | Warning when title is confirmed absent or empty; recommendation for clearly generic/duplicated title only when comparison scope is known | Insufficient data if title extraction failed or observation incomplete |
| `iea.page.meta_description_context` | All selected HTML pages | Meta description and extraction-completeness flag | Warning when confirmed absent/empty; recommendation for clearly boilerplate text only with comparable pages | Insufficient data if extraction incomplete; absence is not an error by itself |
| `iea.page.heading_outline` | All selected HTML pages | Ordered heading levels/text and main-content boundary | Warning for demonstrably broken hierarchy or no meaningful main heading where page content is available; recommendations for vague/repeated headings require contextual evidence | Insufficient data if headings/main boundary were not extracted |
| `iea.page.main_landmark` | All selected HTML pages | Semantic landmark extraction with completeness | Recommendation when main content cannot be identified despite complete semantic extraction; never infer from CSS selectors | Insufficient data if landmark extraction is unavailable |
| `iea.page.canonical_indexability` | All selected HTML pages | Declared canonical, robots directives, observed target status/indexability and robots policy where available | Reuse base findings for noindex/robots conflicts and observed invalid/unavailable canonical targets; role context may explain impact | Insufficient data when target state/policy is unknown; canonical URL differing from source is not itself an error |
| `iea.page.structured_data_context` | All selected HTML pages | Parsed JSON-LD/microdata item types, parser status, page role | Warning for syntactically invalid observed markup; recommendation for relevant type absence only where the role/type is genuinely applicable and absence is known | Not applicable for role-irrelevant types; insufficient data if parsing failed |
| `iea.page.breadcrumb_context` | Pages where hierarchy is expected/observed | Breadcrumb extraction, path/context, BreadcrumbList data | Warning for contradictory visible/structured breadcrumb hierarchy when both are observed | Not applicable when no meaningful hierarchy is expected; insufficient data when extraction failed |
| `iea.page.language_context` | All selected pages; multilingual relationships | html lang, hreflang graph, language path evidence | Reuse base hreflang findings; warn on observed html-lang contradictions or broken declarations | Insufficient data for unknown targets or incomplete counterpart coverage |
| `iea.page.internal_navigation_context` | Selected pages | In-main links, link labels, observed target state | Recommendation for weak/ambiguous primary navigation only with sufficient page context; reuse base link-target findings | Insufficient data when link extraction incomplete |

Shared checks provide contextual interpretation, not a second technical audit. Existing canonical, indexability, redirect, HTTP target, sitemap, and internal-link findings remain authoritative for their technical status.

Classifier neutrality for optional structured data: absence of optional Schema.org types/properties is neutral evidence and must not lower page-role or site-type classification. A check may still emit a `recommendation` (never an automatic `error`) for relevant markup omission only after the page role is confidently selected, the markup is genuinely applicable, and extraction/parser completeness confirms the omission.

Role applicability when classification abstains: generic syntax/parse diagnostics may still run when their own evidence is complete, but role-dependent structured-data omission recommendations must return `insufficient_data` until a primary page role is selected. The `other` role receives shared checks; this matrix defines no role-specific checks for it.

## 3. Role-specific checks

### Homepage — `home`

| Check ID | Required evidence | Error / warning condition | Abstain / not applicable |
| --- | --- | --- | --- |
| `iea.home.site_identity` | Organization/WebSite data, visible site name, title, homepage content | Warning only when the homepage identity is demonstrably absent or contradictory across observed strong signals | Insufficient data if page content or structured data extraction is incomplete |
| `iea.home.purpose_clarity` | Main heading, introductory text, primary content outline | Recommendation when complete main-content evidence does not communicate a discernible site purpose | Insufficient data when main content is unavailable |
| `iea.home.primary_paths` | In-main primary links and observed destination roles | Recommendation when no useful path to observed core sections exists; do not require a particular menu design | Insufficient data if link/role extraction is incomplete |
| `iea.home.site_entity_data` | Organization/WebSite structured data and visible identity | Recommendation for coherent applicable entity markup, not an error solely for omission | Not applicable when the site has no identifiable organization/entity context; insufficient data if parser failed |

### Category/listing — `category_listing`

| Check ID | Required evidence | Error / warning condition | Abstain / not applicable |
| --- | --- | --- | --- |
| `iea.listing.category_context` | Main heading/text, breadcrumbs, listing items | Recommendation when the listing has no discernible category/topic context despite complete content extraction | Insufficient data if main content or item extraction is incomplete |
| `iea.listing.item_discoverability` | Repeated item links/cards inside main | Warning when observed items are not represented by crawlable links; do not infer JavaScript failure from missing links alone | Insufficient data if link extraction is incomplete or cards cannot be identified |
| `iea.listing.pagination` | Explicit pagination controls/links and page relationships | Warning when observed pagination points to unavailable or contradictory targets; recommendation when a clearly paginated set exposes no crawlable continuation | Not applicable when no pagination is present/needed; insufficient data if controls were not extracted |
| `iea.listing.breadcrumb_hierarchy` | Breadcrumbs, category context, parent/child paths | Warning for observed hierarchy contradictions | Not applicable if no hierarchy is represented |

### Product detail — `product_detail`

| Check ID | Required evidence | Error / warning condition | Abstain / not applicable |
| --- | --- | --- | --- |
| `iea.product.identity` | Product name from main content and/or Product data | Warning when product identity is confirmed missing or materially contradictory | Insufficient data if main content/parser incomplete |
| `iea.product.offer_consistency` | Visible price/availability and Product/Offer values when both are extracted | Warning when observed visible and structured values conflict; do not require Offer markup where unavailable | Not applicable if no offer/price is presented; insufficient data if one side cannot be extracted |
| `iea.product.structured_data` | Product and Offer parser output | Recommendation for relevant Product data omission; warning for invalid/conflicting observed properties | Not applicable for non-product role; insufficient data on parser failure |
| `iea.product.purchase_path` | In-main purchase/action links or controls and their labels | Recommendation if no discernible next step exists despite complete main-content evidence | Insufficient data if controls are not extracted; do not assume a specific checkout flow |

### Article — `article`

| Check ID | Required evidence | Error / warning condition | Abstain / not applicable |
| --- | --- | --- | --- |
| `iea.article.headline` | Main heading and Article headline when present | Warning when headline is confirmed absent or materially inconsistent | Insufficient data if content/parser incomplete |
| `iea.article.byline_date` | Visible author/date and Article author/date properties | Recommendation when editorial context suggests attribution/date but none is observed; warning for direct visible/structured contradiction | Not applicable where publication intentionally omits author/date; insufficient data if extraction incomplete |
| `iea.article.structured_data` | Article/BlogPosting parser output | Recommendation for relevant Article data omission; warning for invalid observed markup | Not applicable for non-article role; insufficient data on parser failure |
| `iea.article.content_outline` | Main-content headings and text structure | Recommendation for absent/poorly structured outline only with complete content evidence | Insufficient data if main-content extraction incomplete |

### Service detail — `service_detail`

| Check ID | Required evidence | Error / warning condition | Abstain / not applicable |
| --- | --- | --- | --- |
| `iea.service.proposition` | Main heading, service description, supporting content | Recommendation when no distinct service proposition is discernible | Insufficient data if main content extraction incomplete |
| `iea.service.entity_context` | Service/Organization/LocalBusiness data and visible provider identity | Warning for observed contradiction; recommendation for applicable markup omission | Not applicable if no identifiable provider context; insufficient data if parser failed |
| `iea.service.next_step` | In-main contact, booking, quote, or other next-step links/actions | Recommendation when no relevant next step is visible in complete main content | Insufficient data if controls/links not extracted |
| `iea.service.hierarchy` | Breadcrumbs, service parent/category links | Warning for contradictory observed hierarchy | Not applicable if service is standalone and no hierarchy is represented |

### Contact — `contact`

| Check ID | Required evidence | Error / warning condition | Abstain / not applicable |
| --- | --- | --- | --- |
| `iea.contact.contactability` | Main-content contact details or actionable contact links | Warning when a confidently classified contact page contains no usable contact path in complete extracted content | Insufficient data if content/link extraction incomplete |
| `iea.contact.entity_consistency` | Contact details on page compared with Organization/LocalBusiness data and other observed pages | Warning only for direct contradictions among observed values; do not assume every location must match | Insufficient data if comparable entity facts are unavailable |
| `iea.contact.location_context` | Address/location data and visible context | Recommendation for relevant location markup when a physical location is clearly presented; no requirement for remote-only businesses | Not applicable when no physical location is represented |

### About/organization — `about_organization`

| Check ID | Required evidence | Error / warning condition | Abstain / not applicable |
| --- | --- | --- | --- |
| `iea.about.organization_identity` | Main content, Organization data, observed site identity | Warning for direct contradiction between visible identity and structured identity | Insufficient data if extraction incomplete |
| `iea.about.organization_context` | About content and entity facts | Recommendation when an about page has no meaningful organization context despite complete content extraction | Insufficient data if main content unavailable |

## 4. Cross-page and multilingual checks

These checks operate only over selected pages and known relationships. They must not claim site-wide completeness.

| Check ID | Required evidence | Error / warning condition | Abstain / not applicable |
| --- | --- | --- | --- |
| `iea.cross.role_consistency` | At least two selected pages with the same confidently selected primary page role, comparable page purpose, and normalized role-relevant facts | Recommendation for materially inconsistent role-relevant facts only when the compared evidence is complete and genuinely comparable; do not describe the pages as the same template or infer a repeated template | Insufficient data if fewer than two comparable pages have selected roles, or if role confidence/evidence is incomplete |
| `iea.cross.language_role_coverage` | Atomic hreflang groups and confidently selected primary roles for both fetched language counterparts | Warning only when both counterparts have selected `High`/`Medium` roles and those roles materially differ; reuse base technical findings for missing, unavailable, or broken hreflang targets rather than duplicating them | Insufficient data when either counterpart is unfetched, unavailable, `unknown`, `Low`, `Unsupported`, or otherwise lacks a selected role; do not infer role mismatch from selector hints or site type |
| `iea.cross.language_content_alignment` | Extracted headings/title/main-content summaries for known language counterparts | Recommendation for obvious mismatch (e.g. counterpart has unrelated page purpose), not for ordinary translation differences | Insufficient data if either counterpart content is incomplete |
| `iea.cross.site_entity_consistency` | Organization/LocalBusiness identity facts across selected pages | Warning for direct conflicting names/identifiers/addresses where values are expected to be shared | Insufficient data if facts are missing or entity scope differs |

## 5. Role applicability and coverage states

For every concrete page role in the taxonomy (`home`, `category_listing`, `product_detail`, `article`, `service_detail`, `contact`, `about_organization`, and `other`), report exactly one coverage state. `unknown` is an abstention outcome, not a concrete page role; record it per page with its reason and ranked candidates rather than as a role-coverage bucket:

- `not_observed`: no candidate page for this role exists in the available inventory;
- `not_selected_budget`: candidates exist, but no representative was selected within the strict 25-URL budget or atomic hreflang constraints;
- `selected_not_analyzed`: selected but not analyzed because the observation failed or required facts were unavailable;
- `analyzed`: at least one representative completed applicable checks;
- `partially_analyzed`: some selected representatives were analyzed, others were unavailable.

A role-specific check result must never be interpreted as a role-level pass when the role is `not_observed`, `not_selected_budget`, or `selected_not_analyzed`.

## 6. Severity and duplicate handling

- `error` is reserved for a directly observed defect with a clear adverse outcome.
- `warning` is for a directly observed inconsistency or likely problem whose impact depends on context.
- `recommendation` is an improvement opportunity, not a defect.
- `not_applicable` means the check's preconditions do not apply.
- `insufficient_data` means the check could apply but the available evidence cannot support a conclusion.

Do not derive numeric weights or a composite IEA score in this version. Do not convert recommendations into errors to make the report appear more actionable.

## 7. Fixture and acceptance additions

Add fixtures for each role with:
- positive evidence, missing optional evidence, and contradictory evidence;
- complete versus incomplete extraction;
- one-page and multi-page same-role comparisons, without claiming template equivalence;
- known hreflang counterpart present, missing, unavailable, and role-mismatched;
- direct visible/structured-data conflict;
- role candidates below and above the classifier threshold, including Medium candidates that pass every hard gate and Medium candidates that fail one or more hard gates;
- role-specific checks skipped as `not_applicable` for a confidently selected different role versus `insufficient_data` for classifier abstention;
- same-role pages with comparable and non-comparable facts, ensuring role consistency is never mislabeled as template equivalence;
- multilingual counterparts where both roles are selected and materially different, versus one or both roles abstaining.

Acceptance criteria:

1. Every check in this matrix has at least one positive, one negative/contradictory, and one insufficient-data fixture where applicable.
2. A missing optional signal never becomes an error without a documented hard requirement.
3. Every finding cites concrete stored evidence and the source page.
4. Existing base technical findings are reused rather than duplicated.
5. Role coverage states distinguish absence from budget exclusion and unavailable observations.
6. No network request, new crawl, database write, or score mutation is part of evaluation.
7. The same snapshot and versioned policy yield deterministic results.
