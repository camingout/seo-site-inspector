# Provisional Express Audit — architecture decision

Status: implemented in the foundation branch; CI-validated  
Scope: Full Audit lifecycle; no production database or deployment changes

## Context

The foundation branch now implements independent durable Express and Full Audit crawl sessions. Each session owns its queue, progress, scope, and completion state. Session pages reference audit-scoped immutable page observations through a composite foreign key; a unique observation cache key and lease fencing coordinate compatible concurrent fetches without holding database transactions open during network I/O.

Express uses a bounded homepage-plus-direct-links scope (maximum 25 URLs, depth 1) and persists a provisional report independently from the final Full Audit report. Full Audit remains authoritative and uses its own sitemap-first crawl scope (maximum 500 URLs). The parent audit lifecycle exposes the provisional result while Full Audit is running, retains it if Full Audit fails, and never allows a late Express result to downgrade a final report.

The original design below records the architectural decisions and invariants implemented in the foundation branch. It is not a statement that the UI/product work described in the separate Intelligent Express Audit issue is complete.

## Decision

Do not implement Express as a second independent crawl job sequence against the existing audit-wide projection tables.

Introduce an explicit **crawl session** abstraction, then make fetched page facts reusable across sessions belonging to one audit. Express and Full Audit own separate queues, progress, scope, and completion states, but they share a page-fetch cache and immutable page observations.

The audit remains the user-facing parent record. It owns:
- one optional Express session and its provisional report;
- one Full Audit session and its final report;
- one shared page-observation store keyed by audit + normalized requested URL + fetch-policy fingerprint.

The Full Audit remains authoritative. Express results never replace final check runs, health scores, or the final report.

## Lifecycle

1. The existing blocking domain-version preflight remains first. No session or crawl starts until it passes.
2. Initialize the Full Audit discovery context (robots/sitemap) and independently derive the Express seed set from the homepage: homepage plus at most 24 unique in-scope links in document order; no child-page link expansion.
3. Persist both session definitions and bounded work queues. Express is prioritized so its result can be shown early; Full Audit work can proceed after or interleaved with it, subject to the shared fetch coordinator.
4. A page fetch is coordinated by a unique cache key and a short-lived lease. One worker owns a cache miss; concurrent consumers wait/retry and then reuse the persisted observation. A lease expiry permits recovery after worker termination. Never hold a database transaction open during network I/O.
5. Persist the HTTP outcome and parsed facts once. Each session separately records whether/how it consumed that observation and its own queue status/depth/discovery provenance. A session-specific robots decision remains separate because policy/context can differ.
6. When the Express queue is terminal, analyze only its session view and persist an immutable provisional report with `kind=provisional_express`, generation timestamp, scope explanation, and explicit partial-coverage metadata. Do not write final `check_runs`, `health_scores`, or the unique final `audit_reports` row.
7. The report API returns both lifecycle state and the best available report. The UI labels the Express result as preliminary and clearly states that Full Audit continues.
8. When Full Audit completes, analyze its own complete session view and atomically persist the final report. The final report becomes primary; the provisional record remains available as history/evidence but is no longer presented as the current result.
9. If Full Audit fails after Express has completed, retain and return the provisional report with an explicit failed-full-audit state. Never present it as a completed Full Audit or imply full-site coverage.
10. If Express fails, Full Audit continues. If Full Audit completes before Express, the final report is authoritative and a late Express result must not downgrade it.

## Persistence model (target)

Prefer normalized session records over adding more mode-specific columns to `audits`:

- `audit_crawl_sessions`: `id`, `audit_id`, `kind` (`express` | `full`), lifecycle status, scope/configuration JSON, progress counters, timestamps, error; unique `(audit_id, kind)`.
- `crawl_session_jobs`: session-scoped batch number, payload/output, retry/lease state; unique `(session_id, batch_number)`. Migrate existing `crawl_jobs` data as the Full session or provide a compatibility adapter before switching readers.
- `page_observations` (already present): audit-scoped normalized requested URL, fetch-policy fingerprint, lease state, persisted parsed response facts, and fetch timestamps. Session pages reference observations through a composite audit+cache-key foreign key, preventing cross-audit reuse. Do not persist raw HTML unless a measured requirement justifies its storage cost.
- `crawl_session_pages`: session ID, observation ID, requested URL, depth, queue status, discovery sources and session-specific robots decision; unique `(session_id, normalized_url)`.
- `audit_provisional_reports`: audit ID, session ID, schema version, report JSON, generated timestamp; unique `(audit_id, session_id)`.

The final report remains in `audit_reports` and is written only by Full Audit finalization. Keep check runs and score records session-independent only for the final Full Audit until product requirements explicitly call for historical provisional scoring.

The cache key must include every request property that can change the response (at minimum normalized requested URL, user-agent, redirect policy/version, and relevant fetch configuration). Do not share an observation across incompatible policies. A cached result must preserve redirect chain and final URL so redirect-target deduplication remains correct.

## Concurrency and recovery invariants

- A unique cache-key row plus lease/fencing token prevents two workers from fetching the same cache miss concurrently.
- Network requests happen outside DB transactions; claim and completion are short transactions.
- A stale lease can be reclaimed. Completion must compare the current lease token.
- Session job completion, observation persistence, and session-page membership updates commit atomically.
- Retrying a batch is idempotent. A repeated completion cannot duplicate session membership, links, or report rows.
- One session failing must not mark the parent audit failed while another required session can still progress.
- Parent audit status becomes completed only after Full session finalization; failed only when Full session is terminally failed. Express status is reported separately.
- Shared observation is immutable. If a deliberate refetch is needed, use a new observation version/key rather than overwriting facts already consumed by a session.
- Respect existing crawl bounds: Express <=25 URLs, Full <=500 URLs, bounded batch sizes, network timeouts, byte budgets, redirect limits, robots rules, SSRF protections.

## API/UI contract

The audit status response should expose:
- parent Full Audit status and progress;
- Express session status and progress;
- `provisionalReportAvailable`;
- `finalReportAvailable`;
- `primaryReportKind` (`provisional_express` or `final_full`).

The report endpoint should support explicit report kind or return a stable envelope with `primary`, `provisional`, and lifecycle state. Existing clients must continue to work during migration: completed audits continue returning the same final report shape.

The UI must distinguish:
- "Попередній результат Express Audit — повний аудит триває";
- "Повний аудит завершено";
- "Повний аудит не завершився; доступний попередній результат Express Audit".

Never display a provisional Health Score as the final site Health Score. Label its coverage and limitations next to the score.

## Delivery sequence

1. Add pure domain types/state-machine tests for parent/session transitions and report precedence. No schema change.
2. Add the observation-cache contract and tests for cache-key determinism, lease fencing, duplicate consumers, retry recovery, redirect reuse, and policy mismatch.
3. Add Drizzle schema + generated migration for session/observation/provisional-report tables. Validate only against disposable PostgreSQL in CI.
4. Implement session-scoped job repository/worker while retaining the current Full Audit adapter. Add migration/backfill or compatibility logic for existing audits.
5. Implement shared observation coordination and update crawler integration. Verify one HTTP fetch for overlapping Express/Full URLs.
6. Implement provisional analysis/persistence and API contract.
7. Implement UI lifecycle states and failure retention.
8. Add end-to-end PostgreSQL tests covering parallel/interleaved work, worker crash, expired lease, Express failure, Full failure, finalization race, idempotent retries, and report precedence.
9. Run the complete CI matrix. Do not connect production Neon or deploy to Vercel as part of this work.

## Acceptance criteria

- Express always uses homepage + at most 24 unique direct in-scope links, never grandchildren.
- Full Audit remains sitemap-first and independently reaches its own <=500 URL scope.
- An overlapping URL is fetched once per compatible cache key, even with concurrent workers.
- Express provisional report appears before Full Audit completion when Express completes first.
- Final Full report replaces the provisional as primary without losing the provisional record.
- Full Audit failure leaves the provisional report accessible and explicitly marked preliminary.
- Express failure does not block or downgrade Full Audit.
- A late provisional result cannot overwrite or downgrade a final report.
- Existing completed-audit report API behavior remains compatible.
- No production Neon/Vercel mutation is required for CI or implementation validation.
