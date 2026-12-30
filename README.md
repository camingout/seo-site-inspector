# SEO Site Inspector

A private, modular technical SEO auditing tool for small and medium-sized websites.

## Project status

Foundation phase. Active development takes place on `foundation/bootstrap`. The `main` branch is
reserved as the stable baseline and is not updated during feature work without explicit approval.

## Product principles

- Complement Screaming Frog rather than replace it.
- Separate crawling, checks, scoring, and reporting into independent packages.
- Persist crawl progress so audits can run in resumable batches.
- Make every check and score explainable.
- Apply strict SSRF, redirect, DNS, response-size, and XML parsing protections.
- Keep authentication disabled in the initial private single-user version.

## Stack

- Next.js, TypeScript, Tailwind CSS
- pnpm workspaces and Turborepo
- Neon PostgreSQL and Drizzle ORM (database phase)
- Zod and Vitest
- GitHub Actions for validation
- Vercel deployment after repository validation

## Workspace

- `apps/web` — web application
- `packages/crawler` — URL discovery, fetching, parsing
- `packages/checks-engine` — SEO and semantic checks
- `packages/scoring-engine` — transparent health scoring
- `packages/database` — schema, migrations, repositories
- `packages/shared` — shared types and contracts
- `packages/report-engine` — report generation
- `docs/` — architecture and security specifications

## Audit modes

The audit modes differ in **how they discover and select pages**, not in how basic page-level SEO
checks are implemented.

- **Full audit** supplies the standard analysis engine with the pages collected by a full crawl.
- **Template audit** selects representative pages for detected page templates and supplies them to
  the same standard analysis engine.
- **Pro audit** performs deeper, graph-guided discovery and orchestration, then supplies every
  selected audit page that was successfully fetched to that same standard page-analysis pipeline.
  Discovery-only probe fetches are not automatically treated as fully analyzed audit pages. It
  additionally runs deeper cross-page and site-structure analysis.

Do not create a separate implementation of basic SEO checks for Pro. A check that already exists in
the standard analysis engine must be reused, extended through a shared implementation, or
deliberately improved in that shared implementation—not independently reimplemented in Pro.

## Pro mode — mandatory architecture contract

> **Mandatory instruction for every Pro-mode programming task:** before inspecting implementation
> details for a change, planning a code modification, or writing/changing Pro-mode code, read this
> entire **“Pro mode — mandatory architecture contract”** section in the repository README. Treat it
> as the source of truth for intended behavior and architecture. If the current code conflicts with
> this contract, identify the gap; do not silently redefine the contract to match the existing
> implementation. Re-read this section for every separate Pro-mode programming task, even if it was
> read in an earlier task or conversation.

### Product definition

Pro is an orchestrator for a deep audit of selected pages and the relationships between them. It is
not merely a relationship-conflict checker, a breadcrumb crawler, or a separate collection of SEO
rules.

For every page that Pro actually selects and successfully fetches, it must run the **full standard
page-level SEO analysis** used by Full Audit and Template Audit. Pro then adds a deeper analysis
layer that reasons across the collected pages, their inferred templates, and their site-wide
relationships.

The intended pipeline has three distinct layers:

1. **Discovery** — reconstruct enough of the site's structure to identify and select useful pages.
2. **Page Analysis** — run the complete shared standard page-analysis pipeline on every selected
   audit page that was successfully fetched.
3. **Cross-page Analysis** — analyze the combined page results and relationship graph to detect
   inconsistencies, recurring/template-level problems, dependencies, and likely root causes.

Keep these responsibilities separate. Discovery decides _which pages to obtain_; standard Page
Analysis decides _what is true about each individual page_; Cross-page Analysis decides _what the
collected pages reveal when considered together_.

### 1. Discovery contract

Discovery builds a bounded, evidence-backed set of candidate URLs and a graph of relationships. It
must not depend on a single discovery signal.

**Route-scoped selection rules**

- If the submitted URL is the site homepage, select and analyze only that homepage. Do not expand through breadcrumbs, URL hierarchy, internal links, hreflang, canonical targets, or sitemap entries.
- If the submitted URL is an internal page, reconstruct its reverse route toward the homepage using breadcrumbs and URL-path parent candidates. Verify candidate parents with fetched page evidence where available.
- For every selected route page, include its discovered in-scope hreflang language versions as an atomic group. A language version does not open a new outgoing-link crawl.
- Never turn outgoing internal links into new Discovery targets. They may corroborate a parent-to-child relationship when both pages are already selected by the route.
- Canonical declarations remain relationship evidence; canonical targets do not expand the selected route.
- Sitemap is not a Discovery source. It is consulted only after route selection to report whether each selected URL is present, absent, or unverified in the sitemap. Sitemap entries and sitemap hreflang alternates never add pages to the audit set.

Supported and potential evidence sources include:

- Breadcrumbs from JSON-LD, microdata, RDFa, or rendered/parsed DOM.
- URL path hierarchy and parent-path candidates.
- Internal links and navigation relationships.
- Sitemap inventory, used only to verify whether already-selected page URLs are present.
- Hreflang alternate declarations.
- Canonical declarations and canonical targets.
- Structured data and other trustworthy page-level relationship hints.

Breadcrumbs and URL nesting are useful ways to reverse-discover parent/category structure from a
terminal page, but they are only two signals. A site without breadcrumbs must still be discoverable
through other evidence. Do not make breadcrumb presence a prerequisite for Pro to work.

Each discovered candidate should retain, where applicable:

- Requested and normalized URL.
- Discovery provenance: which signal(s) produced the candidate.
- Supporting evidence and the source page/element that supplied it.
- Confidence/verification state.
- Fetch outcome and final/terminal URL.
- Any conflict between competing candidate or hierarchy signals.

Keep discovery facts distinguishable from verified facts. A URL inferred from a path pattern is a
candidate, not a verified parent page. A declared hreflang or canonical target is not proof that the
target was fetched or is valid.

**URL scope and safety**

- Analyze only the site's root host and its `www` equivalent. Do not expand into arbitrary
  subdomains.
- Resolve and validate redirects and canonical targets under the crawler's security rules; do not
  let graph traversal bypass SSRF, DNS, redirect, or host-scope protections.
- Preserve requested URL, redirect chain, and terminal URL so that relationships and findings can
  explain what was actually fetched.
- Do not treat a redirect, failed request, blocked URL, or out-of-scope URL as a successfully
  analyzed page.

**Centralized fetching and resource budgets**

- Fetching, caching, deduplication, concurrency, rate limits, response limits, retries,
  cancellation, checkpoints, and resume are centralized orchestration responsibilities.
- Individual analyzers must not independently crawl or fetch arbitrary pages. They consume the
  collected facts and analysis results provided to them.
- Discovery and fetch orchestration must support bounded, resumable work. A Pro run may continue
  across worker sessions using the existing shared compute, queue, persistence, and Neon
  infrastructure; do not introduce a separate Pro infrastructure or scheduler without a demonstrated
  need and explicit approval.
- Make the Pro page/fetch/time budgets explicit and enforce them centrally. Do not silently turn a
  bounded audit into an unbounded crawl.
- **Analyze every discovered language version:** when Discovery finds language/locale versions of a
  page (through hreflang, internal links, sitemap, URL structure, or other reliable evidence), each
  in-scope discovered language page becomes part of the Pro audit set and must receive the full
  standard Page Analysis. Do not treat language versions as optional alternates, metadata-only
  probes, or pages that can be skipped because another language version was selected as the
  representative.
- Keep related language versions together during selection and budget planning. Account for every
  discovered in-scope language page in the fetch/page budget; do not silently drop some language
  versions to fit the budget. If a version cannot be fetched or analyzed because of a limit, safety
  restriction, or request failure, report that exact version and its incomplete state explicitly.
- Reuse existing crawler protections and standard audit limits where applicable. Do not assume the
  Template Audit's 25-fetch limit is automatically the correct Pro limit; Pro needs an explicit,
  documented budget appropriate to its discovery strategy.
- Current Pro execution defaults to at most **100 fetched pages**, including a separate budget of
  **30 unique language pages**, and **240 seconds** of graph traversal, with hard ceilings of
  **500 total pages**, **500 language pages**, and **270 seconds**. The language-page budget is
  capped by the configured total-page budget. It counts unique in-scope URLs belonging to discovered
  language groups that have been attempted, including failed fetches; duplicate hreflang declarations
  do not consume additional budget. The terminal page counts toward the total-page budget and also
  counts as a language page when it belongs to a discovered language group. Sitemap discovery is
  separately bounded to **12 sitemap documents** and at most **30 seconds**, within the remaining
  overall execution time. These limits are enforced by Pro orchestration/graph traversal; they are
  not per-analyzer allowances.
- Candidate scheduling is evidence-prioritized (hreflang, declared breadcrumbs, sitemap entries,
  internal links, URL-path candidates, then canonical targets), with stable depth/URL tie-breaking.
  In-scope hreflang groups are treated as atomic budget units against both the total-page and
  language-page budgets: if the complete known group cannot fit, none of its remaining language
  variants is fetched, and every unselected URL plus the budget reason remains visible in the
  discovery report.

### 2. Page Analysis contract

Every page that Pro selects for the audit and successfully fetches must pass through the **same
standard page-analysis implementation** as pages in Full Audit and Template Audit. This includes
**every in-scope language version discovered for a page**: once a language version is found, it is
part of the audit set and receives the full standard checks, not merely hreflang/relationship
validation. A page fetched only as a bounded Discovery probe is not automatically an analyzed audit
page; if Discovery promotes it into the selected audit set—including a discovered language
version—its existing parsed/fetched data must be reused and the full standard analysis must run.

The intended shared path is the existing crawler/parser output (`ParsedPage`), adapter/context
conversion (such as `toCheckContext`), and standard checks/analysis engine (such as `runPageChecks`
and `analyzeCrawledPages`). Preserve the actual repository contracts and adapt at the orchestration
boundary rather than creating a Pro-only copy of the checks.

The standard analysis coverage includes the applicable checks already supported by the product,
including:

- HTTP/fetch outcome and response-level facts.
- Indexability, robots directives, and relevant crawl/indexing signals.
- Title, meta description, and other metadata.
- H1–H6 hierarchy and heading quality.
- Canonical URL.
- Hreflang declarations and page language.
- Structured data / Schema.org.
- Semantic HTML structure.
- Internal links and other standard on-page technical SEO checks.
- Existing scoring inputs and evidence produced by the standard checks engine.

This list describes the expected coverage; it is not permission to duplicate checks in Pro. The
shared engine remains authoritative for the exact supported check set and semantics.

Requirements:

- Do not reduce Pro page analysis to the small set of facts needed by its route graph.
- A route/discovery facts model may remain intentionally small, but it must not become the only
  input available to page analysis.
- Preserve the full parsed-page context needed by standard checks.
- Pro-specific selection must not change the meaning, severity, or scoring semantics of standard
  checks.
- Findings for an individual page should be consistent with the same page analyzed through Full
  Audit or Template Audit, subject only to explicitly documented differences in available crawl
  context.
- Report incomplete analysis honestly. A discovered candidate that was not selected, a selected page
  that was not fetched, and a selected/fetched page whose standard analysis did not complete are
  distinct states; none may be represented as fully checked. Discovery-only probe data must not be
  presented as a full page audit.

### 3. Cross-page Analysis contract

Cross-page analysis runs after (or incrementally as) the relevant page facts and standard
page-analysis results become available. It consumes the shared page results plus the graph and
evidence assembled by Discovery.

It should combine:

- The standard relationship/dependency analysis already present in the repository (for example,
  `analyzeSeoRelationshipDependencies` and other shared relationship analyzers).
- Pro-specific deeper autonomous analyzers where they provide genuinely additional cross-page
  reasoning.
- A consistent URL identity/relationship graph and normalized facts from the shared parser and
  analysis engine.

Cross-page coverage includes, where evidence permits:

- Canonical relationships and canonical-target validity.
- Hreflang reciprocity, language/locale consistency, and alternate-target validity.
- Conflicts between canonical, hreflang, indexability, robots, and language declarations.
- Parent/child and internal-link relationships.
- Template-family consistency and repeated page-level problems.
- Shared/root-cause patterns that explain multiple symptoms.
- Structural and indexability dependencies across related pages.

Do not duplicate an existing standard relationship check merely because Pro has its own graph. Reuse
the shared implementation or extract a shared implementation before adding a second copy.
Pro-specific analyzers should add depth, context, or graph-wide reasoning—not drift into different
interpretations of the same basic SEO rule.

**Evidence and uncertainty are mandatory**

- Every cross-page finding must identify the relevant source and target pages and show the concrete
  evidence that supports the conclusion.
- Distinguish at least these states where relevant: declared, candidate, verified, conflict,
  unavailable, and not observed.
- A missing target snapshot, failed fetch, blocked target, or unobserved page is not evidence that
  the target lacks a reciprocal tag or other property.
- Never report “not reciprocal”, “missing”, or “conflicting” solely because the other page was not
  fetched or its relevant facts were unavailable.
- Normalize language/locale values consistently with the shared analysis semantics. For example,
  language tags such as `uk` and `uk-UA` must not be treated as contradictory solely because their
  strings differ.
- Canonical pointing to another page can be valid. Evaluate the target's actual status and
  indexability; do not label every non-self canonical as an error. A canonical target that redirects
  instead of resolving to the expected successful terminal page is a distinct, evidence-backed
  issue.
- Explain root cause separately from symptoms when the evidence supports that distinction. If the
  cause is uncertain, label it as a hypothesis and show confidence/evidence rather than asserting it
  as fact.

### Template understanding and representative selection

Pro must be able to infer page/template families from multiple signals, not only from URL paths or
breadcrumbs.

Use meaningful page evidence such as page role, content/fact patterns, parsed structure, metadata,
structured data, and relationships. Do not use CSS class names, element IDs, or menu structure as
the sole basis for declaring a template.

- Identify likely template families and explain the evidence for grouping pages.
- Select representative URLs deliberately to cover detected page roles/templates and important
  language variants.
- Do not select an arbitrary first N URLs or silently omit important page types.
- Keep representative selection separate from page analysis: once selected and fetched, every
  representative receives the full standard Page Analysis described above.
- Include every discovered in-scope language version in the audit, not just one representative per
  template or the default language. Preserve language groups during selection and budget
  enforcement; every discovered version receives full standard page analysis and contributes to
  template and cross-page analysis.
- If the available evidence cannot confidently classify a page or template, retain an
  unknown/uncertain classification rather than inventing one.

### Unified results and reporting

Pro results should present one coherent audit, not disconnected outputs from unrelated analyzers.

The report should make it possible to distinguish:

- Discovery coverage: pages/candidates found, evidence sources, selected pages, fetch outcomes, and
  limits reached.
- Per-page standard findings: the same categories and semantics used by the other audit modes.
- Template-level findings: patterns repeated across a likely template family, with representative
  pages and supporting evidence.
- Cross-page findings: relationships, source/target URLs, concrete mismatches, verification state,
  and confidence.
- Root causes versus downstream symptoms, when supported.
- Analysis completeness: what was checked, what was not observed, what was unavailable, and why.

Do not hide standard page-level findings behind the relationship view. Pro's additional graph
analysis must augment the full page analysis, not replace it.

### Infrastructure, persistence, and execution

- Use the same compute resources, Neon database, crawler infrastructure, and shared queue/checkpoint
  mechanisms as the other audit modes.
- Persist enough state to resume discovery, fetching, page analysis, and cross-page analysis safely
  after interruption.
- Make stages idempotent where practical; avoid duplicating fetches or findings on resume.
- Centralize cancellation and resource accounting.
- Do not create separate Pro-only infrastructure, database, or scheduler unless a concrete
  limitation is demonstrated and the change is explicitly approved.

### Acceptance criteria for Pro architecture changes

A Pro implementation/change is not complete unless the relevant tests demonstrate that:

1. Every selected audit page successfully fetched by Pro—including every discovered in-scope
   language version—is passed through the shared full standard page-analysis pipeline;
   Discovery-only probe fetches are clearly distinguished and are not reported as fully analyzed
   pages.
2. Standard checks have the same semantics in Pro as in Full Audit/Template Audit for equivalent
   parsed-page input.
3. Discovery works when breadcrumbs are absent, using other available evidence where possible.
4. Candidate/declaration evidence is not confused with verified page facts.
5. Missing or unfetched targets do not produce false reciprocal/canonical/indexability findings.
6. Cross-page checks reuse shared relationship logic instead of maintaining divergent copies of
   basic SEO rules.
7. Fetch limits, host scope, cancellation, and checkpoint/resume are enforced centrally.
8. Reports expose page-level, template-level, and cross-page results with evidence and honest
   coverage/completeness.
9. Uncertain page/template classifications and root-cause hypotheses remain explicitly uncertain.

Before implementing a Pro change, identify which of the three layers it affects, which shared
contracts it consumes, and which acceptance criteria/tests protect it. If the existing code does not
satisfy this contract, first describe the gap and propose a bounded implementation plan; do not make
an unapproved architectural change.

## Local development

Requirements: Node.js 22.12+ and pnpm 10.34.10.

```bash
pnpm install
pnpm dev
```

## Validation

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm format:check
```

Database schema, repositories, and Drizzle migration tooling are implemented. CI generates the
migrations and applies them to a disposable PostgreSQL instance before running database integration
tests. The application requires `DATABASE_URL` at runtime. No production database is connected or
modified by this repository workflow; use only the dedicated SEO Site Inspector database, never an
unrelated or existing production database. Before deployment, configure `DATABASE_URL` and
`CRON_SECRET` as server-side environment variables and apply the generated migrations to that
dedicated database.

## Documentation

- [Foundation architecture](docs/architecture/foundation.md)
- [Data retention and audit cleanup policy](docs/architecture/data-retention.md)
- [Crawler security baseline](docs/security/crawler-threat-model.md)
