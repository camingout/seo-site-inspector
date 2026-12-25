# Intelligent Express Audit — first practical classifier rollout

Status: proposed V1 implementation plan; supersedes the over-detailed site-type qualification and template-selection paths where they conflict with this document.

## Purpose

The classifier exists to make the Express audit useful, not to prove that a site has perfect structured data. It should:

1. understand the site's practical purpose from the pages and content already observed;
2. identify the main page roles that represent its SEO templates;
3. choose one representative page for each detected role/template in the initial version;
4. run the complete applicable SEO check set on those representatives;
5. report both SEO problems and missing/incorrect implementation signals, including structured data.

The site type describes what the site actually does. Missing Schema.org markup is an audit finding, not a reason to misclassify the site.

## V1 scope and simplification

V1 deliberately uses page roles as the first approximation of page templates. It does not attempt to discover every cosmetic or structural sub-template within one role.

- Classify observed pages using the approved page-role evidence contract.
- Aggregate site type from the observed page roles and simple corroborating relationships.
- Select one representative page for each observed primary role.
- Run the existing shared and role-specific deep-check matrix on those representatives.
- Report unknown or unsupported cases explicitly rather than forcing a type.

A later version may split one role into multiple semantic templates if live-site validation demonstrates that the distinction materially changes SEO checks.

## Inputs and invariants

The classifier and selector consume only the persisted crawl snapshot and already-extracted facts.

- No HTTP, browser, crawler, database-write, or refetch capability.
- Maximum 25 distinct HTML URLs in one IEA run.
- Only root host and `www` are in scope; arbitrary subdomains remain excluded.
- Hreflang groups remain atomic and count every URL against the same budget.
- Keep provenance, fact identity, contradiction handling, and extraction-completeness metadata.
- Keep CSS classes/IDs, styling hooks, global navigation/site chrome, raw markup similarity, arbitrary DOM counts, and leaf URL slugs out of classification and template identity.
- Preserve all existing fact extractors and fixtures. New extractors and rules extend this foundation; they do not replace it.
- Site type has no numeric score. Do not introduce new site-type weights or thresholds in V1.

## Page-role classification

The existing role taxonomy remains:

- `home`
- `category_listing`
- `product_detail`
- `article`
- `service_detail`
- `contact`
- `about_organization`
- `other`
- `unknown`

Keep the approved page-role score/confidence and hard-gate contract for V1. Do not invent new per-signal weights or penalties while implementing it.

Structured data is supporting evidence, not a prerequisite. A page can receive a role from complete, relevant main-content evidence even when Schema.org is absent. A structured entity unrelated to the page's main content is not sufficient.

Role-specific intent:

- `home`: the observed root/home page communicates the site's identity or main offering in its primary content; root URL alone is insufficient.
- `product_detail`: the primary content describes one identifiable product, supported by product-specific facts such as visible price/availability or a relevant purchase action; Product/Offer markup may corroborate.
- `article`: the primary content is an editorial piece with a meaningful headline and article body; author/date and Article markup may corroborate.
- `service_detail`: the primary content describes one concrete service offering and what is provided. Service markup may corroborate but is not required. A generic company description or a service-related navigation label is insufficient.
- `category_listing`: the primary content presents a coherent collection of distinct in-scope items. The extraction must preserve enough semantic collection and item/link association to distinguish it from a page that merely has many links.
- `contact`: the primary content is organized around contact methods or a contact form; footer details repeated across all pages are not sufficient.
- `about_organization`: the primary content explains the organization, its people, history, or mission; organization markup may corroborate but is not required.
- `other`: complete evidence establishes a real page purpose outside the supported roles.
- `unknown`: evidence is incomplete, conflicting, or insufficient.

The current main-content snapshot has headings and links but no bounded main-content text. This is a known input gap for schema-independent role recognition. Add a bounded, normalized main-content text field with explicit truncation/completeness behavior before relying on text-derived service, product, article, or organization facts. Do not persist unbounded page text.

## Site-type rules

Supported types remain `ecommerce`, `blog_media`, `service`, `corporate`, `mixed`, and `unknown`.

Evaluate specialist types from selected page roles and observed main-content relationships:

- **Ecommerce**: at least one qualifying `product_detail` page plus either a second distinct qualifying product page or a distinct observed product listing/category relationship.
- **Blog/media**: at least one qualifying `article` page plus either a second distinct qualifying article or a distinct observed editorial listing relationship.
- **Service**: at least one qualifying `service_detail` page plus either a second distinct qualifying service page or an observed main-content relationship from the home/service-section page to that service page, with the source content independently indicating a service-led offering.
- **Corporate**: a qualifying `home` page and a distinct `about_organization` or `contact` page, with organization identity/purpose supported by observed content. Use this as a fallback when no specialist type qualifies.
- **Mixed**: two or more specialist types independently meet their rules. A large section must not suppress a smaller independently supported specialist section.
- **Unknown**: no type meets its minimum evidence rule, or the observed sample is too incomplete or contradictory.

A single isolated product, article, or service page is not enough to classify the whole site. It still receives its page role and must be eligible for role-specific page analysis when its page-role hard gates pass.

Corporate identity does not by itself create a mixed site when a specialist type qualifies. Missing Organization, Product, Article, or Service markup is not a site-type disqualifier.

The V1 service rule intentionally does not require a service-listing collection extractor. A second distinct service detail page is sufficient corroboration; alternatively, a home/service-section page may link to an observed service detail page from its main content and independently describe the service-led offering. Do not infer this relationship from global navigation, link text alone, or an arbitrary main-content link.

## Representative page selection

For V1, page role is the template proxy.

1. Group eligible observed pages by their selected primary role.
2. Choose one representative URL per role.
3. Prefer a page with complete extraction and stronger role evidence; break ties by stable normalized URL ordering.
4. Preserve the reason and evidence for each representative choice.
5. Keep the homepage as a representative when it is observed.
6. Do not split pages with the same role into additional templates in V1 based only on semantic fingerprints. Revisit this only after live-site evidence shows a meaningful SEO-check difference.
7. Keep hreflang groups atomic. Select all known observed counterparts or skip the entire group.
8. Never exceed 25 distinct HTML URLs; the limit is a ceiling, not a target.

If multiple page roles are present, analyze one representative of each. If a role is not observed, report `not_observed`; if it cannot fit the budget, report `not_selected_budget`; if extraction is incomplete, report the appropriate incomplete state.

## Deep analysis and recommendations

Run the full applicable shared checks and role-specific checks from the approved deep-check matrix on each representative page.

- Shared checks apply wherever their evidence is available.
- Role-specific checks apply only when the page role is selected and its preconditions are met.
- Missing optional structured data is assessed as an SEO implementation gap/recommendation where relevant; it must not retroactively invalidate the site type or page role.
- Do not penalize a site for page roles that do not exist.
- IEA remains a separate report and does not change Technical Health Score.

## Live-site validation before release

Validate the first classifier against a deliberately varied set of real sites:

- a service-led site with no `Service` markup;
- a service-led site with structured data;
- an ecommerce site;
- an editorial/blog site;
- a small corporate brochure site;
- a mixed site.

For each run, review:
- site type and the exact evidence that caused the decision;
- page roles and abstentions;
- one selected representative per detected role;
- whether the chosen page is representative of the real template;
- whether all applicable deep checks ran and irrelevant checks stayed not-applicable;
- whether missing structured data became a recommendation rather than a classification failure;
- crawl budget, hreflang atomicity, and snapshot-only behavior.

Record false positives and false negatives as fixtures before changing rules. Do not tune rules to one live site.

## Delivery sequence

1. Add bounded main-content text extraction and tests, preserving backwards compatibility for older snapshots.
2. Implement deterministic page-role assessment using existing facts plus the new bounded content evidence.
3. Implement the simple site-type aggregation rules above.
4. Implement one-representative-per-role selection within the existing 25-URL and hreflang constraints.
5. Connect the classifier, selector, and existing deep-check matrix to the IEA report.
6. Add fixture-backed tests for all six site types, missing structured data, ambiguity, incomplete extraction, and representative selection.
7. Run CI and production build; review the code and security boundaries.
8. Deploy a Vercel preview, test the live-site matrix, fix observed defects, and repeat.
9. Promote to production only after the preview and live-site results are accepted.

No production database migration, production data write, crawl expansion, or production deployment is authorized by this plan alone.
