import { check, index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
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
    projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
    submittedUrl: text('submitted_url').notNull(),
    primaryOrigin: text('primary_origin'),
    normalizedTerminalUrl: text('normalized_terminal_url'),
    status: proRouteAnalysisStatusEnum('status').notNull().default('queued'),
    schemaVersion: text('schema_version').notNull().default('1'),
    engineVersion: text('engine_version').notNull(),
    report: jsonb('report').$type<Record<string, unknown>>(),
    summary: jsonb('summary').$type<Record<string, unknown>>().notNull().default({}),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('pro_route_analyses_project_created_idx').on(table.projectId, table.createdAt),
    index('pro_route_analyses_status_updated_idx').on(table.status, table.updatedAt),
    index('pro_route_analyses_terminal_url_idx').on(table.normalizedTerminalUrl),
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
