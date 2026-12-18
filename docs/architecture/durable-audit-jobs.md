# Durable audit jobs and bounded crawl execution

## Status

Design note only. No database migration has been applied and no Neon resource has been changed.

## Current implementation boundary

- `AuditJobRunner` claims and executes one bounded job batch.
- `InMemoryAuditJobRepository` is a test/development adapter only; it is not durable or shared between workers.
- `UrlQueue.snapshot()` and the queue restore constructor provide a versioned serialization boundary.
- `runCrawl()` is currently a whole-crawl operation: it fetches robots.txt and sitemap discovery and drains the queue before returning. It is not yet a batch executor.
- Existing `crawl_jobs` rows already represent numbered crawl batches and have a unique (audit_id, batch_number) constraint.

A durable adapter alone would therefore be insufficient: the current crawler API would still perform the entire crawl in one worker invocation.

## Persistence model

Keep the existing `crawl_jobs` table as an append-only execution history: one row per batch, not one mutable row reused for every batch. Extend it with the minimum durable queue fields:

- `payload` JSONB: versioned batch state, including the URL queue snapshot and discovery state needed to resume without repeating completed fetches.
- `available_at` timestamptz: retry/eligibility time, indexed for queued-job selection.
- `lease_token` UUID, `lease_owner` text, `lease_expires_at` timestamptz: fenced worker lease; expired leases have a dedicated partial index.
- `max_attempts` integer and retain `retry_count` as attempts for this batch.
- `updated_at` timestamptz and `last_error` text.
- Enforce positive `max_attempts`, `retry_count <= max_attempts`, non-negative counters, and lease-field consistency with the `processing` status using database checks. A processing row must have a token, owner, and expiry; every other status must have all three lease fields cleared.

The row's `batch_number` is immutable. A successful non-final batch is marked completed and a new queued row is inserted with batch_number + 1 and the returned next payload. A failed attempt retries the same batch row until max_attempts is reached. This preserves an auditable history and keeps the existing unique index meaningful.

## Atomicity and concurrency

- Claim must be one atomic SQL statement: select one eligible queued row or expired processing row ordered by availability/creation, then update it to processing, increment retry_count, assign a fresh lease token/owner/expiry, and return it. Use `FOR UPDATE SKIP LOCKED` inside the selecting CTE.
- Lease renewal, batch completion, and failure must be conditional updates requiring the current row id, processing status, matching lease token, and a lease expiry later than the supplied current time.
- A stale worker must not be able to persist results or advance the queue after its lease expires. Persist batch output and complete/insert-next-batch in one database transaction, or use idempotent writes with a fencing check in the same transaction.
- A completed batch row is immutable except for explicitly documented operational metadata. The next batch insert and current batch completion must be atomic.
- Database time should be authoritative for lease comparisons in the production adapter; caller timestamps remain useful for deterministic in-memory tests.

## Batch payload and crawler boundary

Use a discriminated, versioned payload rather than serializing arbitrary runtime objects. It should include:

- payload schema version;
- crawl configuration and normalized start URL;
- initialization stage and persisted robots/sitemap discovery results;
- `UrlQueueSnapshot`;
- bounded batch limit and any deterministic continuation cursor.

Refactor crawler execution into explicit stages:

1. Initialize: validate target, fetch robots and sitemap once, seed the queue, persist discovery state.
2. Process batch: claim at most N queued URLs, fetch/parse them, persist page/link/URL results idempotently, and return the next snapshot.
3. Finalize: only after no eligible URLs remain, produce the crawl result for the analysis engine.

A resumed batch must restore the snapshot and must not refetch URLs already marked completed. Interrupted URL items in processing state may be requeued during recovery, but writes from an expired worker must be fenced.

## Failure and retry semantics

- Retry only the current batch after a transient worker failure; preserve its payload.
- Increment retry_count for each claim attempt and fail permanently at max_attempts.
- A new batch starts with retry_count = 0.
- A lease-expired job at max_attempts becomes failed and is not claimable again.
- Distinguish URL-level fetch failures (crawl data) from batch/worker failures (job execution).
- Never mark an audit completed until all crawl batches and analysis/finalization have completed.

## Verification gates

1. Add schema changes and inspect the generated SQL artifact from CI; do not apply it to Neon as part of development CI.
2. Unit-test claim races, lease expiry, fencing, retry exhaustion, immutable batch numbering, and atomic continuation.
3. Add crawler tests proving initialization is not repeated and completed URLs are not fetched again after snapshot restore.
4. Add repository integration tests against an isolated disposable PostgreSQL database before enabling production use.
5. Only then connect the worker route. Keep each invocation bounded; no full crawl in a single HTTP request.

## Explicit non-goals for this phase

- No Neon migration execution.
- No production database writes.
- No Vercel deployment.
- No merge to the default branch.
