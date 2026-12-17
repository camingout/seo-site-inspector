# Data model v1.1

PostgreSQL is the persistence layer. Drizzle ORM owns the typed schema and versioned SQL migrations.

## Core entities

- `projects`: named website and project-level settings.
- `audits`: one audit execution, its mode, configuration, status, and crawler version.
- `crawl_jobs`: resumable numbered batches within an audit.
- `urls`: normalized URL inventory, discovery source, crawl state, HTTP facts, and redirect target. Unique per audit and normalized URL.
- `page_snapshots`: extracted page metadata and structured HTML facts. One snapshot per URL per audit.
- `links`: discovered links; internal targets may point to a crawled URL record, external targets remain plain URLs.
- `check_runs`: independently repeatable execution of the checks engine.
- `check_results`: normalized findings, evidence, severity, confidence, counts, and a stable fingerprint.
- `health_scores`: versioned overall score and coverage for a check run.
- `module_scores`: transparent score and issue breakdown for each scoring module.

## Persistence rules

- Deleting a project cascades through its audits and audit data.
- Deleting an audit cascades through crawl jobs, URLs, snapshots, links, checks, and scores.
- Deleting a URL preserves link evidence where possible by nulling optional target references; source links are removed with their source URL.
- Raw HTML is not stored by default. Store extracted structured facts only.
- JSONB is reserved for extracted structures and versioned configuration; queryable identity and status fields remain relational columns.
- Check and scoring versions are stored with every run so old results remain interpretable.
- Re-running checks or scoring does not require another crawl.

## Migration safety

Generate migrations from the checked-in Drizzle schema, review the SQL, then apply them only to the dedicated `seo-site-inspector` Neon project. Never point this package at an existing Instructor Pro database.
