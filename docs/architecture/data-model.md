# Data model v1.2

PostgreSQL is the persistence layer. Drizzle ORM owns the typed schema and versioned SQL migrations.

## Core entities

- `projects`: named website and project-level settings.
- `audits`: one audit execution, its mode, configuration, status, and crawler version.
- `crawl_jobs`: resumable numbered batches within an audit.
- `urls`: normalized URL inventory, crawl state, HTTP facts, redirect target, robots decision, and skip/failure reasons. Unique per audit and normalized URL.
- `url_discoveries`: one record per URL and discovery source, so a URL can be attributed to the start URL, sitemap, and internal links independently.
- `sitemap_entries`: raw locations found in each sitemap, including invalid entries and validation errors. Valid entries can be linked to the normalized URL inventory.
- `page_snapshots`: extracted page metadata and structured HTML facts. One snapshot per URL per audit.
- `links`: discovered links; internal source URLs are constrained to the same audit. External targets remain plain URLs.
- `check_runs`: independently repeatable execution of the checks engine.
- `check_results`: normalized findings, evidence, severity, confidence, counts, and a stable fingerprint; each result belongs to a check run in the same audit.
- `health_scores`: versioned overall score, coverage, applicable weight, and tested weight for a check run in the same audit.
- `module_scores`: transparent score, test status, and issue breakdown for each scoring module, including total, tested, skipped, and insufficient-data check counts. A module score is nullable when the module was not tested or is not applicable.

## Sitemap comparison

Keep raw sitemap entries even when their URL is malformed or outside the accepted scope. This allows the report to distinguish:
- Sitemap ∩ Crawl: valid sitemap URLs that were also crawled.
- Crawl − Sitemap: crawled URLs without a matching valid sitemap entry.
- Sitemap − Crawl: valid sitemap URLs not crawled.
- Invalid Sitemap URLs: entries that failed URL validation.

Do not infer that a URL is non-indexable merely because it was not discovered by internal links.

## Robots and discovery provenance

Robots evaluation is stored separately from crawl status. `robotsAllowed` is nullable until evaluated; `robotsCheckedAt` and `robotsMatchedRule` preserve the decision evidence. A skipped URL can also retain a human-readable `skipReason`.

A URL may have several discovery sources. `url_discoveries` stores those independently; `links` retains individual referring-page evidence.

## Persistence rules

- Deleting a project cascades through its audits and audit data.
- Deleting an audit cascades through crawl jobs, URLs, sitemap entries, discoveries, snapshots, links, checks, and scores.
- Deleting a URL removes its source discoveries and page snapshot. Before deleting a URL, the application must set optional target references in `links`, `check_results`, and `sitemap_entries` to `NULL` in the same transaction; restrictive composite foreign keys preserve evidence and prevent cross-audit references.
- Raw HTML is not stored by default. Store extracted structured facts only.
- JSONB is reserved for extracted structures and versioned configuration; queryable identity and status fields remain relational columns.
- Check and scoring versions are stored with every run so old results remain interpretable.
- Re-running checks or scoring does not require another crawl.

## Audit retention

The approved retention limits, eligibility rules, concurrency requirements, cleanup schedule, and comparison behavior are defined in [Data retention and audit cleanup policy](data-retention.md). Retention must delete a complete audit graph transactionally and must never remove queued or running work.

## Integrity and validation

- Composite foreign keys ensure page snapshots, URL discoveries, link sources, check results, and health scores do not cross audit boundaries where their relationship is mandatory.
- Database checks constrain non-null score and coverage values to 0–100, confidence to 0–1, and counters/depth to nonnegative values.
- Scoring persistence supports `partially_tested` modules and nullable scores; coverage stores both applicable and tested weight so the reported ratio remains auditable. Module-level check counters are stored as typed columns, with database constraints preventing negative or out-of-range counts and weights.
- Check-run and module-score statuses use enums to prevent inconsistent status strings.
- Optional target references (`links.target_url_id`, `check_results.url_id`, and `sitemap_entries.url_id`) use nullable composite foreign keys scoped to the audit. These references intentionally restrict deletion while populated; application deletion paths must null them before deleting the URL, preserving the evidence row and audit boundary.

## Migration safety

Generate migrations from the checked-in Drizzle schema, review the SQL, then apply them only to the dedicated `seo-site-inspector` Neon project. Never point this package at an existing Instructor Pro database.
