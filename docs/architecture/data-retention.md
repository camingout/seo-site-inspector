# Data retention and audit cleanup policy

## Status

Approved initial product policy. This document defines the retention contract for audit persistence and must be implemented before audit history is exposed as an unbounded feature.

## Defaults

The limits are configuration-backed constants initially; they may become user/admin settings later without changing the retention semantics.

| Setting | Initial value |
| --- | ---: |
| Maximum completed reports per project/site | 5 |
| Maximum age of a completed report | 30 days |
| Retention for failed or cancelled audits | 24 hours after terminal completion |
| Retention for queued/running audits | Never delete based only on age or report-count limits |

A project represents one monitored site. The five-report cap is applied per project, not globally across all projects.

## Eligibility and ordering

1. Only audits with terminal status `completed` participate in the completed-report count and age policy.
2. A completed audit expires when `COALESCE(completed_at, created_at)` is older than 30 days. This measures retention from completion, with a safe fallback for legacy rows missing a completion timestamp.
3. After age-based expiration, retain at most the five newest remaining completed audits per project, ordered by `completed_at DESC, created_at DESC, id DESC`. Delete the older excess rows.
4. Failed and cancelled audits become eligible 24 hours after their terminal timestamp (`completed_at`, falling back to `created_at` only for legacy rows with no completion timestamp).
5. Queued and running audits are never eligible for normal retention cleanup. Regardless of the parent audit status, preserve an audit while it has a queued/running crawl session, queued/processing legacy or session job, or a leased page observation.
6. A retry is a new audit execution. Retention of the older audit must not invalidate the new audit's retry provenance; nullable retry references use the existing `ON DELETE SET NULL` behavior.

## Cleanup execution

- Run cleanup from a protected scheduled server-side job (Vercel Cron or equivalent), authenticated with `CRON_SECRET`. Never expose a public unauthenticated cleanup endpoint.
- Also run the same retention operation after a new audit has been successfully finalized, so the per-project cap is enforced promptly.
- Cleanup must be idempotent and safe to run concurrently with other cleanup invocations and audit creation/finalization.
- Select eligible audit IDs in bounded batches. Use row-level locking / `SKIP LOCKED` where appropriate, and re-check status and eligibility inside the deletion transaction.
- Delete the parent audit row and rely on verified `ON DELETE CASCADE` relationships for its crawl sessions/jobs, pages, snapshots/observations, links, findings, scores, and other audit-scoped records. Any restrictive optional references must be nulled in the same transaction before deleting their referenced rows, as already specified in the data model.
- Never truncate tables or delete by domain string alone. Scope deletion by the owning project and exact audit IDs.
- Record aggregate cleanup telemetry (run time, deleted audit count, deleted dependent-row counts where practical, failures). Do not log report payloads, page contents, credentials, or full URLs.

## Comparison and history behavior

- Comparisons use the newest previous completed audit that still exists for the same project.
- If an older audit has expired, the next retained completed audit becomes the comparison baseline. Do not synthesize missing history or compare against deleted data.
- A report that has been deleted by retention is no longer addressable; APIs must return the normal not-found response.
- Retention must not delete the current audit before its final report is persisted and marked completed.

## Concurrency and failure safety

- Finalization and cleanup must serialize per project (for example, by locking the project row) or use an equivalent transaction-safe strategy so simultaneous audits cannot exceed the cap indefinitely or delete each other's newest report.
- A cleanup failure must not fail an audit that has already completed. It should be retried by the next scheduled run.
- A failed cleanup transaction must roll back completely; never leave a partially deleted audit graph.
- Enforce supporting indexes for project/status/completion-time and terminal-status cleanup queries.
- Keep retention durations and limits centralized and test them with a controllable clock.

## Required tests

- Keep the five newest completed audits per project.
- Delete completed audits older than 30 days even when fewer than five exist.
- Apply both age and count limits together.
- Do not delete queued/running audits, including old ones or audits with active leases.
- Delete failed/cancelled audits only after 24 hours from terminal completion.
- Preserve audits belonging to another project.
- Verify all audit-scoped child records cascade and restrictive references are handled.
- Verify concurrent audit finalization and cleanup cannot remove the newest report or violate project isolation.
- Verify comparison selects the newest retained previous completed audit after pruning.
- Verify cleanup is idempotent and bounded.

## Database and deployment safety

This policy does not authorize applying migrations to the production Neon project. Generate and inspect migrations in CI and validate against disposable PostgreSQL first. Do not modify Neon production data or schema without explicit approval.
