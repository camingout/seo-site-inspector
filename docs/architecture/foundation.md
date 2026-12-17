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

Keep dependency direction inward: the web app may compose packages; domain packages must not import from the web app.

## Runtime principles

- Crawls are resumable jobs processed in bounded batches, not one long-running HTTP request.
- Every fetched response should be parsed once and reused by all checks.
- Crawl progress and extracted facts are persisted independently from check and scoring runs.
- Checks and scores can be rerun without crawling again.
- Authentication remains disabled in the initial private version.

## Foundation quality gates

A change is ready when workspace installation, type checking, linting, tests, and production build pass in CI. Database migrations and Vercel deployment are separate later milestones.
