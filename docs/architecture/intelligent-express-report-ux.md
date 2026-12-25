# Intelligent Express Audit — results and report UX contract

Status: architecture contract; actionable issue model is implemented in report-engine  
Related: GitHub issue #1 and the Intelligent Express architecture, classifier, and deep-check matrix documents.

This document defines how the Intelligent Express Audit (IEA) result should be presented and interpreted. It is a UX and information-architecture contract, not a visual mockup or implementation specification. It does not authorize UI changes, new persistence, new checks, crawling, or scoring.

## 1. Product and interpretation principles

1. IEA is a distinct report module alongside the technical audit, not a replacement for it.
2. The technical Health Score remains authoritative for technical health. IEA must not add, subtract, blend, or imply a second numeric health score.
3. The report communicates what was observed, selected, analyzed, skipped, and left unknown. It must never turn missing coverage into a pass.
4. Every material conclusion must be traceable to evidence already collected and to the source page(s).
5. Page-role confidence describes evidence strength, not a calibrated probability or quality grade. Site type is rule-based and is explained through qualifying rules and evidence, not a confidence band.
6. Express results remain visibly provisional when they are the first phase of a Full Audit. A final Full Audit result must not inherit a provisional visual status.
7. The report should be useful when data is sparse or partially unavailable; uncertainty is a first-class result, not an empty/error screen.

## 2. Placement and page hierarchy

The IEA report appears as a separate section in the audit result, adjacent to (not nested inside) the technical SEO report.

Recommended information order:

1. **IEA overview** — module status, short interpretation, and the reason Express was used.
2. **Site profile** — selected site type or “unknown”, observed languages, and a concise explanation of qualifying rules/evidence. Page-role confidence is shown with page-level analysis.
3. **Analysis coverage** — inventory size/completeness, selected and analyzed page counts, and role coverage.
4. **Key findings** — actionable findings grouped by issue/root cause, with affected pages.
5. **Page-level analysis** — selected pages, their primary role and confidence, and applicable checks.
6. **Evidence and limitations** — expandable source facts, abstentions, missing inputs, and sampling constraints.

Do not duplicate the full technical audit inside IEA. When an IEA explanation relies on an existing technical finding, link or reference that finding rather than rendering a second copy.

## 3. Module status and provisional lifecycle

The module header must distinguish these states:

| State | Meaning | Required presentation |
| --- | --- | --- |
| running | The parent audit/session indicates that Express/IEA work is still in progress | Show progress from the explicit session state; do not imply this is a completed IEA result |
| completed | The module completed with supported conclusions | Completed state and coverage summary |
| insufficient_data | The module ran but could not support material conclusions | Explain missing/contradictory evidence; retain supported partial results |
| failed | The IEA module itself failed | Isolated module error; preserve the technical audit and its score |

When Express is the preliminary phase of Full Audit:

- Label the result as **provisional** in the report heading and in any compact audit summary that exposes it.
- Explain that the Full Audit is still running and remains authoritative for the final technical report.
- When Full Audit completes, clearly distinguish the final technical report from the IEA module result; do not leave a stale provisional badge on the completed audit.
- If Full Audit fails, retain the provisional report but continue to identify it as provisional/incomplete. Do not imply it is a final Full Audit result.
- A standalone user-selected Express run may be marked complete when its own module finishes; do not call it a Full Audit.

The running state is derived from the existing parent audit/session lifecycle; it is not a new persisted IEA result status. The completed, insufficient_data, and failed states describe the IEA module outcome. The UI must not infer lifecycle state from timing or page count. It must use explicit audit/session state.

## 4. Overview summary

The overview should answer, without requiring expansion:

- What kind of site does the available evidence suggest?
- Which languages were actually observed?
- How much of the available inventory was analyzed?
- Which page roles were analyzed, and which were absent, excluded, or unavailable?
- Are there material findings, recommendations, or evidence limitations?
- Is the result provisional?

### Site type and language

- Display the selected site type as a descriptive label, or **Not determined** when the classifier abstains.
- If multiple site types qualify as mixed, state that the observed site has multiple substantial types; do not force one primary type.
- Show observed languages, not inferred complete language coverage.
- Do not display a numeric score or confidence band for site type: the site-type classifier is rule-based and does not produce numeric confidence.
- For page-role classifications, keep the High/Medium/Low/Unsupported candidate band visually secondary to the selected role. Show `unknown` as an abstention outcome, not as a confidence band.
- Provide a concise evidence explanation on expansion. Do not present classifier scores as probabilities.

### Findings summary

Summarize counts by disposition (error, warning, recommendation, not_applicable, insufficient_data) without collapsing them into a score.

- **Error** and **warning** are observed problems/inconsistencies.
- **Recommendation** is an improvement opportunity, not a defect.
- **Not applicable** is not a failure and should not inflate the issue count.
- **Insufficient data** is a coverage/knowledge limitation, not a defect.
- Do not use green “passed” totals for checks that were not run or for roles that were not observed.

If there are no actionable findings, say that no actionable issue was identified in the analyzed sample; do not say the site passed all SEO checks.

## 5. Coverage and sampling presentation

Coverage is essential context for interpreting every IEA conclusion.

Show the following values when available:

- number of eligible HTML URLs in the observed inventory;
- whether inventory is complete, truncated, or only a known lower bound;
- number of representative URLs selected (maximum 25);
- number successfully analyzed;
- number unavailable or incomplete;
- sampling policy version.

The 25-URL maximum is a hard ceiling, not a target. Do not visualize a low sample count as failure when the selector intentionally chose fewer pages to preserve template diversity or atomic hreflang groups.

### Role coverage

Use the exact coverage states from the deep-check matrix:

- not_observed;
- not_selected_budget;
- selected_not_analyzed;
- analyzed;
- partially_analyzed.

Display role coverage as a compact list/table on desktop and a stacked layout on narrow screens. Each role should have one clear state and a short explanation when it is not fully analyzed.

Important distinctions:

- **Not observed** means no candidate for the role appeared in the available inventory; it is not a pass.
- **Not selected (budget)** means candidates existed but were not selected within the bounded sample; it is not a pass.
- **Selected, not analyzed** means a selected page could not be analyzed with sufficient facts.
- **Partially analyzed** means at least one selected representative was analyzed and another was unavailable.
- **Unknown** is a per-page classifier abstention, not a role-coverage row.

Where useful, explain why a representative was skipped (budget, atomic hreflang group, incomplete facts) without exposing internal algorithm noise.

## 6. Findings and root-cause grouping

Findings should be organized to help the user understand the problem and its scope, not merely reproduce a flat list of checks.

- Preserve the raw technical findings and derive a separate user-facing actionable issue model; the model must never alter checks, evidence, or Health Score.
- Exact repeated finding signatures (check, category, scope, severity, message, recommendation) form one actionable issue with one representative URL, similar URLs, and all evidence retained.
- Do not merge distinct findings merely because their recommendation text or check family is similar. Cross-check/root-cause consolidation requires an explicit analyzer rootCauseId or a separately validated relationship rule.
- In Template Deep Audit, a repeated symptom across multiple representative groups with no confident page-type/structural signal may be presented as a **hypothesis** about a shared CMS/template/component. It must not be called a confirmed template root cause.
- A confirmed template classification requires matching explicit structural fingerprints across multiple affected representative groups. Missing legacy signals must never be treated as a shared fingerprint.
- When explicit signals conflict, retain separate/individual assessments rather than inventing a shared template cause.
- If a page role is confidently known, findings should ultimately be segmented by that role; where role metadata is not available to the report model, do not infer it from URL shape alone.
- Show a concise issue title, severity/disposition, confidence, affected URL count, representative URL, and action. Expand to show similar URLs and evidence.
- If the IEA finding contextualizes an existing base technical finding, link to the base finding and avoid duplicate issue cards.
- Cross-page consistency findings must identify the compared pages and facts. Never label them as proof that pages share one template.

Sorting should be deterministic. Recommended default order: errors, warnings, recommendations, then insufficient-data notes; within a disposition, sort by affected scope and stable identifier. Do not imply that this ordering is a numeric ranking.

Filters may be provided when they materially help navigation (disposition, page role, affected page). Filtering must not change the underlying result or hide coverage caveats.

## 7. Page-level analysis

Each selected page should expose:

- URL (and final URL if different);
- selected primary role, or explicit unknown/abstention;
- page-role confidence band (or explicit abstention) and concise rationale;
- analysis state (analyzed, unavailable, incomplete);
- applicable check results;
- links to related cross-page findings and technical audit findings.

Role-specific checks are only meaningful when the classifier selected that exact role at High/Medium confidence and all hard gates passed. The page view must not imply role-specific checks passed when they were not applicable or were withheld due to uncertainty.

Use clear language for the distinction:

- **Not applicable** — the selected role does not meet this check's preconditions.
- **Insufficient data** — the check could apply, but the evidence is not sufficient.
- **Not checked** — no evaluation was performed (for example, role not observed or not selected).

Do not render not_applicable, insufficient_data, and not checked as visually identical states.

## 8. Evidence disclosure

Every material finding and classification should have an evidence disclosure that includes, as applicable:

- source URL(s);
- observed fact(s), not unsupported interpretation alone;
- source type (HTML extraction, structured data, link relationship, base technical finding);
- relevant target URL for relationship findings;
- extraction/parser completeness or limitation;
- explanation of how the evidence supports the conclusion.

Evidence should be concise by default and expandable for details. Avoid dumping raw HTML, full JSON-LD payloads, or large link lists into the main report. Provide normalized relevant properties and a path to the original technical finding where possible.

For classifier abstention, show the reason category (conflicting candidates, hard-gate failure, incomplete evidence, below threshold) and, where useful, the leading candidates. Do not expose internal weights as if they were user-facing certainty.

## 9. Empty, partial, and error states

The report must handle at least these cases:

- **No eligible HTML pages:** explain that IEA could not analyze the site and why; do not show an empty findings list as success.
- **Some pages unavailable:** retain results from other selected pages and list unavailable pages in coverage.
- **No role-specific findings:** state that no role-specific issue was identified for analyzed roles; keep unobserved roles visible.
- **Classifier abstains:** show supported shared checks if available and explain why role-specific checks were withheld.
- **No actionable findings:** state the scope of the analyzed sample and retain all coverage limitations.
- **Module failure:** show an isolated failure state and preserve the base technical report.
- **Incomplete inventory:** state that conclusions apply only to the known/observed subset.
- **No multilingual counterparts selected:** do not claim multilingual consistency; show counterpart coverage as unknown/insufficient where relevant.

The module must not block access to the technical report when IEA has insufficient data or fails.

## 10. Responsive behavior and accessibility

- The report must work on narrow mobile screens without horizontal page overflow.
- Long URLs, identifiers, evidence labels, and translated text must wrap or truncate safely with a way to inspect the full value.
- Prefer stacked sections/cards on mobile; wide comparison tables must become stacked key/value rows or provide a deliberate contained scroll region.
- Preserve the existing severity-specific tile border/background treatments in the report; they encode severity and must not be removed as decoration. No finding or coverage state may rely on color alone, so pair the existing color treatment with text or an icon/label.
- Preserve readable contrast, keyboard navigation, visible focus, semantic headings, and accessible names for expand/collapse controls.
- Keep essential summary and coverage visible without requiring users to expand many nested sections.
- Do not use dense multi-column layouts for evidence on small screens.

## 11. Data and interaction boundaries

This UX contract assumes the existing IEA result contract and the deep-check matrix. It does not prescribe new database tables or require persistence beyond the agreed result model.

- Render only values present in the IEA result; do not reconstruct classifications or coverage in the client.
- No UI-triggered page fetches, retries, or extra crawl work.
- Expand/collapse and filters are local presentation interactions; they must not mutate audit results.
- Links to technical findings must use stable finding identifiers/anchors when available.
- The report must remain understandable if optional evidence fields are absent.

## 12. Acceptance criteria for the UX design

1. A reader can distinguish IEA from the technical audit and understand that IEA does not affect the technical Health Score.
2. A reader can identify provisional versus final lifecycle state without relying on timing.
3. The overview communicates site type/languages, sample size, analyzed coverage, and key dispositions.
4. Every page role is distinguishable as analyzed, absent, budget-excluded, unavailable, or partially analyzed.
5. No unobserved, unselected, or insufficient-data state is presented as a pass.
6. Findings can be traced to source pages and normalized evidence.
7. Grouped findings expose affected pages and do not merge unrelated defects.
8. Classifier abstention and confidence are explained without presenting scores as probabilities.
9. Empty, partial, and module-failure states preserve access to the technical report.
10. Mobile layouts do not create horizontal page overflow; color is never the sole status indicator.
11. No new crawling, network requests, technical checks, scoring, database schema, or deployment is required by this design.

## 13. Explicitly out of scope

- UI implementation, visual styling, component selection, and interaction code;
- changing technical report cards or the existing Health Score;
- new result persistence or database migrations;
- new crawl/fetch work or retry controls;
- email/export/share features;
- numeric IEA scoring or ranking;
- final implementation plan and implementation authorization.
