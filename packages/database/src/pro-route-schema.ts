import {
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { projects } from './schema';

export const proRouteAnalysisStatusEnum = pgEnum('pro_route_analysis_status', [
  'queued',
  'running',
  'completed',
  'partial',
  'blocked',
  'failed',
  'cancelled',
]);

/**
 * One immutable analysis attempt per row. The report JSONB is the versioned
 * source of truth for the complete graph; indexed columns support history,
 * lifecycle recovery and filtering without unpacking the report.
 */
export const proRouteAnalyses = pgTable(
  'pro_route_analyses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    submittedUrl: text('submitted_url').notNull(),
    primaryOrigin: text('primary_origin'),
    normalizedTerminalUrl: text('normalized_terminal_url'),
    status: proRouteAnalysisStatusEnum('status').notNull().default('queued'),
    schemaVersion: text('schema_version').notNull().default('1'),
    engineVersion: text('engine_version').notNull(),
    report: jsonb('report').$type<Record<string, unknown>>(),
    checkpoint: jsonb('checkpoint').$type<Record<string, unknown>>(),
    summary: jsonb('summary').$type<Record<string, unknown>>().notNull().default({}),
    errorMessage: text('error_message'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(10),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
    leaseToken: uuid('lease_token'),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('pro_route_analyses_project_created_idx').on(table.projectId, table.createdAt),
    index('pro_route_analyses_status_updated_idx').on(table.status, table.updatedAt),
    index('pro_route_analyses_terminal_url_idx').on(table.normalizedTerminalUrl),
    index('pro_route_analyses_queue_idx').on(table.status, table.availableAt, table.createdAt),
    check(
      'pro_route_analyses_attempts_valid',
      sql`${table.attempts} >= 0 AND ${table.maxAttempts} BETWEEN 1 AND 10`,
    ),
    check(
      'pro_route_analyses_lease_valid',
      sql`(
      (${table.status} = 'running' AND ${table.leaseToken} IS NOT NULL AND ${table.leaseOwner} IS NOT NULL AND ${table.leaseExpiresAt} IS NOT NULL)
      OR
      (${table.status} <> 'running' AND ${table.leaseToken} IS NULL AND ${table.leaseOwner} IS NULL AND ${table.leaseExpiresAt} IS NULL)
    )`,
    ),
    check('pro_route_analyses_engine_version_nonempty', sql`${table.engineVersion} <> ''`),
    check('pro_route_analyses_schema_version_nonempty', sql`${table.schemaVersion} <> ''`),
    check(
      'pro_route_analyses_lifecycle_valid',
      sql`(
        (${table.status} IN ('queued','running') AND ${table.completedAt} IS NULL)
        OR
        (${table.status} IN ('completed','partial','blocked','failed','cancelled') AND ${table.completedAt} IS NOT NULL)
      )`,
    ),
  ],
);

export const proRouteEnqueueLimits = pgTable(
  'pro_route_enqueue_limits',
  {
    ipHash: text('ip_hash').primaryKey(),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true }).notNull().defaultNow(),
    requestCount: integer('request_count').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [check('pro_route_enqueue_limits_count_valid', sql`${table.requestCount} >= 0`)],
);
