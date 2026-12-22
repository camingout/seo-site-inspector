# SEO Site Inspector

A private, modular technical SEO auditing tool for small and medium-sized websites.

## Project status

Foundation phase. Active development takes place on `foundation/bootstrap`. The `main` branch is reserved as the stable baseline and is not updated during feature work without explicit approval.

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

Database schema, repositories, and Drizzle migration tooling are implemented. CI generates the migrations and applies them to a disposable PostgreSQL instance before running database integration tests. The application requires `DATABASE_URL` at runtime. No production database is connected or modified by this repository workflow; use only the dedicated SEO Site Inspector database, never an unrelated or existing production database. Before deployment, configure `DATABASE_URL` and `CRON_SECRET` as server-side environment variables and apply the generated migrations to that dedicated database.

## Documentation

- [Foundation architecture](docs/architecture/foundation.md)
- [Data retention and audit cleanup policy](docs/architecture/data-retention.md)
- [Crawler security baseline](docs/security/crawler-threat-model.md)
