import type { CrawlSessionState } from '@seo-inspector/crawler';
import type { AuditJobRunOutcome } from './job-types.js';
import type { AuditJobRunner } from './job-runner.js';
import type { CrawlPersistenceOutput } from './crawl-persistence.js';
import type { PostgresAuditFinalizer } from './postgres-audit-finalizer.js';

export interface PostgresAuditWorkerOptions {
  runner: AuditJobRunner<CrawlSessionState, CrawlPersistenceOutput>;
  finalizer: PostgresAuditFinalizer;
  finalizationLimit?: number;
  now?: () => Date;
}

/**
 * Runs one durable crawl batch, then drains audits whose final crawl jobs are
 * already complete. The scan also retries finalization after a prior worker
 * crashed or a transient report-persistence failure.
 */
export async function runPostgresAuditWorkerOnce(
  options: PostgresAuditWorkerOptions,
): Promise<AuditJobRunOutcome<CrawlSessionState>> {
  const outcome = await options.runner.runNextBatch();
  const timestamp = (options.now ?? (() => new Date()))().toISOString();
  await options.finalizer.finalizeReadyAudits(timestamp, options.finalizationLimit ?? 10);
  return outcome;
}
