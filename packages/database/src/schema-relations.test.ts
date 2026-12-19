import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import {
  checkResults,
  checkRuns,
  healthScores,
  links,
  pageSnapshots,
  sitemapEntries,
  urlDiscoveries,
  urls,
} from './schema';

type SchemaTable =
  | typeof checkResults
  | typeof checkRuns
  | typeof healthScores
  | typeof links
  | typeof pageSnapshots
  | typeof sitemapEntries
  | typeof urlDiscoveries
  | typeof urls;

function foreignKeyContracts(table: SchemaTable) {
  return getTableConfig(table).foreignKeys.map((foreignKey) => {
    const reference = foreignKey.reference();

    return {
      name: foreignKey.getName(),
      columns: reference.columns.map((column) => column.name),
      referencedTable: getTableConfig(reference.foreignTable).name,
      referencedColumns: reference.foreignColumns.map((column) => column.name),
      onDelete: foreignKey.onDelete,
    };
  });
}

function hasUniqueIndexOn(table: SchemaTable, expectedColumns: string[]) {
  return getTableConfig(table).indexes.some((entry) => {
    if (!entry.config.unique) return false;

    const columns = entry.config.columns.map((column) =>
      'name' in column ? column.name : undefined,
    );

    return columns.every((name): name is string => typeof name === 'string') &&
      columns.join(',') === expectedColumns.join(',');
  });
}

describe('audit-scoped foreign keys', () => {
  it('prevents link evidence from crossing audit boundaries', () => {
    expect(foreignKeyContracts(links)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'links_audit_source_url_fk',
          columns: ['audit_id', 'source_url_id'],
          referencedTable: 'urls',
          referencedColumns: ['audit_id', 'id'],
          onDelete: 'cascade',
        }),
        expect.objectContaining({
          name: 'links_audit_target_url_fk',
          columns: ['audit_id', 'target_url_id'],
          referencedTable: 'urls',
          referencedColumns: ['audit_id', 'id'],
          onDelete: 'cascade',
        }),
      ]),
    );
  });

  it.each([
    ['url_discoveries', urlDiscoveries, 'url_discoveries_audit_url_fk'],
    ['sitemap_entries', sitemapEntries, 'sitemap_entries_audit_url_fk'],
    ['page_snapshots', pageSnapshots, 'page_snapshots_audit_url_fk'],
  ] as const)('scopes %s URL references to the owning audit', (_name, table, constraintName) => {
    expect(foreignKeyContracts(table)).toContainEqual(
      expect.objectContaining({
        name: constraintName,
        columns: ['audit_id', 'url_id'],
        referencedTable: 'urls',
        referencedColumns: ['audit_id', 'id'],
        onDelete: 'cascade',
      }),
    );
  });

  it('preserves sitemap evidence when its optional URL target is removed', () => {
    expect(foreignKeyContracts(sitemapEntries)).toContainEqual(
      expect.objectContaining({
        name: 'sitemap_entries_audit_url_fk',
        columns: ['audit_id', 'url_id'],
        referencedTable: 'urls',
        referencedColumns: ['audit_id', 'id'],
        onDelete: 'no action',
      }),
    );
    const urlId = getTableConfig(sitemapEntries).columns.find((column) => column.name === 'url_id');
    expect(urlId?.notNull).toBe(false);
  });

  it('scopes check results to both their check run and optional URL audit', () => {
    const contracts = foreignKeyContracts(checkResults);

    expect(contracts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'check_results_audit_run_fk',
          columns: ['audit_id', 'check_run_id'],
          referencedTable: 'check_runs',
          referencedColumns: ['audit_id', 'id'],
          onDelete: 'cascade',
        }),
        expect.objectContaining({
          name: 'check_results_audit_url_fk',
          columns: ['audit_id', 'url_id'],
          referencedTable: 'urls',
          referencedColumns: ['audit_id', 'id'],
          onDelete: 'no action',
        }),
      ]),
    );

    const urlId = getTableConfig(checkResults).columns.find((column) => column.name === 'url_id');
    expect(urlId?.notNull).toBe(false);
  });

  it('scopes health scores to a check run from the same audit', () => {
    expect(foreignKeyContracts(healthScores)).toContainEqual(
      expect.objectContaining({
        name: 'health_scores_audit_run_fk',
        columns: ['audit_id', 'check_run_id'],
        referencedTable: 'check_runs',
        referencedColumns: ['audit_id', 'id'],
        onDelete: 'cascade',
      }),
    );
  });

  it('provides unique composite keys required by audit-scoped references', () => {
    expect(hasUniqueIndexOn(urls, ['audit_id', 'id'])).toBe(true);
    expect(hasUniqueIndexOn(checkRuns, ['audit_id', 'id'])).toBe(true);
  });
});
