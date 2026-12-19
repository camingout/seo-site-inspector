# Foundation architecture

## Workspace boundaries

The repository is a pnpm workspace orchestrated by Turborepo.

- `apps/web`: Next.js presentation layer and server-side application entry points.
- `packages/shared`: shared Zod schemas, types, and contracts. It must not depend on application packages.
- `packages/crawler`: URL discovery, normalization, queueing, fetching, and parsing. It gathers facts and contains no SEO verdicts.
- `packages/checks-engine`: deterministic checks over stored crawl data. It does not fetch URLs.
- `packages/scoring-engine`: transparent health-score calculation from normalized check results. It does not inspect HTML.
- `packages/database`: Drizzle schema, migrations, and persistence adapters.
- `packages/report-engine`: aggregation and report formatting.
- `packages/audit-orchestrator`: durable crawl-job orchestration and audit finalization.

Keep dependency direction inward: the web app may compose packages; domain packages must not import from the web app.

## Runtime principles

- Crawls are resumable jobs processed in bounded batches, not one long-running HTTP request.
- Every fetched response should be parsed once and reused by all checks.
- Crawl progress and extracted facts are persisted independently from check and scoring runs.
- Checks and scores can be rerun without crawling again.
- The worker endpoint is protected by `CRON_SECRET`; no public user registration or authentication flow is enabled in the initial private version.
- `POST /api/audits` creates/reuses a project for the target hostname, creates the durable audit job, and immediately executes one bounded batch. It accepts same-origin browser requests only.
- `GET /api/audits/:auditId` returns the audit state plus live aggregate counts for URL statuses, crawl batches, sitemap entries, and report availability. It reads normalized persistence tables on each request; it does not expose raw crawl output or internal error details.
- Vercel Schedules invokes `/api/worker` every 15 minutes in `Europe/Kyiv`. The scheduled worker is the recovery mechanism for queued jobs that remain after an immediate execution or a transient failure.

## Access protection

The same-origin check on `POST /api/audits` is a CSRF guard, not authentication. Before exposing a production deployment, enable Vercel Deployment Protection (or add an application authentication layer). Do not treat the worker's `CRON_SECRET` as a browser-facing access token.

## Vercel deployment prerequisites

Configure the Vercel project's Root Directory as `apps/web` and connect the intended repository and branch. Set these server-side environment variables for the Production environment:

- `DATABASE_URL`: connection string for the dedicated Neon database.
- `CRON_SECRET`: random secret of at least 16 characters; Vercel sends it as a Bearer token to the scheduled path.

Optional worker settings are `CRAWL_BATCH_SIZE` (default 25, maximum 250) and `AUDIT_FINALIZATION_LIMIT` (default 10, maximum 100). Never commit actual credentials.

## Foundation quality gates

A change is ready when workspace installation, type checking, linting, tests, database migration checks, and production build pass in CI. A successful build does not by itself prove that Vercel environment variables or the live schedule are configured; verify those after linking the Vercel project.

## Persisted audit report API

- `GET /api/audits/{auditId}/report` returns the persisted report summary, health score, severity group counts, and one bounded page of findings.
- Findings are paginated with `page` (default 1) and `pageSize` (default 20, maximum 100).
- An optional `severity` filter accepts `critical`, `error`, `warning`, `notice`, or `recommendation`.
- Each finding exposes at most five affected URLs in the list response; the full evidence payload is not returned by this endpoint.
- The endpoint responds with `409` while a report is not yet available, `404` for an unknown audit or an audit that ended without a report, and `400` for invalid query parameters.

## Audit history

- `GET /api/audits/history` returns the newest audits first, including status, timestamps, URL progress counts, and whether a report is available.
- History is paginated with `page` (default 1) and `pageSize` (default 20, maximum 50).
- The web workspace loads recent history on entry and lets the operator reopen an earlier audit and its persisted report after a page reload.
- This initial private workspace has no per-user ownership model. Keep the deployment access-protected; do not expose the history endpoint publicly until authentication and project-level authorization are implemented.

## URL inventory API

`GET /api/audits/{auditId}/urls` returns a bounded page of the audit URL inventory. Query parameters are `page` (default 1), `pageSize` (default 25, maximum 100), `status` (optional crawl status), and `q` (optional URL substring, maximum 500 characters). The response includes persisted HTTP/robots/crawl facts, available page metadata, heading count, and failed check-result counts grouped by severity. The endpoint does not expose raw response headers, extracted JSON-LD, or check evidence in the list response. Invalid filters return 400; unknown audits return 404.


## URL-level issue details API

- `GET /api/audits/{auditId}/urls/{urlId}/issues` returns failed check results linked to the requested URL, using only the latest completed check run for that audit.
- The URL must belong to the requested audit; cross-audit or unknown URL IDs return 404. Invalid audit/URL IDs and pagination parameters return 400.
- Results are ordered by severity and check ID, with `page` (default 1) and `pageSize` (default 50, maximum 100).
- An optional `severity` filter accepts `critical`, `error`, `warning`, `notice`, or `recommendation`; invalid values return 400.
- The response includes check ID, category, scope, severity, message, recommendation, and bounded evidence. Evidence larger than 8 KiB is represented by a truncated preview.
- When no completed check run exists, the endpoint returns an empty issue list and `checkRun: null`.
- The URL inventory loads issue details on demand when an operator expands a URL row; evidence is collapsed by default.
- Operators can filter URL-level issues by severity and navigate paginated result sets without loading the full issue list at once.
