# Intelligent Express Audit — design specification

Status: design baseline; implementation is intentionally not started.
Related: GitHub issue #1. This document defines the first version of the module contract and decision rules. It does not change crawler behavior, checks, scoring, persistence, or UI.

## 1. Purpose and boundaries

Intelligent Express Audit (IEA) is a bounded interpretation layer over facts already collected by the crawler and the base technical checks. It identifies the likely site type, observed languages, page roles, and a representative set of pages for role-specific analysis.

IEA is additive. It does not replace the technical audit, does not fetch pages, and does not change the technical Health Score. Its conclusions must be explainable from persisted evidence.

Hard limits and invariants:

- At most 25 distinct page URLs may enter one IEA run.
- Only the primary host and its www variant are in scope; arbitrary subdomains are excluded.
- No network access is permitted from the IEA classifier or selector.
- Reuse stored HTML-derived facts, HTTP metadata, links, breadcrumbs, structured data, and base check results. Never refetch a page to improve confidence.
- Missing, contradictory, or insufficient evidence is a valid outcome, not an automatic failure.
- Every page-role classification and recommendation must retain evidence references and the applicable page-role confidence. Site-type conclusions must retain qualifying rules and evidence; the rule-based site-type classifier has no numeric confidence score.
- A page type that is not present in the sample is reported as not checked, never as passed.

## 2. Input contract

The module receives a read-only snapshot assembled from persisted crawl observations. The snapshot contains no raw network capability.

### Run context

- audit identifier and run identifier;
- requested audit mode and reason for choosing Express (user-selected, first iteration of Full, or sitemap inventory/size constraint);
- crawl scope and the hard 25-URL budget;
- inventory completeness/truncation metadata and the number of discovered in-scope URLs, or a lower bound when the inventory is incomplete.

### Per-page facts

For each eligible URL, when available:

- normalized URL, final URL, crawl depth, discovery sources, and HTTP status;
- HTML language, title, meta description, canonical, robots directives, and hreflang alternates;
- headings, main landmarks, breadcrumbs, and in-main internal-link relationships; global navigation labels may be retained only as user-facing context and must not influence classification;
- Schema.org item types and selected properties (for example Product, Article, Organization, LocalBusiness, Service, BreadcrumbList);
- semantic/content-derived page facts and URL path structure; selector/CSS fingerprints and raw-markup similarity are not classifier evidence. Repeated meaningful template structure is reserved/inactive for page-role scoring.
- base technical check outcomes and observation completeness.

Raw HTML may be retained by the crawler for other purposes, but IEA consumes normalized extracted facts. The input must identify absent facts separately from empty values.

## 3. Output contract

The result is a separate module report, not a technical check run and not a scoring input.

It contains:

- run status: `completed`, `insufficient_data`, or `failed`;
- site-type candidates, deterministic qualifying rules, selected type (`ecommerce`, `blog_media`, `corporate`, `service`, `mixed`, or `unknown`), qualifying page/fact evidence, and abstention reason; site type has no numeric confidence score;
- observed language candidates and implementation assessment;
- sampled pages with one or more role candidates, confidence, and evidence;
- role coverage using the matrix states: `not_observed`, `not_selected_budget`, `selected_not_analyzed`, `analyzed`, and `partially_analyzed`;
- deep-check results grouped by page and check family;
- limitations, skipped checks, and evidence gaps;
- provenance: source observation identifiers, sampling policy version, and classifier version.

Each finding has one of five dispositions: `error`, `warning`, `recommendation`, `not_applicable`, or `insufficient_data`. A missing optional signal must not be silently converted into an error.

## 4. Site-type classification

Supported top-level types:

- `ecommerce` — online store;
- `blog_media` — blog, editorial, or media publication;
- `corporate` — company or organization website;
- `service` — service-led website;
- `mixed` — multiple substantial site types;
- `unknown` — evidence is weak, conflicting, or insufficient.

Classification is deterministic and multi-signal. Candidate signals include:

| Signal family | Examples | Notes |
| --- | --- | --- |
| Structured data | Product, Offer, Article, Organization, LocalBusiness, Service | Strong when consistent across pages; absence is neutral |
| In-main relationships | Observed in-main links to product, editorial, service, and contact sections | Global navigation labels are context only and are not classifier evidence |
| URL patterns | product/category/article/service path patterns | Weak alone; avoid relying on slugs |
| Main-content facts | price/availability, author/date, service descriptions, business details | Use normalized semantic facts, not raw DOM similarity or selector patterns |
| Repeated meaningful template structure | May be used as a sampling-only diversity descriptor; it is not active page-role scoring evidence | No score contribution until a separate semantic comparison contract is approved |

A single marker cannot determine the site type. Evaluate each site-type candidate against the deterministic minimum-evidence rules in the template-classifier contract. If two or more candidates independently qualify, return `mixed`; if exactly one qualifies, return that type; if none qualifies, return `unknown`. Do not apply page-role score thresholds, numeric confidence, or a candidate-margin rule to site-type classification.

## 5. Language detection and multilingual assessment

Language evidence is collected from:

1. valid `html lang` values;
2. reciprocal and non-reciprocal `hreflang` declarations;
3. consistent language URL prefixes or host/path patterns;
4. language switcher links and alternate-page relationships.

The report distinguishes:

- observed languages (what the sample demonstrates);
- multilingual site evidence (whether multiple language variants appear to exist);
- implementation quality (whether alternate declarations are coherent and reciprocal).

Text snippets containing another language are not sufficient evidence of another site language. A single page with a language switcher is a candidate signal, not proof of complete translations. Broken or missing reciprocal alternates are reported with the exact source and target URLs. No claim is made about pages outside the observed sample.

## 6. Page-role taxonomy

A page may have multiple ranked role candidates, but the report selects at most one primary role when confidence is sufficient.

Initial roles:

- `home`;
- `category_listing`;
- `product_detail`;
- `article`;
- `service_detail`;
- `contact`;
- `about_organization`;
- `other`;
- `unknown`.

Signals combine URL/path structure, breadcrumbs, relevant structured data, normalized main-content facts, and in-main link relationships. Global navigation is excluded; repeated meaningful template structure is inactive for role scoring. Examples:

- Product requires more than a product-like slug; Product/Offer data and product-specific price/availability or purchase facts in the main content should support it.
- Category/listing requires evidence of a collection or listing (for example repeated item links/cards and category breadcrumbs), not merely a category-like URL.
- Article uses Article/BlogPosting data, author/date/headline structure, and an article-like main-content outline; repeated-template similarity is not role-scoring evidence.
- Service detail uses service-specific main content and/or Service data plus relevant in-main link and breadcrumb context; global navigation labels are not evidence.
- Contact requires contact-oriented content or structured contact details, not just a footer email appearing on every page.

Conflicting signals remain visible as ranked candidates. If no candidate is sufficiently supported, assign `unknown`.

## 7. Representative page selection (maximum 25 URLs)

Selection is deterministic, bounded, and based only on the available inventory and extracted facts. The 25-URL limit is a strict ceiling, not a target to fill.

### Template-discovery signal policy

Template discovery must identify materially different page types, not cosmetic variations:

- Allowed evidence includes semantic document structure, meaningful content/heading patterns, structured data, breadcrumbs, URL/path patterns, internal-link relationships, and repeated content structures.
- CSS class names, CSS IDs, styling hooks, visual theme tokens, and framework-specific class patterns are never evidence and must not enter template fingerprints.
- Global navigation, header/footer/site chrome, and repeated shared layout are not page-template evidence. A functional filter control may contribute filter/listing evidence only when it is inside the page's `main` content.
- DOM/template fingerprints must be derived from meaningful semantic/content structure, not selector names or styling implementation.

### General policy

1. Deduplicate by normalized canonical page identity where safe; retain alternate language variants when they are materially distinct.
2. Prefer successfully fetched pages with complete observations, but do not hide failures from coverage reporting.
3. Reserve the homepage when it is in the observed inventory.
4. Select pages that add a new preliminary role hint, language, directory/path family, semantic structure family, or structured-data type. These are sampling hints, not final classifier labels or role-score contributions.
5. Avoid spending the budget on many near-identical URLs from one semantic structure family; never derive this family from CSS, IDs, styling hooks, shared chrome, raw-markup similarity, or arbitrary DOM counts.
6. Break ties with stable normalized URL ordering, never random selection or crawl completion order.
7. Persist the selected URLs and policy version so the selection is reproducible.
8. Count every distinct HTML page URL against the same 25-URL hard budget, including language counterparts. Do not treat language versions as free additions.

### Hreflang group atomicity

- Discover known language counterparts from already-observed hreflang declarations before finalizing the sample.
- A representative and its known hreflang counterparts form one atomic selection group. Select the whole group or skip the group; never select a representative while omitting a known counterpart merely to fill the budget.
- If the complete group does not fit in the remaining budget, skip it and continue to the next eligible group. The final sample may contain fewer than 25 URLs.
- Unknown or unavailable counterparts remain explicit coverage gaps; do not fetch extra pages solely to discover them.
- For multilingual sites, prioritize a balanced set of representative primary-language templates and their known counterparts. The initial target may be around ten primary-language representatives plus their counterparts, but the hard ceiling and group atomicity always win.


### Role-aware priorities

- Ecommerce: homepage, category/listing, product detail, then supporting contact/about pages.
- Blog/media: homepage, editorial/category listing, article, then author/about pages.
- Corporate/service: homepage, service detail, contact, about/organization, then supporting pages.
- Mixed/unknown: maximize distinct semantic structure families, preliminary role hints, and language variants without assuming a site type; these are sampling-only signals, not final classifier labels.

A role not found in the candidate inventory is marked `not_observed`. A role observed but not selected due to the 25-URL budget is marked `not_selected_budget`. A selected page that cannot be fetched or lacks required facts is `insufficient_data`, not passed.

For sitemap inventories above the Full Audit limit, the sampler may use only sitemap documents and page facts already read within the sitemap inventory budget. It must not fetch additional sitemap documents solely to improve sample diversity. If evidence is insufficient to select a representative sample, say so and preserve the known lower bound rather than inventing total site size.

## 8. Deep-check families

The first version should reuse existing deterministic checks wherever their inputs already exist. IEA-specific checks are role-aware and must not duplicate network fetching.

### Shared checks

- title and meta description presence/quality in page context;
- canonical and indexability consistency;
- heading outline and main-content landmarks;
- structured-data validity/presence where applicable;
- breadcrumbs and internal navigation consistency;
- language and hreflang consistency for observed variants.

### Role-specific checks

| Role | Initial focus |
| --- | --- |
| Homepage | clear site purpose, organization/site identity, primary navigation, prominent next steps, coherent site-level structured data |
| Category/listing | descriptive category context, crawlable item links, pagination signals when present, coherent breadcrumbs |
| Product detail | product identity, price/availability signals, Product/Offer structured data consistency, canonical/indexability |
| Article | headline, author/date signals, Article structured data consistency, content outline |
| Service detail | distinct service proposition, service/organization context, contact or conversion path, breadcrumbs |
| Contact | usable contact information, organization consistency, contact/location structured data when applicable |

A check is `not_applicable` when its role-specific preconditions do not apply. It is `insufficient_data` when the role is plausible but the required facts are unavailable. The module does not penalize a site for a role that does not exist.

## 9. Reporting and score separation

The IEA report is displayed as a distinct section beside the technical audit. It may provide a qualitative module summary, but no IEA score is added to, subtracted from, or blended into the technical Health Score.

The report must disclose:

- why Express was selected;
- how many URLs were available, selected, and actually analyzed;
- whether the inventory is complete or only a lower bound;
- which site types, languages, and roles were observed;
- which expected roles were absent, not selected, or not checked;
- page-role confidence and evidence behind material conclusions; for site type, show qualifying rules and supporting evidence without a numeric confidence label.

When Express is the first iteration of Full Audit, the provisional technical report and IEA report remain clearly provisional. The final Full Audit remains authoritative for the technical Health Score. The IEA report must not make the provisional score appear final.

## 10. Failure and uncertainty behavior

- No usable page observations: `insufficient_data`, with a reason.
- Partial observations: analyze only supported facts and list missing evidence.
- Contradictory page-role signals: retain candidates and lower page-role confidence; do not force a single answer. Site type follows its deterministic qualification rules and returns `mixed` or `unknown` as specified.
- Truncated sitemap or incomplete crawl inventory: state that the sample is bounded and the total may be unknown.
- A failed page does not invalidate other selected pages.
- A classifier exception is isolated to the IEA report and must not fail or downgrade the base technical audit.

## 11. Validation plan before implementation

Create deterministic fixtures for:

- ecommerce with homepage, category, and product templates;
- blog/media with listing and article templates;
- corporate/service site with service, about, and contact pages;
- multilingual site with valid reciprocal hreflang;
- multilingual site with missing or non-reciprocal alternates;
- mixed site with contradictory signals;
- missing Schema.org with otherwise strong page evidence;
- false-positive slugs and isolated markers;
- incomplete observations and failed pages;
- more than 25 candidates with repeated templates and multiple languages;
- sitemap inventory that is truncated or exceeds the Full Audit URL limit.

Acceptance criteria:

- identical input snapshots produce byte-for-byte equivalent classifications and selections;
- evidence explains every non-unknown classification and material finding;
- no more than 25 unique URLs are selected;
- no network calls are possible from the module;
- absent roles and missing facts never become implicit passes;
- IEA results never alter the technical Health Score;
- tests verify selection stability, role coverage, uncertainty, and per-role applicability.

## 12. Explicitly out of scope for this design baseline

- implementing classifiers, selectors, or new check code;
- changing crawl policies or sitemap inventory behavior;
- changing the existing Express/Full lifecycle or provisional report persistence;
- UI implementation and email notifications;
- machine-learning or LLM-based classification;
- expanding crawl scope to arbitrary subdomains.

Implementation should begin only after the input/output contracts, confidence policy, and check matrix have been reviewed and accepted as a separate implementation plan.
