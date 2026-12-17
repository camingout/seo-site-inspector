# SEO Site Inspector

A private, modular SEO auditing tool for small and medium-sized websites.

## Project status

Early foundation phase. The repository bootstrap commit exists only to establish the default branch. Active development takes place on `foundation/bootstrap`; changes are not merged into `main` until explicitly approved.

## Product principles

- Complement Screaming Frog rather than replace it.
- Separate crawling, checks, scoring, and reporting into independent packages.
- Persist crawl progress so audits can run in resumable batches.
- Make every check and score explainable.
- Apply strict SSRF, redirect, DNS, response-size, and XML parsing protections.
- Keep authentication disabled in the initial private single-user version.

## Planned stack

- Next.js, TypeScript, Tailwind CSS
- pnpm workspaces and Turborepo
- Neon PostgreSQL and Drizzle ORM
- Zod and Vitest
- Vercel deployment after repository validation

## Planned workspace

- `apps/web` — web application
- `packages/crawler` — URL discovery, fetching, parsing
- `packages/checks-engine` — SEO and semantic checks
- `packages/scoring-engine` — transparent health scoring
- `packages/database` — schema, migrations, repositories
- `packages/shared` — shared types and contracts
- `packages/report-engine` — report generation
- `docs/` — architecture and specifications
- `tests/` — fixtures and integration tests

See the project specifications and architecture documentation as they are added on the development branch.
