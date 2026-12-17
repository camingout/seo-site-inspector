import { describe, expect, it } from 'vitest';
import {
  audits,
  checkResults,
  checkRuns,
  crawlJobs,
  healthScores,
  links,
  moduleScores,
  pageSnapshots,
  projects,
  sitemapEntries,
  urlDiscoveries,
  urls,
} from './schema';

describe('database schema exports', () => {
  it('defines the core audit persistence tables and provenance tables', () => {
    expect([
      projects,
      audits,
      crawlJobs,
      urls,
      urlDiscoveries,
      sitemapEntries,
      pageSnapshots,
      links,
      checkRuns,
      checkResults,
      healthScores,
      moduleScores,
    ]).toHaveLength(12);
  });
});
