# Intelligent Express Audit — second classifier layer contract

Status: design checkpoint; no runtime implementation is authorized by this document alone.

Related:
- `intelligent-express-template-classifier.md`
- `intelligent-express-v1-simple-classifier-plan.md`
- `structural-classifier.ts`
- `classifier-calibration-fixtures.ts`

## 1. Purpose and boundary

Layer 2 enriches the preliminary structural hints from Layer 1 with deterministic, language-aware interpretation of the already-extracted primary page content.

Its job is to recognize page purpose when explicit semantic markup is absent or incomplete, and to corroborate or challenge structural hints using independent content evidence.

Layer 2 is not a replacement for Layer 1 and does not directly select a final page role or site type. It emits attributable candidate signals for the shared page-role assessor. The final decision continues to use the approved score, confidence bands, independent-family requirement, hard gates, contradiction handling, and abstention policy. Those numeric values remain subject to fixture calibration; Layer 2 must not tune them ad hoc.

No AI/API, embeddings, external dictionary service, browser, HTTP, new crawl, refetch, persistence, database write, or Health Score integration is introduced.

## 2. Inputs

Layer 2 may consume only facts and bounded content already present in the IEA snapshot:

- normalized main-content text, including its explicit truncation/completeness state;
- main-content H1–H6 headings and semantic landmarks;
- already extracted role-specific facts and their provenance;
- Layer 1 structural candidates and conflicts;
- observed breadcrumb and main-content link relationships;
- page language from valid `html lang`, with language assessment used as context;
- extraction completeness and page usability state.

A signal must retain the exact source observation, source URL, source field/range where available, language pack and rule version. A signal derived from multiple text spans must retain all supporting spans or stable span references.

The layer must distinguish:
- complete content with a term absent;
- incomplete/truncated content where the term may have been missed;
- unknown language;
- failed, redirect-only, or unusable pages.

Absence from incomplete content is never negative evidence.

## 3. Language-aware lexical packs

Use versioned, checked-in language packs. The initial rollout should support Ukrainian, Russian, and English where the snapshot provides a reliable language. Additional languages can be added independently without changing the classifier contract.

Each language pack contains:
- normalized terms and phrase patterns;
- optional lemma/stem variants where a reliable deterministic normalizer exists;
- role and signal identifiers;
- contextual requirements and exclusions;
- a short human-readable explanation;
- positive, negative, and ambiguous fixture references.

Do not rely on a raw substring list alone. A lexical match is eligible only when it appears in the primary content and satisfies its role-specific context rule.

Language rules:
1. Prefer a valid page `html lang` value. Normalize BCP 47 tags and map regional variants to a supported language family.
2. Do not infer the page language from the domain, URL slug, site-wide language declarations, or a single keyword.
3. If the page language is unknown or unsupported, language-specific lexical signals are unavailable; structural and non-lexical evidence can still be assessed.
4. Do not silently run several language dictionaries and select whichever yields the strongest role.
5. Mixed-language content may produce signals from more than one supported pack only when each text span is independently attributable to that language. Otherwise mark language ambiguity and avoid lexical scoring for the ambiguous span.
6. Dictionary changes require a policy/version update and fixture review.

## 4. Role-specific signal families

The following are signal groups, not a finalized keyword inventory or scoring table. Exact terms, weights, and thresholds must be calibrated against real-content fixtures before implementation.

| Page role | Content patterns to recognize | Required contextual corroboration | Common false positives |
| --- | --- | --- | --- |
| `product_detail` | Identification of one concrete product; product attributes; price, availability, variants, specifications, purchase intent | A coherent single-item focus in main content plus at least one product-specific fact or action | Generic use of “price”, “buy”, “product”; product names in a review or comparison article |
| `category_listing` | Collection/category purpose; repeated item summaries; filter/sort/pagination intent | A coherent collection of distinct item entries with their main-content associations, not just a list of links | A list of related articles, footer links, navigation menus, or a long unordered text list |
| `article` | Editorial headline, explanatory/narrative body, author/date/byline, article sections | A sustained editorial body in main content; author/date are corroboration, not mandatory | News or blog terms in navigation; product descriptions; date strings in unrelated contexts |
| `service_detail` | A specific service offered, what is done, for whom, process/delivery/outcome, booking/request intent | One distinct service proposition in main content, not merely organization-level copy | “Our services” in navigation, generic company description, a service word in a testimonial |
| `contact` | Contact purpose, actionable phone/email/form/location details and contact instructions | Main content organized around contacting the entity/person | Site-wide footer contacts or contact details embedded in an article |
| `about_organization` | Organization identity, history, team, mission, credentials, operating context | Main content primarily explains the organization or people behind it | Brand mention in product/service copy or Organization markup alone |
| `home` | Site identity and primary offering, high-level purpose, entry points to core sections | Root/home identity corroborated by main-content purpose; root URL is not sufficient | Root URL alone, generic slogans, thin landing/parked/error page |

A language pack can contain role-specific terms, but no single term, heading, or phrase may independently select a role. Lexical evidence must be combined with semantic structure, role-specific facts, or relevant relationships under the shared evidence-family rules.

## 5. Context and exclusion rules

Lexical patterns must be evaluated in context, not as a bag of words.

- Use the bounded main-content region. Exclude header, footer, global navigation, cookie banners, scripts, styles, hidden content, and template-only text as defined by the existing extractor.
- Preserve phrase boundaries and nearby context. A term inside a negated, hypothetical, quoted, comparison-only, or disclaimer context must not be treated as an unqualified positive without a role-specific rule.
- Distinguish the page's primary purpose from incidental mentions. For example, an article discussing products is not a product detail page; a service page mentioning a product is not an ecommerce page.
- Treat repeated copies of the same phrase or fact as one evidence unit. Frequency alone must not inflate confidence.
- H1, title, and body repetitions of the same normalized claim are correlated, not independent votes.
- A term that appears in a breadcrumb or URL path may provide weak context only; URL leaf slugs and navigation labels are never standalone role evidence.
- Do not use CSS classes/IDs, styling, framework signatures, arbitrary DOM counts, raw markup similarity, or shared site chrome.

If the current snapshot does not preserve enough semantic association to distinguish a collection from a page with many links, Layer 2 must abstain from a listing signal and record the extraction gap. It must not invent item boundaries.

## 6. Signal quality, provenance, and independence

Every emitted signal must include at least:
- stable signal ID and language-pack/ruleset version;
- candidate page role;
- polarity: `supports`, `contradicts`, or `context_only`;
- evidence family and fact ownership reference;
- source observation ID, source URL, and source field/span;
- matched normalized pattern ID (not only the matched raw word);
- contextual rule applied and exclusions checked;
- extraction completeness relevant to the signal;
- concise explanation.

A fact may contribute positively to at most one evidence family, according to the existing versioned fact-ownership map. Layer 2 may add a lexical interpretation of a content span, but it must not count the same underlying claim twice simply because it appears in a heading, body, and structured data.

Lexical evidence is not automatically independent from main-content semantics. The calibration contract must explicitly identify when a lexical pattern is:
- a distinct role-specific content fact;
- a semantic interpretation of the same heading/body claim;
- merely corroborating context with no additional numeric contribution.

When ownership or independence is ambiguous, retain the signal as non-scoring context until the contract is resolved. Never assign a fact to whichever family increases the candidate score.

## 7. Contradictions and abstention

Layer 2 must preserve conflicts rather than overwrite Layer 1.

Examples:
- main content strongly describes a service, while an unrelated primary structured entity says Product;
- an article-like body contains a purchase CTA but is clearly a review/editorial page;
- a page has a product name and price in an incidental comparison table but no single-product focus;
- content extraction is truncated before the relevant section;
- page language is mixed or unknown and lexical evidence is ambiguous.

A contradiction penalty may be applied only through the already approved family-scoped policy and only when a fixture demonstrates that the signals refer to the same page purpose. Incidental mentions are not contradictions.

Layer 2 never forces a final role. If its evidence is insufficient, correlated, ambiguous, or dependent on incomplete extraction, it emits no qualifying signal or emits `context_only`; the shared assessor may return `unknown`.

## 8. Fixture and calibration matrix

Existing calibration fixtures define useful expected outcomes, but many currently describe evidence abstractly (for example, `service_proposition`) rather than carrying actual language/text samples. Layer 2 requires concrete, human-reviewed content fixtures.

Each new page-level fixture should include:
- stable fixture ID and purpose;
- page language and how it was established;
- bounded main-content excerpt with headings and paragraph boundaries;
- extraction completeness/truncation state;
- relevant already-extracted facts with source provenance;
- expected Layer 1 hints;
- expected Layer 2 signals, including expected absence of signals;
- expected final candidate/abstention outcome once the shared assessor is calibrated;
- the false-positive or invariance rule being tested.

Required fixture families:

### Positive recognition
- service detail pages without `Service` structured data, including varied wording and inflections;
- service pages with optional supporting Service/Organization facts;
- product detail pages with and without Product/Offer markup;
- category listings with coherent item boundaries and filters;
- editorial articles with and without Article markup, author, or date;
- contact and about pages without corresponding Schema.org types;
- homepage identity expressed in natural language rather than only structured data.

### Negative and hard-negative recognition
- the same role words in global navigation, footer, cookie notice, disclaimer, or unrelated body text;
- service vocabulary in corporate/about pages without a distinct service proposition;
- product/price vocabulary in reviews, comparisons, articles, and service pages;
- article vocabulary in category cards and product descriptions;
- contact details repeated in footer but absent from the main purpose;
- misleading URL slugs with unrelated main content;
- long link lists that are not coherent item collections;
- generic or ambiguous headings that must not classify a page.

### Ambiguity and extraction limits
- pages legitimately serving two roles with no clear primary purpose;
- mixed-language pages, missing/invalid `html lang`, and regional language tags;
- incomplete/truncated main content where a required corroborating section is missing;
- failed and redirect-only pages;
- contradictory relevant content and structured data;
- short/thin pages where lexical matches are insufficient.

### Invariance and deduplication
- same semantic content with different CSS classes, IDs, and CSS frameworks;
- same content with different URL slugs;
- duplicated claims in H1/title/body/JSON-LD;
- repeated keyword stuffing that must not increase confidence;
- paraphrased content that preserves the same page purpose;
- the same lexical term used in distinct meanings across contexts.

Fixtures must be executable and assert signal provenance, polarity, exclusions, deterministic ordering, and abstention—not merely assert that a fixture ID exists.

## 9. Calibration and rollout gates

Calibration proceeds in this order:

1. Build concrete positive/negative/ambiguous fixtures for the roles with the highest practical value.
2. Review the language dictionaries and contextual rules against those fixtures.
3. Run the rules without numeric contributions first and inspect emitted signals and false positives.
4. Assign evidence ownership and independence; resolve duplicate/correlated claims.
5. Only then calibrate contributions/penalties and validate the existing score bands and hard gates.
6. Validate on a varied live-site matrix, including a service-led site without Service markup, ecommerce, editorial, small corporate, and mixed sites.
7. Record every observed false positive/negative as a fixture before changing a rule.

Do not tune a dictionary to one live site or loosen thresholds merely to fill the 25-page representative sample.

Acceptance criteria:
1. Schema.org absence is neutral and does not block recognition when content evidence is sufficient.
2. No role is selected from one lexical match or URL slug alone.
3. Global navigation/footer/shared chrome cannot produce a role.
4. CSS/classes/IDs/framework changes cannot change classification.
5. Repeated/correlated wording cannot inflate scores or independent-family counts.
6. Unknown language and incomplete extraction do not create false negative evidence.
7. Same snapshot and policy version produce deterministic signals and outputs.
8. Every signal is explainable and traceable to its source.
9. Ambiguous and contradictory cases preserve candidates and abstain where required.
10. No network, crawl expansion, persistence/schema, database, or Technical Health Score change occurs.

## 10. Proposed implementation slices after approval

1. Add concrete multilingual text fixtures and a fixture schema; no classifier behavior changes.
2. Implement a small language-pack and normalization contract with unit tests.
3. Implement contextual lexical signal extraction for one role group at a time.
4. Integrate Layer 2 signals with Layer 1 hints and the shared page-role assessor.
5. Calibrate the existing evidence weights and hard gates only after signal quality is reviewed.
6. Add site-type aggregation only after page-role signal precision is acceptable.

Each slice is a separate PR. No production deployment until the live-site validation gate passes.
