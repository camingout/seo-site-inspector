# Database migrations

The Neon database already contains the original 19-table schema represented by `src/schema.ts`. The Pro reverse-route feature is an additive change represented by `src/pro-route-schema.ts`.

## Migration policy

- Treat the existing `src/schema.ts` objects as the installed baseline. Do not regenerate or apply a full initial migration to an existing Neon database.
- Keep production migrations additive and SQL-first in `drizzle/`.
- Every new migration must add one SQL file and one matching entry in `drizzle/meta/_journal.json`. Keep the journal indices sequential and the tags identical to the SQL filenames without the `.sql` suffix.
- Use `pnpm --filter @seo-inspector/database db:migrate` to apply the checked-in migration sequence.
- Do not restore a generic `db:generate` command until a reviewed Drizzle baseline snapshot has been established for the installed database. Generating without that baseline can recreate all existing tables and enums.

## CI baseline test

CI creates an ephemeral PostgreSQL database, generates the existing baseline from `src/schema.ts` into the temporary `drizzle-baseline/` directory, and applies it. It then applies the checked-in additive migration from `drizzle/`, with a pre-existing project row seeded before migration to verify that existing data survives.

The generated baseline is a test fixture only. It is not a production migration and is not committed or applied to Neon.

## Production safety

Before applying a migration to Neon:

1. Review the exact SQL diff and confirm it is additive.
2. Confirm the target project, branch, and database.
3. Take or verify an available recovery point.
4. Apply only after explicit approval.

The current Pro migration creates only `pro_route_analysis_status` and `pro_route_analyses`, with its indexes, foreign key, and check constraints. It does not alter the existing 19 tables.
