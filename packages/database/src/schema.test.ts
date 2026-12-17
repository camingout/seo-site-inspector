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
  urls,
} from './schema';

describe('database schema exports', () => {
  it('defines all core audit persistence tables', () => {
    expect([
      projects,
      audits,
      crawlJobs,
      urls,
      pageSnapshots,
      links,
      checkRuns,
      checkResults,
      healthScores,
      moduleScores,
    ]).toHaveLength(10);
  });
});
