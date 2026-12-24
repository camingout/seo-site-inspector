# Intelligent Express Audit — integrated design review

Status: integrated review draft; the complete design is not approved until this review is explicitly accepted. Implementation remains intentionally blocked.

Related design contracts:

- `intelligent-express-audit.md` — module boundaries, inputs/outputs, sampling, and baseline behavior;
- `intelligent-express-template-classifier.md` — page-role and site-type classification;
- `intelligent-express-deep-check-matrix.md` — check applicability, evidence, dispositions, and coverage;
- `intelligent-express-report-ux.md` — report hierarchy, lifecycle presentation, and responsive behavior;
- `provisional-express-audit.md` — existing Express/Full session architecture and report precedence.

This document reconciles the contracts. It does not authorize crawler, classifier, check, persistence, database, API, UI, or deployment changes.

## 1. Architectural boundary and input snapshot

IEA is a read-only interpretation layer over the persisted observations supplied for one invocation.

- It may consume only page observations and normalized facts already present in that invocation's snapshot.
- It must not fetch URLs, retry requests, expand crawl scope, or wait for future observations.
- The primary host and its `www` variant remain the only in-scope hosts; arbitrary subdomains are excluded.
- The IEA selection ceiling is 25 distinct HTML page URLs, including every selected language counterpart.
- Inventory completeness/truncation must be carried into the result. Sitemap-only URL knowledge may explain inventory coverage, but a URL without an eligible stored page observation cannot be analyzed by IEA.
- During the provisional first iteration of Full Audit, IEA uses the available Express snapshot; it must not assume that the later Full Audit inventory (up to its separate 500-page limit) is already available.
- A later invocation may use a different supplied snapshot, but it remains independently bounded and may not silently merge results from different snapshots.

This preserves the existing session architecture: Express owns its bounded work and provisional result; Full Audit owns its independent sitemap-first scope and final technical report. Full Audit remains authoritative for the final technical Health Score. IEA does not change either session's crawl policy or report precedence.

## 2. Selection and classification order

The contracts imply this order:

1. Build the immutable IEA input snapshot from observations already collected by the parent/session flow.
2. Run deterministic representative-page selection using only facts available in that snapshot and the strict 25-URL ceiling.
3. Treat each known hreflang counterpart group atomically. All known counterparts count toward the same budget. If the complete group is not available in the snapshot or cannot fit, skip the whole group and expose the coverage gap; do not fetch missing counterparts.
4. Persist/retain preliminary selector hints separately. They are not final page-role or site-type classifications.
5. Run the page-role classifier on the selected sample. Role-specific checks consume only the classifier's selected primary role and its evidence; they must not substitute preliminary hints or site type.

### Template diversity is selection-only

Semantic structure diversity may help the selector avoid spending the budget on redundant pages. This is a sampling mechanism, not an active classifier scoring family.

- It may use semantic main-content structure, meaningful heading/content patterns, structured data, breadcrumbs, URL/path patterns, and in-main relationships.
- It must not use CSS classes/IDs, styling hooks, framework selectors, global navigation, header/footer/site chrome, arbitrary DOM counts, or raw-markup similarity.
- It must not assign page roles, determine site type, or add points to page-role scores.
- The classifier's repeated meaningful template structure family remains reserved/inactive and contributes zero to the role score.

This separates the need to sample diverse page structures from the classifier's evidence and confidence model.

## 3. Classification contracts

### Page roles

- The page-role score is a deterministic ranking aid normalized to 0–100; it is not a probability.
- Confidence bands are High (80+), Medium (65–79), Low (50–64), and Unsupported (below 50).
- A primary role is selected only at 65+ and only when every hard gate passes: at least a 12-point lead over the next candidate, two independent evidence families, at least one qualifying main-content/role-fact/structured-data family, and no unresolved contradiction invalidating a required precondition.
- High and Medium are both subject to every hard gate. Low, Unsupported, and abstained candidates do not become selected roles.
- `unknown` is an abstention outcome, not a confidence band. `other` requires sufficiently complete evidence that the page is real and analyzed.

### Site type

Site type is a separate deterministic rule-based decision. It has no numeric score, numeric confidence, or candidate-margin threshold.

- Evaluate ecommerce, blog/media, service, and corporate candidates independently against their minimum evidence rules.
- Two or more independently qualifying candidates produce `mixed`; exactly one produces that type; none produces `unknown`.
- A single isolated product/article/service page cannot qualify its whole site type.
- Corporate qualification is considered only when no ecommerce, blog/media, or service candidate qualifies.
- Report qualifying rules, supporting page/fact evidence, and inventory/sample coverage. Do not display a numeric confidence band.

### Fact identity

One normalized fact is one scoring fact, regardless of whether it appears in visible content, JSON-LD, microdata, Open Graph, or extracted metadata. A versioned `fact_key` and ownership map assign it to at most one scoring family. Contradictions are retained and penalized once in the owning family.

## 4. Deep-check applicability and result semantics

- Shared checks may run when their own required evidence is complete, even when page-role classification abstains.
- Role-specific checks run only when that exact primary role is selected at High or Medium and every classifier hard gate passes.
- If a different role is confidently selected, a role-specific check is `not_applicable`.
- If role selection is unknown, Low, Unsupported, conflicted, or incomplete, role-specific checks return `insufficient_data`; preliminary selector hints and site type are not substitutes.
- The `other` role receives shared checks only; there are no role-specific checks for it in this matrix.
- Missing optional structured data is neutral for classification. A role-dependent omission may produce a recommendation only when the role is selected, the markup is applicable, and parser/extraction completeness confirms absence. It is not an automatic error.
- Existing base technical findings are reused/referenced rather than duplicated. IEA findings never alter the technical Health Score.

Role coverage uses exactly these states: `not_observed`, `not_selected_budget`, `selected_not_analyzed`, `analyzed`, and `partially_analyzed`. `unknown` remains a per-page classifier abstention, not a role-coverage row. No missing or unselected role is presented as passed.

## 5. Report contract and lifecycle

The IEA report is a distinct module beside the technical report.

- No IEA numeric score is created or blended into the technical Health Score.
- The site profile shows the rule-based site type, observed languages, and qualifying evidence. Page-role confidence is shown at page level.
- The report exposes the actual inventory/sample coverage, role coverage states, findings dispositions, evidence, and limitations.
- `running` is derived from explicit parent/session lifecycle state; it is not a persisted IEA result state. Module outcomes are `completed`, `insufficient_data`, or `failed`.
- When Express is the first Full Audit iteration, provisional status is explicit. The final Full Audit remains authoritative for technical health; the final technical report must not inherit a stale provisional state. If Full Audit fails, the provisional result remains available and clearly incomplete.
- Existing severity-specific report tile borders/backgrounds are preserved; text or an icon/label must also convey severity. Mobile layouts must not create horizontal page overflow.

## 6. Cross-document consistency findings and reconciliations

The integrated review found these wording conflicts and resolves them as follows:

| Area | Earlier ambiguity | Unified contract |
| --- | --- | --- |
| Site-type confidence | Baseline described a confidence threshold/band; classifier specifies deterministic qualification rules | No site-type score or confidence. Explain qualifying rules/evidence; `mixed` requires two or more independently qualifying candidates |
| Navigation | Baseline mentioned navigation labels/context among role signals | Global navigation is context only. Only relevant in-main link relationships can be classifier evidence |
| Template structure | Baseline and selector refer to template diversity; classifier reserves repeated-template scoring | Semantic structure may be used by sampling only; it contributes zero to page-role score |
| Selector/classifier order | “Known roles/templates” could imply selector uses final classifier output | Selector uses separate preliminary hints first; classifier runs after selection; hints never substitute for selected roles |
| Coverage vocabulary | Baseline used generic present/selected/checked states | Matrix and report use the five exact role-coverage states |
| Confidence labels | UX grouped `unknown` with confidence bands | High/Medium/Low/Unsupported are score bands; `unknown` is an abstention outcome |
| Express vs Full scope | The 25-page IEA ceiling could be confused with Full Audit's larger crawl budget | IEA uses only its supplied snapshot and its own 25-page ceiling; Full Audit retains its separate scope and remains authoritative |

The baseline, classifier, and UX documents are updated in this review branch to use the unified wording. The deep-check matrix already expresses the matching applicability, coverage, and no-score rules. The existing provisional-session architecture is unchanged.

## 7. Pre-implementation validation gates

These are deliberate implementation-readiness gates, not permission to change the approved design silently:

1. Calibrate the page-role family weights, per-signal contributions, contradiction penalties, 65-point minimum, and 12-point margin against the agreed deterministic fixtures.
2. Finalize and test the versioned `fact_key` ownership map; ambiguous facts remain non-scoring until assigned.
3. Validate site-type qualification rules against small brochure sites, imbalanced mixed sites, isolated specialist pages, and incomplete inventories.
4. Test atomic hreflang groups at budget boundaries, including unavailable/unobserved counterparts and groups that must be skipped.
5. Provide positive, negative/contradictory, and insufficient-data fixtures for every applicable shared, role-specific, cross-page, and multilingual check.
6. Verify byte-for-byte deterministic selection/classification for identical snapshots and policy versions, and prove that no network capability or score mutation is reachable from IEA.

Completion of these gates belongs to a separately authorized implementation plan and its CI. This design review does not authorize implementation.

## 8. Explicit non-goals

This review makes no changes to crawler behavior, request budgets, Express/Full session lifecycle, database schema, persistence, API contracts, classifier/check execution, report UI, production data, or Vercel deployment.
