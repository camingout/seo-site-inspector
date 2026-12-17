import {
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const auditModeEnum = pgEnum('audit_mode', ['sitemap_only', 'crawl_only', 'combined']);
export const auditStatusEnum = pgEnum('audit_status', [
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
]);
export const crawlJobStatusEnum = pgEnum('crawl_job_status', [
  'queued',
  'processing',
  'completed',
  'failed',
]);
export const urlSourceEnum = pgEnum('url_source', ['start_url', 'sitemap', 'internal_link']);
export const crawlStatusEnum = pgEnum('crawl_status', [
  'discovered',
  'queued',
  'processing',
  'completed',
  'skipped',
  'failed',
]);
export const linkTypeEnum = pgEnum('link_type', ['internal', 'external']);
export const checkScopeEnum = pgEnum('check_scope', ['page', 'site', 'link']);
export const severityEnum = pgEnum('check_severity', [
  'critical',
  'error',
  'warning',
  'notice',
  'recommendation',
]);
export const checkResultStatusEnum = pgEnum('check_result_status', [
  'passed',
  'failed',
  'skipped',
  'insufficient_data',
]);

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    domain: text('domain').notNull(),
    settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('projects_domain_idx').on(table.domain)],
);

export const audits = pgTable(
  'audits',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    startUrl: text('start_url').notNull(),
    mode: auditModeEnum('mode').notNull().default('combined'),
    status: auditStatusEnum('status').notNull().default('queued'),
    configuration: jsonb('configuration')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    crawlerVersion: text('crawler_version'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    errorMessage: text('error_message'),
    createdAt: createdAt(),
  },
  (table) => [
    index('audits_project_created_idx').on(table.projectId, table.createdAt),
    index('audits_status_idx').on(table.status),
  ],
);

export const crawlJobs = pgTable(
  'crawl_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id')
      .notNull()
      .references(() => audits.id, { onDelete: 'cascade' }),
    batchNumber: integer('batch_number').notNull(),
    status: crawlJobStatusEnum('status').notNull().default('queued'),
    urlsProcessed: integer('urls_processed').notNull().default(0),
    urlsFailed: integer('urls_failed').notNull().default(0),
    retryCount: integer('retry_count').notNull().default(0),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    errorMessage: text('error_message'),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('crawl_jobs_audit_batch_uidx').on(table.auditId, table.batchNumber),
    index('crawl_jobs_status_idx').on(table.status),
  ],
);

export const urls = pgTable(
  'urls',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id')
      .notNull()
      .references(() => audits.id, { onDelete: 'cascade' }),
    originalUrl: text('original_url').notNull(),
    normalizedUrl: text('normalized_url').notNull(),
    source: urlSourceEnum('source').notNull(),
    discoveredFrom: text('discovered_from'),
    depth: integer('depth').notNull().default(0),
    crawlStatus: crawlStatusEnum('crawl_status').notNull().default('discovered'),
    httpStatus: integer('http_status'),
    contentType: text('content_type'),
    redirectTarget: text('redirect_target'),
    discoveredAt: createdAt(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('urls_audit_normalized_uidx').on(table.auditId, table.normalizedUrl),
    index('urls_audit_status_idx').on(table.auditId, table.crawlStatus),
    index('urls_audit_source_idx').on(table.auditId, table.source),
  ],
);

export const pageSnapshots = pgTable(
  'page_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id')
      .notNull()
      .references(() => audits.id, { onDelete: 'cascade' }),
    urlId: uuid('url_id')
      .notNull()
      .references(() => urls.id, { onDelete: 'cascade' }),
    title: text('title'),
    metaDescription: text('meta_description'),
    canonical: text('canonical'),
    metaRobots: text('meta_robots'),
    htmlLang: text('html_lang'),
    headings: jsonb('headings').$type<unknown[]>().notNull().default([]),
    hreflang: jsonb('hreflang').$type<unknown[]>().notNull().default([]),
    openGraph: jsonb('open_graph').$type<Record<string, unknown>>().notNull().default({}),
    twitterMetadata: jsonb('twitter_metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    jsonLd: jsonb('json_ld').$type<unknown[]>().notNull().default([]),
    semanticStructure: jsonb('semantic_structure')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    images: jsonb('images').$type<unknown[]>().notNull().default([]),
    responseHeaders: jsonb('response_headers')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    extractedAt: createdAt(),
  },
  (table) => [
    uniqueIndex('page_snapshots_audit_url_uidx').on(table.auditId, table.urlId),
    index('page_snapshots_url_idx').on(table.urlId),
  ],
);

export const links = pgTable(
  'links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id')
      .notNull()
      .references(() => audits.id, { onDelete: 'cascade' }),
    sourceUrlId: uuid('source_url_id')
      .notNull()
      .references(() => urls.id, { onDelete: 'cascade' }),
    targetUrlId: uuid('target_url_id').references(() => urls.id, { onDelete: 'set null' }),
    targetUrl: text('target_url').notNull(),
    anchorText: text('anchor_text'),
    relAttributes: jsonb('rel_attributes').$type<string[]>().notNull().default([]),
    linkType: linkTypeEnum('link_type').notNull(),
    discoveredAt: createdAt(),
  },
  (table) => [
    index('links_audit_source_idx').on(table.auditId, table.sourceUrlId),
    index('links_audit_target_idx').on(table.auditId, table.targetUrlId),
    index('links_audit_type_idx').on(table.auditId, table.linkType),
  ],
);

export const checkRuns = pgTable(
  'check_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id')
      .notNull()
      .references(() => audits.id, { onDelete: 'cascade' }),
    checksVersion: text('checks_version').notNull(),
    configuration: jsonb('configuration')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: text('status').notNull().default('queued'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [index('check_runs_audit_created_idx').on(table.auditId, table.createdAt)],
);

export const checkResults = pgTable(
  'check_results',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    checkRunId: uuid('check_run_id')
      .notNull()
      .references(() => checkRuns.id, { onDelete: 'cascade' }),
    checkId: text('check_id').notNull(),
    category: text('category').notNull(),
    scope: checkScopeEnum('scope').notNull(),
    severity: severityEnum('severity').notNull(),
    status: checkResultStatusEnum('status').notNull(),
    urlId: uuid('url_id').references(() => urls.id, { onDelete: 'set null' }),
    message: text('message').notNull(),
    recommendation: text('recommendation'),
    evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull().default({}),
    affectedCount: integer('affected_count').notNull().default(0),
    checkedCount: integer('checked_count').notNull().default(0),
    confidence: doublePrecision('confidence'),
    fingerprint: text('fingerprint').notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('check_results_run_fingerprint_uidx').on(table.checkRunId, table.fingerprint),
    index('check_results_run_severity_idx').on(table.checkRunId, table.severity),
    index('check_results_url_idx').on(table.urlId),
  ],
);

export const healthScores = pgTable(
  'health_scores',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id')
      .notNull()
      .references(() => audits.id, { onDelete: 'cascade' }),
    checkRunId: uuid('check_run_id')
      .notNull()
      .references(() => checkRuns.id, { onDelete: 'cascade' }),
    scoringVersion: text('scoring_version').notNull(),
    overallScore: doublePrecision('overall_score').notNull(),
    coverage: doublePrecision('coverage').notNull(),
    criticalIssues: integer('critical_issues').notNull().default(0),
    configuration: jsonb('configuration')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    calculatedAt: createdAt(),
  },
  (table) => [index('health_scores_audit_calculated_idx').on(table.auditId, table.calculatedAt)],
);

export const moduleScores = pgTable(
  'module_scores',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    healthScoreId: uuid('health_score_id')
      .notNull()
      .references(() => healthScores.id, { onDelete: 'cascade' }),
    moduleId: text('module_id').notNull(),
    weight: doublePrecision('weight').notNull(),
    score: doublePrecision('score').notNull(),
    issuesCount: integer('issues_count').notNull().default(0),
    affectedPages: integer('affected_pages').notNull().default(0),
    status: text('status').notNull(),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  },
  (table) => [
    uniqueIndex('module_scores_health_module_uidx').on(table.healthScoreId, table.moduleId),
  ],
);
