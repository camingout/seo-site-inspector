# PostgreSQL audit job repository

## Status

Architecture decision for the first durable job adapter. This document does not connect to Neon, apply migrations, or enable a worker route.

## Driver decision

Keep the existing HTTP database client for ordinary single-statement reads and writes. Add a separate transaction-capable client for the job repository:

- Use `@neondatabase/serverless` `Pool` with Drizzle's `drizzle-orm/neon-serverless` adapter.
- The existing `neon()` + `drizzle-orm/neon-http` client remains unchanged; HTTP is appropriate for one-shot queries but does not provide an interactive session across dependent statements.
- The job repository must use a real PostgreSQL transaction for lease-fenced state transitions and continuation creation.
- Keep the pool/client injectable. The repository must not create a hidden global connection or read environment variables itself.
- The owner of the pool is responsible for closing it at the end of its worker/request lifecycle. Do not assume Edge Runtime WebSocket connections can be reused across requests.
- The application currently targets Node.js 22.12 or later, where the WebSocket global is available. If a supported runtime lacks it, configure an explicit WebSocket implementation rather than relying on an undeclared global.

Why not use HTTP `sql.transaction()`? It supports a fixed set of independent statements in a non-interactive transaction. The job transition needs to read/lock a lease-owned row, validate it, persist the batch's durable effects, complete that row, and optionally insert its continuation based on the locked row. That is an interactive transaction.

## Repository boundary

Implement `PostgresAuditJobRepository<Payload>` in the audit-orchestrator package (or a narrowly scoped database adapter package if dependency direction requires it). It implements the existing `AuditJobRepository` contract and receives a transaction-capable Drizzle database in its constructor.

The adapter is responsible for:

- Mapping database `retry_count` to domain `attempts`.
- Mapping JSONB payloads without silently accepting malformed payloads.
- Converting database timestamps to stable ISO strings.
- Translating PostgreSQL uniqueness violations for `(audit_id, batch_number)` into a domain-level duplicate-batch error while preserving the original cause.
- Returning `null` from `claimNext` only when no eligible job exists.
- Throwing a specific lease-lost error when a guarded mutation affects no row.

The adapter must not own crawl execution, HTTP requests, URL parsing, or audit scoring.

## Atomic SQL operations

### Enqueue

Insert batch 1 with status `queued`, retry count 0, and no lease fields. Let the unique index `crawl_jobs_audit_batch_uidx` enforce one initial batch per audit. Do not pre-check and then insert; that would race.

### Claim

Use one statement with a candidate CTE:

1. Select one row that is either queued and available, or processing with an expired lease and remaining attempts.
2. Order deterministically by `available_at`, `created_at`, and `id`.
3. Lock with `FOR UPDATE SKIP LOCKED`.
4. Update the selected row to processing, increment retry_count, assign a new UUID lease token, owner, and expiry using database time.
5. Return the updated row.

Expired processing rows already at their attempt limit must be transitioned to failed and have lease fields cleared; they must not be selected repeatedly. The implementation must ensure this cleanup cannot race with a concurrent claimant.

### Renew lease

Perform one conditional update requiring all of:

- matching job id;
- status = processing;
- matching lease token and owner;
- lease expiry strictly later than database `now()`.

Set expiry from database time plus the validated lease duration. Zero updated rows means the worker has lost its lease.

### Complete batch

Run in one interactive transaction:

1. Lock the job row by id using `FOR UPDATE`.
2. Validate processing status, matching lease token, and unexpired lease against database time.
3. Persist all durable outputs produced by this batch in the same transaction. Any write path must be covered by this lease fence; a stale worker must not write page, URL, link, or queue state before discovering that its lease expired.
4. Mark the current row completed and clear all lease fields.
5. If final, return the completed row.
6. Otherwise insert the next queued row with the same audit id, batch number + 1, retry count 0, returned payload, and a new job id.
7. Commit. If any step fails, roll back both the completion and continuation insert.

Do not mutate completed batch payloads or batch numbers. The unique index remains the final defense against duplicate continuation rows.

### Fail

Use a conditional update fenced by job id, processing status, token, owner, and unexpired lease. Incrementing attempts happens at claim time. If retry_count reached max_attempts, set failed; otherwise set queued and apply retry time. Always clear lease fields. A stale worker cannot fail a lease that has already been reclaimed.

### Read

Read by id and map the database row into the domain type. Reads do not grant authority to mutate; every mutation must independently validate its lease.

## Important contract gap to resolve before implementation

The current `completeBatch()` input contains only the job transition and next payload. It has no explicit batch-output parameter or transaction callback. If URL/page/link writes are performed outside the repository, the current interface cannot guarantee that those writes are fenced by the same transaction as batch completion.

The in-memory contract now carries a generic, serializable `Output` envelope through `enqueue.initialOutput` and `completeBatch.output`. `AuditJobRunner` forwards the handler's output only after the repository has validated the lease; the in-memory adapter clones the envelope before mutating state and retains each committed envelope for tests. This establishes the domain boundary without exposing Drizzle types. The production adapter must persist the initial envelope with batch 1 and each later envelope in the same transaction as its lease-fenced completion and continuation insert. Keep crawler domain types independent from Drizzle schema types.

## Verification gates

1. Unit tests for row mapping, SQL parameterization, lease-lost behavior, and uniqueness error translation.
2. Integration tests against an isolated disposable PostgreSQL database, not the user's existing Neon project.
3. Concurrency tests with multiple repository instances claiming simultaneously; exactly one worker may own a lease.
4. Failure-injection tests proving that batch output, completion, and continuation all roll back together.
5. Stale-worker tests proving no output can be committed after lease expiry or reclamation.
6. Run all CI checks and inspect generated migration SQL. Do not apply the migration to Neon during this development stage.

## Explicit non-goals

- No Neon project/resource inspection or mutation.
- No production database connection.
- No migration execution.
- No worker route, Vercel deployment, or merge to the default branch.


## Crawl batch persistence contract

The current crawler output is resumable but is not yet a safe persistence delta:

- `CrawlBatchResult.state.pages` contains the complete page history accumulated so far, not only pages processed by the current batch.
- `CrawlBatchResult.state.queueSnapshot` is a full queue snapshot. It includes existing items whose status changed and existing URLs that gained an additional discovery source.
- `UrlQueueItem.sources` carries multiple discovery sources for one normalized URL. Persisting only the latest source or treating the whole snapshot as new rows would lose attribution or create unnecessary writes.

Therefore the PostgreSQL adapter must not persist `state.pages` or the full queue snapshot as if either were a batch delta.

### Required crawler boundary change

Before adding the adapter, extend the crawler's batch result with explicit, deterministic deltas:

- `processedPages`: only the page results produced during this invocation of `processCrawlBatch`.
- `changedQueueItems`: queue items whose persisted fields changed during this invocation, including newly discovered URLs, status transitions, and depth changes.
- `newDiscoverySources`: only the newly observed (normalized URL, source) pairs. Existing sources must not be reinserted.
- Keep `state.pages` and `state.queueSnapshot` as the resumable continuation state; they remain part of the next job payload and are not the persistence delta.

The delta must be computed from the input and output queue snapshots or tracked explicitly by the queue. It must be stable and idempotent. It must preserve every discovery source independently.

### Typed persistence envelope

The orchestrator should pass a serializable, domain-level persistence envelope into `completeBatch`, alongside the next payload:

- batch page results;
- changed URL state;
- new URL discovery-source records;
- link observations derived from the processed pages;
- any initialization-only robots and sitemap observations, persisted with the initial queued batch.

These are domain inputs, not Drizzle rows. The database adapter owns ID resolution, URL upserts, cross-audit validation, and mapping to `urls`, `url_discoveries`, `page_snapshots`, `links`, and `sitemap_entries`. It must not expose a raw Drizzle transaction to crawler code.

The initial enqueue operation also needs an atomic persistence envelope for robots/sitemap initialization and seed discoveries. Otherwise a crash between initialization persistence and the first job insert can leave an audit with partial state.

### Transaction and retry semantics

- `completeBatch` locks and validates the active lease before applying any persistence envelope.
- All envelope writes, current-batch completion, and continuation insertion commit in one transaction.
- A lease mismatch or expiry rejects the whole transaction before any durable crawl output is written.
- Unique constraints and upserts make replay safe, but must not hide conflicting data from a different audit.
- The in-memory adapter should retain enough persisted-output state in tests to verify that a failed lease or injected transaction failure produces no partial writes.

This contract is a prerequisite for the durable adapter, not a reason to widen the current repository interface with an untyped callback or unrestricted database handle.

### Link evidence identity and audit isolation

The parsed link array preserves DOM traversal order and can contain repeated, byte-for-byte identical links on one page. A uniqueness key based on target URL or anchor text would incorrectly collapse legitimate occurrences. The persistence adapter must write the zero-based array position as `occurrenceIndex`; the database key is therefore `(audit_id, source_url_id, occurrence_index)`. The row also retains parsed `href`, link kind, target, hreflang, resource type, rel values, and nullable internal/external classification so persistence does not discard parser evidence.

The `links.target_url_id` and `sitemap_entries.url_id` relationships are composite audit-scoped foreign keys to `urls(audit_id, id)`. This prevents a persistence bug from associating a URL belonging to another audit. Cascading deletion is safe because both child records are evidence owned by the same audit.

### Check-result URL isolation

Page-scoped check results use the same audit-scoped URL relationship as crawl evidence. Their optional `url_id` must not be able to point to a URL from another audit. The composite foreign key uses the nullable URL column (so site-level results may omit it) and leaves deletion restrictive: individual URL deletion must not silently erase or detach a result, while deleting the owning audit still removes its result set through the check-run/audit ownership chain.
