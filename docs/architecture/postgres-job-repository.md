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

Before implementing the production adapter, introduce a narrowly typed atomic batch-commit contract (for example, a `commitBatch` operation that accepts validated persistence commands, or a transaction-scoped batch writer supplied to the runner). Do not expose an unrestricted raw database handle to crawler code. Keep crawler domain types independent from Drizzle schema types.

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
