# AGENTS.md — SEO Site Inspector

Modular technical SEO auditing monorepo (Next.js, TypeScript, Tailwind CSS, pnpm, Turborepo, Zod, Vitest).
Runtime: Node.js 22.12+ | Package Manager: pnpm 10.34.10

## Environment & Phase Constraints
- **Git:** Active branch is `foundation/bootstrap`. Never prepare commits, PRs, or instructions targeting `main`.
- **Database (Neon / Drizzle):** OUT OF SCOPE for this phase. Do NOT write Neon connection strings, Drizzle schemas, migrations, or DB client imports.
- **Deployment (Vercel):** Keep code serverless-compatible (no local filesystem writes for state; respect Vercel function timeouts).
- **Auth:** Disabled. Do NOT add auth middleware, login routes, or session checks.
- **Dependencies:** Do NOT add new npm packages unless explicitly approved.

## Monorepo Architecture & Boundaries
- `apps/web` — Next.js App Router UI.
- `packages/crawler` — URL discovery, safe fetching, HTML/XML parsing.
- `packages/checks-engine` — Pure, stateless SEO and semantic checks.
- `packages/scoring-engine` — Pure health score calculations.
- `packages/report-engine` — Report generation.
- `packages/shared` — Shared TypeScript types and Zod schemas.

### Strict Import & Purity Rules
- Import across packages ONLY via workspace package names (e.g., `@seo-inspector/shared`), NEVER via relative paths (`../../packages/...`).
- Keep `checks-engine` and `scoring-engine` 100% pure (zero network calls, FS access, or DB imports).
- Validate all external inputs and cross-package contracts with **Zod** schemas defined in `packages/shared`.

## Security & Domain Standards
- **Crawler (`packages/crawler`):** Every fetch/parse utility must enforce SSRF protection (block private/loopback IPs), max redirect limits, response-size caps, and safe XML parsing.
- **Explainability:** Every SEO check must return structured evidence/reasons alongside its status/score, never just a boolean.

## Web-Chat Output Rules (Critical)
- **No Truncation:** NEVER use `// ... existing code`, `// rest of implementation`, or similar placeholders. Always output complete, copy-pasteable files.
- **Explicit File Paths:** Start every code block with its exact repository path (e.g., `// packages/crawler/src/fetcher.ts`).
- **Strict TypeScript:** `any`, `@ts-ignore`, and unvalidated `as` type assertions are forbidden.
- **Zero Slop Comments:** Do NOT write explanatory comments or `// TODO` in code. Comments are allowed ONLY if they link to a URL or repo doc (e.g., `// Spec: docs/security/crawler-threat-model.md`).
- **Vitest Included:** Whenever creating or changing logic in `packages/*`, provide the corresponding `*.test.ts` file.
- **Ask Before Guessing:** If you need the exact contents of `package.json`, `foundation.md`, or an existing file to ensure types match, ask me to paste it before writing code.

## Verification Checklist
All generated code must pass local checks before pushing to Git:
- `pnpm typecheck`
- `pnpm lint`
- `pnpm test`
- `pnpm format:check`
