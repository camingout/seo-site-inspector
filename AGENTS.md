# AGENTS.md — SEO Site Inspector

Modular technical SEO auditing monorepo (Next.js, TypeScript, Tailwind CSS, pnpm, Turborepo, Zod, Vitest).
Runtime: Node.js 22.12+ | Package Manager: pnpm 10.24.1

## Critical Scope Boundaries (Current Phase)
- **Git:** Target branch is `foundation/bootstrap`. Never propose changes for `main`.
- **Database:** `packages/database` is OUT OF SCOPE. Do NOT write Neon connections, Drizzle queries, or migrations.
- **Auth:** Authentication is disabled. Do NOT add auth middleware, login UI, or session checks.
- **Dependencies:** Do NOT suggest or add new npm packages unless explicitly asked.

## Monorepo Structure & Import Rules
- `apps/web` — Next.js App Router UI.
- `packages/crawler` — URL discovery, safe fetching, HTML/XML parsing.
- `packages/checks-engine` — Pure, stateless SEO and semantic checks.
- `packages/scoring-engine` — Pure health score calculations.
- `packages/report-engine` — Report generation.
- `packages/shared` — Shared TypeScript types and Zod schemas.

### Strict Rules
- Import across packages ONLY via workspace package names (e.g., `@seo-inspector/shared`), NEVER via relative paths (`../../packages/...`).
- Keep `checks-engine` and `scoring-engine` 100% pure (zero network calls, file system access, or DB imports).
- Validate all external inputs and cross-package contracts with **Zod** schemas from `packages/shared`.

## Domain & Security Requirements
- **Crawler (`packages/crawler`):** Every fetch/parse utility must enforce SSRF protection (block private/loopback IPs), max redirects, response-size limits, and safe XML parsing.
- **Explainability:** Every SEO check must return structured evidence/reasons alongside its status/score, never just a boolean.

## Code & Output Rules for ChatGPT
- **Strict TypeScript:** `any`, `@ts-ignore`, and type assertions (`as`) without validation are forbidden.
- **No Slop Comments:** Do NOT write explanatory comments or `// TODO` in code. Comments are allowed ONLY if they link to a specific URL or doc path (e.g., `// Spec: docs/security/crawler-threat-model.md`).
- **Complete Code Only:** NEVER use placeholders like `// ... rest of the code` or `// existing implementation`. Always output complete, copy-pasteable files or full functions with exact file paths at the top.
- **Testing:** Include unit tests in **Vitest** (`*.test.ts`) whenever creating or modifying logic in `packages/*`.

## Verification Checklist
Any generated code must pass:
- `pnpm typecheck`
- `pnpm lint`
- `pnpm test`
- `pnpm format:check`

## Reference Docs (Request contents if needed before coding)
- `docs/architecture/foundation.md`
- `docs/security/crawler-threat-model.md`
