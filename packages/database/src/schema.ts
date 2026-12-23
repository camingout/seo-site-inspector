import {
  boolean,
  check,
  doublePrecision,
  foreignKey,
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
import { sql } from 'drizzle-orm';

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
export const crawlSessionKindEnum = pgEnum('crawl_session_kind', ['express', 'full']);
export const crawlSessionStatusEnum = pgEnum('crawl_session_status', [
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
]);
export const urlSourceEnum = pgEnum('url_source', ['start_url', 'sitemap', 'internal_link', 'structured_data_relationship']);
export const sitemapEntryStatusEnum = pgEnum('sitemap_entry_status', [
  'valid',
  'invalid',
  'not_checked',
]);
export const crawlStatusEnum = pgEnum('crawl_status', [
  'discovered',
  'queued',
  'processing',
  'completed',
  'skipped',
  'failed',
]);
export const linkTypeEnum = pgEnum('link_type', ['internal', 'external', 'unknown']);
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
export const checkRunStatusEnum = pgEnum('check_run_status', [
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
]);
export const moduleScoreStatusEnum = pgEnum('module_score_status', [
  'passed',
  'issues_found',
  'partially_tested',
  'not_applicable',
  'not_tested',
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
    finalizationAttemptedAt: timestamp('finalization_attempted_at', { withTimezone: true }),
    initializationAttemptedAt: timestamp('initialization_attempted_at', { withTimezone: true }),
    retryOfAuditId: uuid('retry_of_audit_id'),
    errorMessage: text('error_message'),
    createdAt: createdAt(),
  },
  (table) => [
    index('audits_project_created_idx').on(table.projectId, table.createdAt),
    index('audits_project_retention_idx').on(table.projectId, table.status, table.completedAt, table.createdAt),
    index('audits_status_idx').on(table.status),
    index('audits_initialization_recovery_idx')
      .on(table.initializationAttemptedAt, table.createdAt, table.id)
      .where(sql`${table.status} = 'queued'`),
    uniqueIndex('audits_retry_of_uidx').on(table.retryOfAuditId),
    foreignKey({
      name: 'audits_retry_of_fk',
      columns: [table.retryOfAuditId],
      foreignColumns: [table.id],
    }).onDelete('set null'),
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
    maxAttempts: integer('max_attempts').notNull().default(3),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    output: jsonb('output').$type<unknown[]>().notNull().default([]),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
    leaseToken: uuid('lease_token'),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    lastError: text('last_error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    errorMessage: text('error_message'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('crawl_jobs_audit_batch_uidx').on(table.auditId, table.batchNumber),
    index('crawl_jobs_status_idx').on(table.status),
    index('crawl_jobs_queued_claim_idx')
      .on(table.availableAt, table.createdAt)
      .where(sql`${table.status} = 'queued'`),
    index('crawl_jobs_expired_lease_idx')
      .on(table.leaseExpiresAt)
      .where(sql`${table.status} = 'processing'`),
    check('crawl_jobs_batch_number_positive', sql`${table.batchNumber} > 0`),
    check('crawl_jobs_max_attempts_positive', sql`${table.maxAttempts} > 0`),
    check(
      'crawl_jobs_retry_count_within_max_attempts',
      sql`${table.retryCount} <= ${table.maxAttempts}`,
    ),
    check(
      'crawl_jobs_lease_matches_processing_status',
      sql`(
        (${table.status} = 'processing'
          AND ${table.leaseToken} IS NOT NULL
          AND ${table.leaseOwner} IS NOT NULL
          AND ${table.leaseExpiresAt} IS NOT NULL)
        OR
        (${table.status} <> 'processing'
          AND ${table.leaseToken} IS NULL
          AND ${table.leaseOwner} IS NULL
          AND ${table.leaseExpiresAt} IS NULL)
      )`,
    ),
    check(
      'crawl_jobs_counters_nonnegative',
      sql`${table.urlsProcessed} >= 0 AND ${table.urlsFailed} >= 0 AND ${table.retryCount} >= 0`,
    ),
  ],
);


/**
 * Immutable HTTP observations are shared by independent crawl sessions within
 * one audit. A lease serializes the first fetch; the token fences stale workers.
 */
export const pageObservations = pgTable(
  'page_observations',
  {
    cacheKey: text('cache_key').primaryKey(),
    auditId: uuid('audit_id')
      .notNull()
      .references(() => audits.id, { onDelete: 'cascade' }),
    requestedUrl: text('requested_url').notNull(),
    fetchPolicy: jsonb('fetch_policy').$type<Record<string, unknown>>().notNull(),
    status: text('status').notNull(),
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    response: jsonb('response').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('page_observations_audit_cache_uidx').on(table.auditId, table.cacheKey),
    index('page_observations_audit_status_idx').on(table.auditId, table.status),
    index('page_observations_expired_lease_idx')
      .on(table.leaseExpiresAt)
      .where(sql`${table.status} = 'leased'`),
    check('page_observations_status_valid', sql`${table.status} IN ('leased', 'ready')`),
    check(
      'page_observations_lease_state_valid',
      sql`(
        (${table.status} = 'leased' AND ${table.leaseToken} IS NOT NULL
          AND ${table.leaseExpiresAt} IS NOT NULL AND ${table.response} IS NULL
          AND ${table.completedAt} IS NULL)
        OR
        (${table.status} = 'ready' AND ${table.leaseToken} IS NULL
          AND ${table.leaseExpiresAt} IS NULL AND ${table.response} IS NOT NULL
          AND ${table.completedAt} IS NOT NULL)
      )`,
    ),
  ],
);


/**
 * Independent Express and Full crawl lifecycles. Existing crawl_jobs remain
 * untouched during the compatibility phase; session jobs use their own sequence.
 */
export const auditCrawlSessions = pgTable(
  'audit_crawl_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id').notNull().references(() => audits.id, { onDelete: 'cascade' }),
    kind: crawlSessionKindEnum('kind').notNull(),
    status: crawlSessionStatusEnum('status').notNull().default('queued'),
    configuration: jsonb('configuration').$type<Record<string, unknown>>().notNull().default({}),
    progress: jsonb('progress').$type<Record<string, unknown>>().notNull().default({}),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    errorMessage: text('error_message'),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('audit_crawl_sessions_audit_kind_uidx').on(table.auditId, table.kind),
    uniqueIndex('audit_crawl_sessions_audit_id_uidx').on(table.auditId, table.id),
    index('audit_crawl_sessions_status_idx').on(table.status, table.updatedAt),
  ],
);

export const crawlSessionJobs = pgTable(
  'crawl_session_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id').notNull().references(() => auditCrawlSessions.id, { onDelete: 'cascade' }),
    batchNumber: integer('batch_number').notNull(),
    status: crawlJobStatusEnum('status').notNull().default('queued'),
    retryCount: integer('retry_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    output: jsonb('output').$type<unknown[]>().notNull().default([]),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
    leaseToken: uuid('lease_token'),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    lastError: text('last_error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('crawl_session_jobs_session_batch_uidx').on(table.sessionId, table.batchNumber),
    index('crawl_session_jobs_status_idx').on(table.status),
    index('crawl_session_jobs_queued_claim_idx')
      .on(table.availableAt, table.createdAt)
      .where(sql`${table.status} = 'queued'`),
    index('crawl_session_jobs_expired_lease_idx')
      .on(table.leaseExpiresAt)
      .where(sql`${table.status} = 'processing'`),
    check('crawl_session_jobs_batch_number_positive', sql`${table.batchNumber} > 0`),
    check('crawl_session_jobs_max_attempts_positive', sql`${table.maxAttempts} > 0`),
    check(
      'crawl_session_jobs_retry_count_within_max_attempts',
      sql`${table.retryCount} <= ${table.maxAttempts}`,
    ),
    check(
      'crawl_session_jobs_lease_matches_processing_status',
      sql`(
        (${table.status} = 'processing' AND ${table.leaseToken} IS NOT NULL
          AND ${table.leaseOwner} IS NOT NULL AND ${table.leaseExpiresAt} IS NOT NULL)
        OR
        (${table.status} <> 'processing' AND ${table.leaseToken} IS NULL
          AND ${table.leaseOwner} IS NULL AND ${table.leaseExpiresAt} IS NULL)
      )`,
    ),
    check(
      'crawl_session_jobs_counters_nonnegative',
      sql`${table.retryCount} >= 0`,
    ),
  ],
);

export const crawlSessionPages = pgTable(
  'crawl_session_pages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id').notNull(),
    sessionId: uuid('session_id').notNull(),
    normalizedUrl: text('normalized_url').notNull(),
    requestedUrl: text('requested_url').notNull(),
    observationCacheKey: text('observation_cache_key'),
    depth: integer('depth').notNull().default(0),
    queueStatus: crawlStatusEnum('queue_status').notNull().default('discovered'),
    discoverySources: jsonb('discovery_sources').$type<unknown[]>().notNull().default([]),
    robotsAllowed: boolean('robots_allowed'),
    robotsCheckedAt: timestamp('robots_checked_at', { withTimezone: true }),
    robotsMatchedRule: text('robots_matched_rule'),
    skipReason: text('skip_reason'),
    failureReason: text('failure_reason'),
    discoveredAt: createdAt(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: 'crawl_session_pages_audit_session_fk',
      columns: [table.auditId, table.sessionId],
      foreignColumns: [auditCrawlSessions.auditId, auditCrawlSessions.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'crawl_session_pages_audit_observation_fk',
      columns: [table.auditId, table.observationCacheKey],
      foreignColumns: [pageObservations.auditId, pageObservations.cacheKey],
    }).onDelete('restrict'),
    uniqueIndex('crawl_session_pages_session_normalized_uidx').on(table.sessionId, table.normalizedUrl),
    index('crawl_session_pages_session_status_idx').on(table.sessionId, table.queueStatus),
    index('crawl_session_pages_observation_idx').on(table.observationCacheKey),
    check('crawl_session_pages_depth_nonnegative', sql`${table.depth} >= 0`),
  ],
);

export const auditProvisionalReports = pgTable(
  'audit_provisional_reports',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id').notNull(),
    sessionId: uuid('session_id').notNull(),
    schemaVersion: text('schema_version').notNull(),
    report: jsonb('report').$type<Record<string, unknown>>().notNull(),
    generatedAt: timestamp('generated_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: 'audit_provisional_reports_audit_session_fk',
      columns: [table.auditId, table.sessionId],
      foreignColumns: [auditCrawlSessions.auditId, auditCrawlSessions.id],
    }).onDelete('cascade'),
    uniqueIndex('audit_provisional_reports_audit_session_uidx').on(table.auditId, table.sessionId),
    index('audit_provisional_reports_audit_generated_idx').on(table.auditId, table.generatedAt),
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
    depth: integer('depth').notNull().default(0),
    crawlStatus: crawlStatusEnum('crawl_status').notNull().default('discovered'),
    httpStatus: integer('http_status'),
    contentType: text('content_type'),
    redirectTarget: text('redirect_target'),
    robotsAllowed: boolean('robots_allowed'),
    robotsCheckedAt: timestamp('robots_checked_at', { withTimezone: true }),
    robotsMatchedRule: text('robots_matched_rule'),
    skipReason: text('skip_reason'),
    failureReason: text('failure_reason'),
    discoveredAt: createdAt(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('urls_audit_normalized_uidx').on(table.auditId, table.normalizedUrl),
    uniqueIndex('urls_audit_id_uidx').on(table.auditId, table.id),
    index('urls_audit_status_idx').on(table.auditId, table.crawlStatus),
    check('urls_depth_nonnegative', sql`${table.depth} >= 0`),
    check(
      'urls_http_status_valid',
      sql`${table.httpStatus} IS NULL OR (${table.httpStatus} >= 100 AND ${table.httpStatus} <= 599)`,
    ),
  ],
);

// A URL may be discovered through several independent routes during one audit.
// Keep one record per source; individual referring pages remain represented in links.
export const urlDiscoveries = pgTable(
  'url_discoveries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id').notNull(),
    urlId: uuid('url_id').notNull(),
    source: urlSourceEnum('source').notNull(),
    discoveredFrom: text('discovered_from'),
    discoveredAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: 'url_discoveries_audit_url_fk',
      columns: [table.auditId, table.urlId],
      foreignColumns: [urls.auditId, urls.id],
    }).onDelete('cascade'),
    uniqueIndex('url_discoveries_audit_url_source_uidx').on(
      table.auditId,
      table.urlId,
      table.source,
    ),
    index('url_discoveries_url_idx').on(table.urlId),
  ],
);

// Retain invalid sitemap locations instead of silently dropping them.
// This makes Sitemap ∩ Crawl, Crawl − Sitemap, Sitemap − Crawl and invalid entries auditable.
export const sitemapEntries = pgTable(
  'sitemap_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id')
      .notNull()
      .references(() => audits.id, { onDelete: 'cascade' }),
    sitemapUrl: text('sitemap_url').notNull(),
    rawUrl: text('raw_url').notNull(),
    normalizedUrl: text('normalized_url'),
    status: sitemapEntryStatusEnum('status').notNull().default('not_checked'),
    validationError: text('validation_error'),
    urlId: uuid('url_id'),
    discoveredAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: 'sitemap_entries_audit_url_fk',
      columns: [table.auditId, table.urlId],
      foreignColumns: [urls.auditId, urls.id],
    }),
    uniqueIndex('sitemap_entries_audit_source_url_uidx').on(
      table.auditId,
      table.sitemapUrl,
      table.rawUrl,
    ),
    index('sitemap_entries_audit_status_idx').on(table.auditId, table.status),
    index('sitemap_entries_audit_normalized_idx').on(table.auditId, table.normalizedUrl),
  ],
);

// Sitemap document/entry failures and warnings are retained independently from valid URL entries.
export const sitemapDiagnostics = pgTable(
  'sitemap_diagnostics',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id').notNull().references(() => audits.id, { onDelete: 'cascade' }),
    sitemapUrl: text('sitemap_url').notNull(),
    affectedUrl: text('affected_url').notNull().default(''),
    code: text('code').notNull(),
    severity: text('severity').notNull(),
    message: text('message').notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('sitemap_diagnostics_audit_identity_uidx').on(
      table.auditId, table.sitemapUrl, table.affectedUrl, table.code,
    ),
    index('sitemap_diagnostics_audit_severity_idx').on(table.auditId, table.severity),
    check('sitemap_diagnostics_severity_valid', sql`${table.severity} IN ('error', 'warning')`),
  ],
);

export const pageSnapshots = pgTable(
  'page_snapshots',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id').notNull(),
    urlId: uuid('url_id').notNull(),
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
    foreignKey({
      name: 'page_snapshots_audit_url_fk',
      columns: [table.auditId, table.urlId],
      foreignColumns: [urls.auditId, urls.id],
    }).onDelete('cascade'),
    uniqueIndex('page_snapshots_audit_url_uidx').on(table.auditId, table.urlId),
    index('page_snapshots_url_idx').on(table.urlId),
  ],
);

export const links = pgTable(
  'links',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id').notNull(),
    sourceUrlId: uuid('source_url_id').notNull(),
    targetUrlId: uuid('target_url_id'),
    targetUrl: text('target_url').notNull(),
    href: text('href').notNull(),
    anchorText: text('anchor_text'),
    relAttributes: jsonb('rel_attributes').$type<string[]>().notNull().default([]),
    hreflang: text('hreflang'),
    target: text('target'),
    resourceType: text('resource_type'),
    linkKind: text('link_kind').notNull(),
    isInternal: boolean('is_internal'),
    occurrenceIndex: integer('occurrence_index').notNull(),
    linkType: linkTypeEnum('link_type').notNull(),
    discoveredAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: 'links_audit_source_url_fk',
      columns: [table.auditId, table.sourceUrlId],
      foreignColumns: [urls.auditId, urls.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'links_audit_target_url_fk',
      columns: [table.auditId, table.targetUrlId],
      foreignColumns: [urls.auditId, urls.id],
    }),
    uniqueIndex('links_audit_source_occurrence_uidx').on(
      table.auditId,
      table.sourceUrlId,
      table.occurrenceIndex,
    ),
    check('links_occurrence_index_nonnegative', sql`${table.occurrenceIndex} >= 0`),
    check('links_kind_valid', sql`${table.linkKind} IN ('anchor', 'area', 'link')`),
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
    status: checkRunStatusEnum('status').notNull().default('queued'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('check_runs_audit_id_uidx').on(table.auditId, table.id),
    index('check_runs_audit_created_idx').on(table.auditId, table.createdAt),
  ],
);

export const checkResults = pgTable(
  'check_results',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id').notNull(),
    checkRunId: uuid('check_run_id').notNull(),
    checkId: text('check_id').notNull(),
    category: text('category').notNull(),
    scope: checkScopeEnum('scope').notNull(),
    severity: severityEnum('severity').notNull(),
    status: checkResultStatusEnum('status').notNull(),
    urlId: uuid('url_id'),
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
    foreignKey({
      name: 'check_results_audit_run_fk',
      columns: [table.auditId, table.checkRunId],
      foreignColumns: [checkRuns.auditId, checkRuns.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'check_results_audit_url_fk',
      columns: [table.auditId, table.urlId],
      foreignColumns: [urls.auditId, urls.id],
    }),
    uniqueIndex('check_results_run_fingerprint_uidx').on(table.checkRunId, table.fingerprint),
    index('check_results_audit_severity_idx').on(table.auditId, table.severity),
    index('check_results_url_idx').on(table.urlId),
    check(
      'check_results_counts_nonnegative',
      sql`${table.affectedCount} >= 0 AND ${table.checkedCount} >= 0`,
    ),
    check(
      'check_results_confidence_range',
      sql`${table.confidence} IS NULL OR (${table.confidence} >= 0 AND ${table.confidence} <= 1)`,
    ),
  ],
);

export const healthScores = pgTable(
  'health_scores',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id').notNull(),
    checkRunId: uuid('check_run_id').notNull(),
    scoringVersion: text('scoring_version').notNull(),
    overallScore: doublePrecision('overall_score'),
    coverage: doublePrecision('coverage').notNull(),
    applicableWeight: doublePrecision('applicable_weight').notNull(),
    testedWeight: doublePrecision('tested_weight').notNull(),
    criticalIssues: integer('critical_issues').notNull().default(0),
    configuration: jsonb('configuration')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    calculatedAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: 'health_scores_audit_run_fk',
      columns: [table.auditId, table.checkRunId],
      foreignColumns: [checkRuns.auditId, checkRuns.id],
    }).onDelete('cascade'),
    uniqueIndex('health_scores_audit_id_uidx').on(table.auditId, table.id),
    index('health_scores_audit_calculated_idx').on(table.auditId, table.calculatedAt),
    check(
      'health_scores_score_range',
      sql`${table.overallScore} IS NULL OR (${table.overallScore} >= 0 AND ${table.overallScore} <= 100)`,
    ),
    check(
      'health_scores_weights_range',
      sql`${table.applicableWeight} >= 0 AND ${table.applicableWeight} <= 100
        AND ${table.testedWeight} >= 0 AND ${table.testedWeight} <= ${table.applicableWeight}`,
    ),
    check('health_scores_coverage_range', sql`${table.coverage} >= 0 AND ${table.coverage} <= 100`),
    check('health_scores_critical_nonnegative', sql`${table.criticalIssues} >= 0`),
  ],
);

export const auditReports = pgTable(
  'audit_reports',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    auditId: uuid('audit_id')
      .notNull()
      .references(() => audits.id, { onDelete: 'cascade' }),
    schemaVersion: text('schema_version').notNull(),
    report: jsonb('report').$type<Record<string, unknown>>().notNull(),
    generatedAt: timestamp('generated_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('audit_reports_audit_id_uidx').on(table.auditId),
  ],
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
    score: doublePrecision('score'),
    totalChecks: integer('total_checks').notNull().default(0),
    testedChecks: integer('tested_checks').notNull().default(0),
    insufficientDataChecks: integer('insufficient_data_checks').notNull().default(0),
    skippedChecks: integer('skipped_checks').notNull().default(0),
    issuesCount: integer('issues_count').notNull().default(0),
    affectedPages: integer('affected_pages').notNull().default(0),
    status: moduleScoreStatusEnum('status').notNull(),
    details: jsonb('details').$type<Record<string, unknown>>().notNull().default({}),
  },
  (table) => [
    uniqueIndex('module_scores_health_module_uidx').on(table.healthScoreId, table.moduleId),
    check('module_scores_weight_range', sql`${table.weight} >= 0 AND ${table.weight} <= 100`),
    check(
      'module_scores_score_range',
      sql`${table.score} IS NULL OR (${table.score} >= 0 AND ${table.score} <= 100)`,
    ),
    check(
      'module_scores_check_counts_nonnegative',
      sql`${table.totalChecks} >= 0 AND ${table.testedChecks} >= 0
        AND ${table.insufficientDataChecks} >= 0 AND ${table.skippedChecks} >= 0`,
    ),
    check(
      'module_scores_tested_within_total',
      sql`${table.testedChecks} <= ${table.totalChecks}
        AND ${table.insufficientDataChecks} <= ${table.totalChecks}
        AND ${table.skippedChecks} <= ${table.totalChecks}`,
    ),
    check(
      'module_scores_counters_nonnegative',
      sql`${table.issuesCount} >= 0 AND ${table.affectedPages} >= 0`,
    ),
  ],
);
