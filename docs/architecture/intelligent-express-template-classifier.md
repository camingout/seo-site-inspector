# Intelligent Express Audit — template classifier contract

Status: design proposal; implementation is intentionally not started  
Related: GitHub issue #1, `intelligent-express-audit.md`, and the proposed deep-check matrix.

This document defines the deterministic evidence and decision contract for site-type and page-role classification. It is a design artifact only: it does not implement a classifier, change crawling, add persistence, or authorize UI work.

## 1. Classification outputs are separate

The classifier produces two related but distinct assessments:

1. **Page-role classification** for each eligible page: ranked role candidates, evidence, score, confidence, and either one selected primary role or an explicit abstention.
2. **Site-type classification** for the sampled site: candidate types, qualifying page/fact evidence, rules satisfied or not met, sample coverage, and either one selected type, `mixed`, or `unknown`. Site type is rule-based in this version and has no numeric confidence score.

Do not infer a page role solely from the site type, or a site type solely from one page. A store may contain editorial and service pages; an article can exist on a corporate site. Preserve those distinctions.

Initial page roles remain: `home`, `category_listing`, `product_detail`, `article`, `service_detail`, `contact`, `about_organization`, `other`, and `unknown`.

Initial site types remain: `ecommerce`, `blog_media`, `corporate`, `service`, `mixed`, and `unknown`.

## 2. Input and evidence invariants

The classifier consumes only the read-only IEA snapshot defined in `intelligent-express-audit.md`. It has no HTTP, browser, database-write, or crawler capability.

- Use only normalized facts already persisted by the crawl and base checks.
- Preserve the distinction between absent, explicitly empty, false, and not extracted.
- Every signal must point to one or more source observation IDs and, where relevant, exact source/target URLs.
- A signal is eligible only when its extraction is complete enough to support that signal.
- Repeated instances of the same underlying fact do not create extra independent evidence.
- Failed pages may contribute known HTTP/URL facts, but cannot contribute missing-content conclusions.
- Classifier output must be deterministic for the same snapshot and policy version.

### Explicitly forbidden signals

The following must never influence page-role or template classification, including indirectly through fingerprints:

- CSS class names, CSS IDs, styling hooks, visual theme tokens, or framework-specific selector patterns;
- global header, footer, navigation, cookie banner, or other shared site chrome;
- arbitrary DOM element counts or raw markup similarity without semantic/content meaning;
- crawl completion order, response timing, or unstable identifiers;
- URL slug text by itself as proof of a role.

Functional filter controls may be used only when they are extracted as controls inside the page's `main` content and corroborate listing evidence. Global navigation labels may be retained for user-facing context but are not classifier evidence.

## 3. Evidence families and scoring

Each page-role candidate receives a deterministic evidence score from 0 to 100. Scores are ranking aids, not statistical probabilities and must not be described as percentages of correctness.

| Evidence family | Maximum contribution | Examples |
| --- | ---: | --- |
| Structured semantic data | 20 | Valid, relevant Schema.org types and properties such as Product/Offer, Article/BlogPosting, Service, BreadcrumbList |
| Main-content semantics | 25 | Main heading, meaningful content outline, page purpose, semantic landmarks within main |
| Role-specific content facts | 20 | Product price/availability; article author/date; service proposition; contact details; repeated listing items |
| Breadcrumb and hierarchy context | 10 | Extracted breadcrumb trail and parent/child relationships |
| Internal-link relationships | 10 | In-main links to/from observed pages, repeated item links, known role relationships |
| URL/path structure | 5 | Root path, stable directory/pattern family, language prefix; never slug text alone |
| Repeated meaningful template structure | 0 (reserved; inactive) | Not scored in this version; requires a separately approved semantic comparison contract |
| **Active family maximum** | **90** | Scores are normalized to a 0–100 scale after summing active families; the reserved template family contributes nothing |

### Scoring rules

1. Each family is capped at its maximum. Many instances of one fact cannot exceed the family cap.
2. Within a family, use the strongest supported observation plus limited corroboration; do not add points for duplicate representations of the same fact.
3. A positive contribution requires an explicit evidence rule for that candidate role. Mere absence of another role's evidence is neutral.
4. Contradictory evidence applies a documented penalty within the relevant family, up to that family's contribution. It must not silently erase unrelated evidence.
5. A fact that is only weakly suggestive receives a small contribution; it cannot independently satisfy the selection threshold.
6. URL/path evidence is deliberately weak. A product-like slug, for example, cannot classify a product page without content, relationship, or structured evidence.
7. Structured data absence is neutral. Valid structured data is supportive, not mandatory; malformed or contradictory observed data may lower confidence.
8. Global navigation, CSS, IDs, classes, and styling never contribute points.
9. The policy version, family caps, individual signal rules, and penalties must be stored with the result and covered by fixtures.
10. The active raw score is the sum of the six active families (maximum 90), normalized as round(raw_score / 90 * 100). The reserved repeated-template family is excluded from both numerator and denominator; it cannot silently contribute evidence or affect confidence.
11. A fact may contribute points to at most one evidence family. Other observations of that same fact may be recorded as corroboration or contradiction, but add no second positive contribution.

The first implementation must use a checked-in, versioned ruleset. Do not introduce LLM inference, embeddings, learned weights, external services, or user-tunable weights in this version.

## 4. Independence and correlated evidence

Confidence must reflect independent evidence, not the number of extracted fields.

- Evidence from the same underlying source is one evidence unit. For example, a Product JSON-LD node and its Product type/property fields are one structured-data family, not several independent votes.
- A breadcrumb and a URL path that merely repeat the same hierarchy are partially correlated; cap their combined corroboration so they cannot simulate independent content evidence.
- Repeated cards and links to those same cards are related listing evidence; do not count both at full strength.
- A title, H1, and slug repeating the same keyword are not three independent confirmations.
- Repetition across distinct pages is not scored as a template signal in this version. It may be retained as descriptive context only.
- Shared layout across all pages is not a template signal.

### Cross-family fact identity and deduplication

Every normalized factual claim must carry a stable fact_key based on the subject, predicate, normalized value, and scope (page or site entity), independent of the extraction source. The same fact_key observed in multiple representations is one scoring fact:

- Assign each fact key one primary scoring family using a versioned ownership map. A fact key can contribute points only through that family.
- Equivalent visible text, JSON-LD, microdata, Open Graph, and extracted metadata are duplicate representations when they assert the same normalized fact. Record their provenance, but do not add their contributions across families.
- Independent representations may raise an evidence-quality/provenance flag, but must not increase the numeric score unless a separately documented fixture-backed rule explicitly permits it.
- If representations disagree (for example, visible price differs from Product/Offer price), retain both observations under the same fact key as a contradiction. Apply the documented penalty only once to the owning family; do not count the disagreement as extra positive evidence elsewhere.
- Similar wording is not automatically the same fact: title and H1 are duplicates only when normalized subject, purpose, and value match. A distinct editorial heading or a separate product attribute remains a separate fact.

The ownership map must be explicit in the versioned ruleset. Where ownership is ambiguous, the fact is non-scoring until assigned; the classifier must not choose whichever family gives the highest score.

For each candidate, record the evidence family, signal identifier, polarity (`supports` or `contradicts`), contribution/penalty, source observation, and a short explanation.

## 5. Page-role evidence contract

The table describes evidence that may contribute to each role. No single weak marker is sufficient.

| Role | Stronger evidence | Supporting evidence | Common false positive to reject |
| --- | --- | --- | --- |
| `home` | Root/homepage identity plus site-level purpose and identity content | Site-level Organization/WebSite data; links to observed core sections | A root URL alone when it is a parked, error, or thin redirect page |
| `category_listing` | Main content contains a coherent collection of repeated item links/cards | Category breadcrumbs; in-main filters or pagination; repeated listing structure | A page with many links only in global navigation |
| `product_detail` | Main content identifies one product and exposes product-specific facts such as price or availability | Valid Product/Offer data; product breadcrumbs; links to variants or purchase actions | Product-like slug, one price elsewhere on page, or Product markup unrelated to main content |
| `article` | Main content has an editorial headline and article-like body | Article/BlogPosting data; author/date; editorial breadcrumbs | A date in footer, news link in navigation, or an isolated Article node unrelated to page content |
| `service_detail` | Main content describes a distinct service/proposition and its provider or delivery | Service data; service breadcrumbs; relevant in-main contact/booking action | Generic company description or the word “service” in navigation |
| `contact` | Main content is organized around ways to contact the organization/person | ContactPoint data; actionable email/phone/form links; address where applicable | Footer phone/email repeated on every page |
| `about_organization` | Main content explains organization identity, history, team, or mission | Organization data; identity links/breadcrumbs | Generic company name or Organization data alone |
| `other` | Complete evidence indicates a real page that does not fit the defined roles | Distinct semantic purpose with no supported known role | Using `other` to hide incomplete extraction or unresolved conflict |

A page may retain several ranked candidates. The classifier selects at most one primary role. If the evidence supports multiple genuine functions (for example, a landing page that is also a product collection) but does not establish a clear primary role, abstain rather than forcing a label.

## 6. Page-role decision thresholds

Apply the following initial thresholds to the normalized 0–100 score. They are proposed starting values and must be validated against the fixture set before implementation. These bands describe the score range only; they are not calibrated probabilities and do not by themselves determine eligibility.

- **High confidence:** score >= 80.
- **Medium confidence:** score 65–79.
- **Low confidence:** score 50–64.
- **Unsupported:** score < 50.

A primary role may be selected only when all conditions hold:

1. The leading candidate scores at least 65.
2. It leads the second candidate by at least 12 points.
3. It is supported by at least two independent evidence families.
4. At least one supporting family is main-content semantics, role-specific content facts, or relevant structured semantic data.
5. No unresolved contradiction invalidates a required role precondition.

Otherwise return `unknown` as the primary role and preserve ranked candidates with reasons. A high numeric score does not override a failed hard precondition. `other` also requires complete enough evidence to establish that the page is a real, analyzed page.

A **Medium** candidate (65–79) is eligible for selection only if every hard gate above passes; Medium is not an automatic abstention and is not a claim of 65–79% correctness. When selected, report the primary role together with confidence: medium, its normalized score, the independent supporting families, and the evidence that satisfied each hard gate. High candidates are subject to the same hard gates. Low and Unsupported candidates are never selected as primary roles in this version.

The classifier must not lower thresholds just to fill the 25-page sample or to make every selected page receive a role.

## 7. Site-type aggregation

Site type is inferred from the distribution of confidently classified page roles and site-level evidence, not from a single page marker.

| Site type | Positive evidence pattern |
| --- | --- |
| `ecommerce` | Multiple product-detail pages and/or category listings, supported by product/offer facts or coherent commerce relationships |
| `blog_media` | Multiple articles and editorial listings, supported by article content/metadata and coherent editorial structure |
| `service` | Multiple service-detail pages or a substantial service-led section, supported by service content and provider context |
| `corporate` | Organization-led homepage/about/contact structure with substantial corporate information and no stronger dominant commerce/editorial/service pattern |
| `mixed` | Two or more substantial site-type patterns are independently supported across multiple pages/sections |
| `unknown` | The sample is too small, incomplete, weak, or contradictory to support a site-wide conclusion |

A single product, article, or service page is evidence that the role exists; it is not sufficient by itself to label the entire site with that type.

For the initial policy, a site-type candidate requires either:
- at least two independently observed pages with the corresponding confidently selected core roles; or
- one confidently selected core-role page plus independent site-level evidence and a second observed relationship that corroborates the section.

### Deterministic site-type decision policy (versioned rules, not a score)

Site type is a rule-based classification in this version. It does not use a numeric 0–100 score, weighted average, confidence percentage, or 15-point margin. This avoids introducing a second scoring model whose weights have not been validated. The policy version and every satisfied/failed rule must be included in the result.

A **qualifying core page** is a page with a selected High or Medium primary role that passes all page-role hard gates. A page classified Low, Unsupported, or Unknown cannot satisfy a site-type minimum.

| Site-type candidate | Minimum qualifying evidence |
| --- | --- |
| `ecommerce` | At least two distinct qualifying `product_detail` pages, or one qualifying product page plus a distinct qualifying `category_listing` page; at least one independent commerce fact/relationship (such as price/availability, Offer, or purchase/variant relationship) must be observed. |
| `blog_media` | At least two distinct qualifying `article` pages, or one qualifying article plus a distinct editorial listing; at least one independent editorial fact/relationship (such as author/date or Article metadata) must corroborate the section. |
| `service` | At least two distinct qualifying `service_detail` pages, or one qualifying service page plus independent site-level provider evidence and a distinct observed service-section relationship. |
| `corporate` | A qualifying `home` page plus at least one distinct qualifying `about_organization` or `contact` page, with site-level organization identity evidence, and only when no ecommerce, blog_media, or service candidate qualifies. A small brochure site can qualify; a large URL count is not required. |

A single isolated product/article/service page never satisfies a site-type candidate by itself. Basic homepage/about/contact structure does not independently create a corporate candidate when a more specific commerce, editorial, or service candidate qualifies; this prevents ordinary company pages from making every specialist site appear mixed. The corroborating fact must be independent under the fact_key deduplication rule and cannot simply repeat the page-role evidence that already established the core page.

Apply the decision in this order:

1. Evaluate each candidate independently against its minimum evidence rule.
2. If two or more distinct site-type candidates qualify, return `mixed`, regardless of their relative page counts. A dominant section must not erase a smaller independently verified section.
3. If exactly one candidate qualifies, return that site type.
4. If none qualifies, return `unknown`.

A candidate is not disqualified merely because another section has many more URLs. Conversely, one isolated page or an uncorroborated URL pattern cannot create a second site type. For a site to be called `mixed`, each side must independently meet its candidate rule above.

The result must include qualifying page IDs, supporting independent fact keys, rules satisfied, rules not met for near-candidates, and sample/inventory completeness. Site-type conclusions describe only the observed sample and must not be presented as a guarantee about every URL on the domain. This rule-based policy and its thresholds remain provisional until fixture review; do not invent alternate weights or numeric margins during implementation.

## 8. Conflict handling and abstention

The classifier must abstain rather than manufacture certainty in these cases:

- the leading role is below threshold or lacks independent evidence families;
- top candidates are too close;
- strong content evidence conflicts with structured data and the conflict cannot be resolved from existing facts;
- the main-content boundary or extraction completeness is unknown for a content-dependent role;
- only URL/path or navigation context supports the candidate;
- the page is an error, redirect-only, or otherwise not a usable HTML content page;
- the sample is too small or biased to support a site-type conclusion.

When signals conflict:
1. Keep both candidates and their evidence.
2. Apply only documented, family-scoped contradiction penalties.
3. Explain which evidence conflicts and why.
4. Prefer `unknown` if the conflict affects the primary role decision.
5. Do not resolve conflicts by relying on CSS, visual similarity, global navigation, or slug wording.

A missing optional Schema.org type, author, date, price, address, or other role-dependent property is not automatically a contradiction or error. Use `insufficient_data` when extraction is incomplete; use neutral/absent evidence when complete extraction confirms omission.

## 9. Relationship to representative-page selection

The selector and classifier have separate responsibilities:

- The selector chooses candidate pages using inventory diversity, preliminary role/template hints derived from already-observed semantic facts, known language groups, and the strict 25-URL budget. It runs before final page-role classification and must not treat preliminary hints as selected roles.
- The classifier labels pages from extracted evidence; it must not change the crawl scope or request additional pages.
- Preliminary selector hints are not final classifications. Persist them separately from classifier results. Semantic template-diversity descriptors are sampling-only: they may help avoid redundant samples, but must exclude CSS/classes/IDs/styling hooks, global navigation/site chrome, raw-markup similarity, and arbitrary DOM counts. They must not contribute to page-role or site-type scores. The repeated meaningful template structure scoring family remains inactive (zero contribution).
- A low-confidence page may still be useful as an unclassified representative if it adds a distinct observed structure; it must not be mislabeled to justify selection.
- Known hreflang counterparts remain atomic selection groups. All counterparts count toward the same 25-URL ceiling.
- Classifier uncertainty must be reflected in role coverage and deep-check applicability.

No classifier output can authorize fetching a page outside the selected sample.

## 10. Versioning, provenance, and validation

Each result must include:
- classifier policy version;
- page-role candidate scores and descriptive confidence bands;
- site-type candidate rules, qualifying page/fact evidence, coverage, and selected type or abstention reason;
- selected primary role/type or abstention reason;
- evidence records with family, signal ID, polarity, contribution/penalty, source observation, and explanation;
- extraction completeness and inventory completeness relevant to the decision.

Required deterministic fixtures include:
- clean ecommerce, blog/media, service-led, and corporate sites;
- mixed sites with two independently qualifying sections;
- a small brochure site with a homepage, about page, and contact page that qualifies as corporate despite low URL count;
- a mixed site with a large ecommerce section and a smaller but independently qualifying service section that must still return `mixed`;
- a site with a large ecommerce section and one isolated service page that must remain `ecommerce`, not `mixed`;
- duplicate visible/structured representations of the same price or title that must not score twice across families;
- genuinely conflicting visible and structured values that produce one documented contradiction penalty;
- semantically equivalent pages with repeated content structure, demonstrating that the inactive template family contributes zero until separately specified;
- one isolated product/article/service page on a different site type;
- false-positive URL slugs and misleading navigation labels;
- repeated global chrome with different main-content roles;
- pages whose CSS classes/IDs change while semantic content stays identical;
- identical semantic content with entirely different CSS frameworks;
- structured data absent, malformed, contradictory, or unrelated to main content;
- title/H1/slug duplication that must not count as independent evidence;
- incomplete extraction, failed pages, thin homepages, and redirect-only pages;
- ambiguous role pairs and insufficient evidence requiring abstention;
- multilingual counterparts with equivalent and mismatched roles;
- inventory truncation and a sample below the 25-page ceiling.

Acceptance criteria:
1. CSS class/ID/styling changes cannot change classification.
2. Shared navigation/header/footer changes cannot create a new template or page role.
3. Identical snapshots and policy versions produce identical outputs.
4. Every selected role/type is supported by the documented minimum independent evidence.
5. Low-confidence and contradictory cases abstain with an explicit reason.
6. Missing optional structured data never becomes an automatic error.
7. Site-type output is explicitly bounded by sample/inventory coverage.
8. No network request, crawl expansion, database mutation, or Health Score change occurs.

## 11. Open decisions for design review

The following values are proposed, not final implementation constants:
- exact per-signal contributions and contradiction penalties within each active family cap;
- the fact-key ownership map assigning normalized facts to one scoring family;
- fixture calibration of the deterministic site-type candidate rules, including small brochure and imbalanced mixed-site cases;
- whether and how repeated meaningful template structure should be defined in a later design decision before it can contribute points;
- whether the proposed role thresholds (65 minimum, 12-point margin) produce acceptable precision/coverage on the agreed fixtures;
- how to represent multiple genuine primary page functions in the report without implying a single definitive role.

These must be settled during design review and fixture calibration. They must not be silently changed during implementation.
