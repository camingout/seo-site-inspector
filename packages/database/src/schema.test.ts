import { getTableConfig } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import {
  audits,
  auditCrawlSessions,
  auditProvisionalReports,
  checkResults,
  checkRuns,
  crawlJobs,
  crawlSessionJobs,
  crawlSessionPages,
  healthScores,
  links,
  moduleScores,
  moduleScoreStatusEnum,
  pageSnapshots,
  pageObservations,
  projects,
  sitemapEntries,
  urlDiscoveries,
  urlSourceEnum,
  urls,
  linkTypeEnum,
} from './schema';

const tables = [
  projects,
  audits,
  crawlJobs,
  auditCrawlSessions,
  crawlSessionJobs,
  crawlSessionPages,
  auditProvisionalReports,
  urls,
  urlDiscoveries,
  sitemapEntries,
  pageSnapshots,
  links,
  checkRuns,
  checkResults,
  healthScores,
  moduleScores,
];

const columnNames = (table: (typeof tables)[number]) =>
  getTableConfig(table).columns.map((column) => column.name);

describe('database schema', () => {
  it('defines the core audit persistence tables and provenance tables', () => {
    expect(tables.map((table) => getTableConfig(table).name)).toEqual([
      'projects',
      'audits',
      'crawl_jobs',
      'audit_crawl_sessions',
      'crawl_session_jobs',
      'crawl_session_pages',
      'audit_provisional_reports',
      'urls',
      'url_discoveries',
      'sitemap_entries',
      'page_snapshots',
      'links',
      'check_runs',
      'check_results',
      'health_scores',
      'module_scores',
    ]);
  });


  it('defines independent Express/Full sessions without replacing legacy crawl jobs', () => {
    expect(getTableConfig(auditCrawlSessions).columns.map((column) => column.name)).toEqual(
      expect.arrayContaining(['audit_id', 'kind', 'status', 'configuration', 'progress']),
    );
    expect(getTableConfig(crawlSessionJobs).indexes.map((entry) => entry.config.name)).toContain(
      'crawl_session_jobs_session_batch_uidx',
    );
    expect(getTableConfig(crawlSessionPages).columns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'audit_id', 'session_id', 'normalized_url', 'requested_url', 'observation_cache_key',
        'depth', 'queue_status', 'discovery_sources', 'robots_allowed',
      ]),
    );
    expect(getTableConfig(crawlSessionPages).foreignKeys.map((entry) => entry.getName())).toEqual(
      expect.arrayContaining([
        'crawl_session_pages_audit_session_fk',
        'crawl_session_pages_audit_observation_fk',
      ]),
    );
    expect(getTableConfig(auditProvisionalReports).indexes.map((entry) => entry.config.name)).toContain(
      'audit_provisional_reports_audit_session_uidx',
    );
    expect(getTableConfig(crawlJobs).indexes.map((entry) => entry.config.name)).toContain(
      'crawl_jobs_audit_batch_uidx',
    );
    expect(getTableConfig(pageObservations).name).toBe('page_observations');
    expect(getTableConfig(pageObservations).indexes.map((entry) => entry.config.name)).toContain(
      'page_observations_audit_cache_uidx',
    );

  });

  it('stores robots evaluation independently from crawl status', () => {
    const config = getTableConfig(urls);
    const robotsAllowed = config.columns.find((column) => column.name === 'robots_allowed');

    expect(robotsAllowed).toBeDefined();
    expect(robotsAllowed?.notNull).toBe(false);
    expect(columnNames(urls)).toContain('robots_checked_at');
    expect(columnNames(urls)).toContain('robots_matched_rule');
    expect(columnNames(urls)).toContain('skip_reason');
    expect(columnNames(urls)).toContain('failure_reason');
  });

  it('preserves sitemap entries and multiple discovery sources', () => {
    expect(urlSourceEnum.enumValues).toContain('structured_data_relationship');
    expect(columnNames(sitemapEntries)).toEqual(
      expect.arrayContaining(['sitemap_url', 'raw_url', 'normalized_url', 'status', 'validation_error']),
    );
    expect(columnNames(urlDiscoveries)).toEqual(
      expect.arrayContaining(['audit_id', 'url_id', 'source', 'discovered_from']),
    );
    expect(columnNames(urls)).not.toContain('discovered_from');
  });

  it('stores extracted page structures and response metadata', () => {
    expect(columnNames(pageSnapshots)).toEqual(
      expect.arrayContaining([
        'title',
        'meta_description',
        'canonical',
        'headings',
        'hreflang',
        'json_ld',
        'semantic_structure',
        'images',
        'response_headers',
      ]),
    );
  });

  it('keeps check and scoring runs independently versioned', () => {
    expect(columnNames(checkRuns)).toEqual(
      expect.arrayContaining(['audit_id', 'checks_version', 'configuration', 'status']),
    );
    expect(columnNames(checkResults)).toEqual(
      expect.arrayContaining(['check_run_id', 'fingerprint', 'severity', 'confidence']),
    );
    expect(columnNames(healthScores)).toEqual(
      expect.arrayContaining(['check_run_id', 'scoring_version', 'overall_score', 'coverage']),
    );
    expect(columnNames(moduleScores)).toEqual(
      expect.arrayContaining(['health_score_id', 'module_id', 'weight', 'score', 'status']),
    );
  });


  it('stores nullable scores and proportional coverage metadata', () => {
    const healthScoreColumns = getTableConfig(healthScores).columns;
    const overallScore = healthScoreColumns.find((column) => column.name === 'overall_score');
    const moduleScore = getTableConfig(moduleScores).columns.find((column) => column.name === 'score');

    expect(overallScore?.notNull).toBe(false);
    expect(moduleScore?.notNull).toBe(false);
    expect(healthScoreColumns.map((column) => column.name)).toEqual(
      expect.arrayContaining(['applicable_weight', 'tested_weight']),
    );
    const moduleConfig = getTableConfig(moduleScores);
    expect(moduleConfig.columns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'total_checks', 'tested_checks', 'insufficient_data_checks', 'skipped_checks',
      ]),
    );
    expect(moduleScoreStatusEnum.enumValues).toContain('partially_tested');
    expect(getTableConfig(healthScores).checks.map((entry) => entry.name)).toContain(
      'health_scores_weights_range',
    );
    expect(moduleConfig.checks.map((entry) => entry.name)).toEqual(
      expect.arrayContaining([
        'module_scores_check_counts_nonnegative',
        'module_scores_tested_within_total',
      ]),
    );
  });

  it('distinguishes unresolved link classification from external links', () => {
    expect(linkTypeEnum.enumValues).toEqual(['internal', 'external', 'unknown']);
    const linkType = getTableConfig(links).columns.find((column) => column.name === 'link_type');
    expect(linkType?.notNull).toBe(true);
  });

  it('keeps link evidence even when an optional target URL is unavailable', () => {
    const targetUrlId = getTableConfig(links).columns.find(
      (column) => column.name === 'target_url_id',
    );

    expect(targetUrlId).toBeDefined();
    expect(targetUrlId?.notNull).toBe(false);
    expect(columnNames(links)).toContain('target_url');
  });

  it('retains crawl batch counters and URL identity fields', () => {
    expect(columnNames(crawlJobs)).toEqual(
      expect.arrayContaining([
        'batch_number', 'urls_processed', 'urls_failed', 'retry_count', 'max_attempts',
        'payload', 'available_at', 'lease_token', 'lease_owner', 'lease_expires_at',
        'last_error', 'updated_at',
      ]),
    );
    const jobConfig = getTableConfig(crawlJobs);
    const jobIndexes = jobConfig.indexes.map((entry) => entry.config.name);
    expect(jobIndexes).toEqual(expect.arrayContaining([
      'crawl_jobs_queued_claim_idx', 'crawl_jobs_expired_lease_idx',
    ]));
    const jobChecks = jobConfig.checks.map((entry) => entry.name);
    expect(jobChecks).toEqual(expect.arrayContaining([
      'crawl_jobs_max_attempts_positive',
      'crawl_jobs_retry_count_within_max_attempts',
      'crawl_jobs_lease_matches_processing_status',
      'crawl_jobs_counters_nonnegative',
    ]));
    expect(columnNames(urls)).toEqual(
      expect.arrayContaining(['audit_id', 'original_url', 'normalized_url', 'crawl_status']),
    );
  });
});
