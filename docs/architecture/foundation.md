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
- Vercel Schedules invokes `/api/worker` every 15 minutes in `Europe/Kyiv`. The interval respects the current Hobby plan's minimum schedule interval.

## Vercel deployment prerequisites

Configure the Vercel project's Root Directory as `apps/web` and connect the intended repository and branch. Set these server-side environment variables for the Production environment:

- `DATABASE_URL`: connection string for the dedicated Neon database.
- `CRON_SECRET`: random secret of at least 16 characters; Vercel sends it as a Bearer token to the scheduled path.

Optional worker settings are `CRAWL_BATCH_SIZE` (default 25, maximum 250) and `AUDIT_FINALIZATION_LIMIT` (default 10, maximum 100). Never commit actual credentials.

## Foundation quality gates

A change is ready when workspace installation, type checking, linting, tests, database migration checks, and production build pass in CI. A successful build does not by itself prove that Vercel environment variables or the live schedule are configured; verify those after linking the Vercel project.
