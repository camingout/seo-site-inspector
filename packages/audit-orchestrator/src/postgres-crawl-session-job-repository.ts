import { PostgresCrawlSessionRepository, type CrawlSessionKind, type CrawlSessionJob } from '@seo-inspector/database';
import type { Sql } from 'postgres';
import { projectCrawlOutput } from './postgres-crawl-projector.js';
import {
  restoreCrawlSessionState,
  type CrawlPersistenceOutput,
} from './crawl-persistence.js';
import type { CrawlSessionState } from '@seo-inspector/crawler';
import type {
  AuditJob, AuditJobRepository, ClaimAuditJobInput, CompleteAuditJobInput,
  EnqueueAuditJobInput, FailAuditJobInput, RenewAuditJobLeaseInput,
} from './job-types.js';

function toIso(value: string | null): string | null {
  if (value === null) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('Crawl session repository returned an invalid timestamp');
  return date.toISOString();
}

async function mapJob<Payload>(repository: PostgresCrawlSessionRepository, row: CrawlSessionJob): Promise<AuditJob<Payload>> {
  const session = await repository.getSession(row.sessionId);
  if (!session) throw new Error('Crawl session job references a missing session');
  return {
    id: row.id,
    auditId: session.auditId,
    batchNumber: row.batchNumber,
    status: row.status,
    payload: row.payload as Payload,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    availableAt: toIso(row.availableAt)!,
    leaseToken: row.leaseToken,
    leaseOwner: row.leaseOwner,
    leaseExpiresAt: toIso(row.leaseExpiresAt),
    lastError: row.lastError,
    createdAt: toIso(row.createdAt)!,
    updatedAt: toIso(row.updatedAt)!,
    completedAt: toIso(row.completedAt),
  };
}

/**
 * Bridges the generic batch runner to the independent Express/Full session queue.
 * Each runner instance is pinned to one session kind; jobs remain isolated by
 * their session's own batch sequence while workers may serve multiple audits.
 */
export class PostgresCrawlSessionJobRepository<Payload = Record<string, unknown>, Output = unknown>
implements AuditJobRepository<Payload, Output> {
  constructor(
    private readonly sessions: PostgresCrawlSessionRepository,
    private readonly kind: CrawlSessionKind,
  ) {}

  async enqueue(input: EnqueueAuditJobInput<Payload, Output>): Promise<AuditJob<Payload>> {
    if (input.initialOutput === undefined) {
      throw new TypeError('Initial crawl session enqueue requires its initialization output');
    }
    const result = await this.sessions.enqueueInitialSessionJob({
      auditId: input.auditId,
      kind: this.kind,
      jobId: input.id,
      payload: input.payload as Record<string, unknown>,
      initialOutput: input.initialOutput,
      ...(input.maxAttempts !== undefined ? { maxAttempts: input.maxAttempts } : {}),
      ...(input.availableAt !== undefined ? { availableAt: input.availableAt } : {}),
      ...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
    });
    return mapJob<Payload>(this.sessions, result.job);
  }

  async claimNext(input: ClaimAuditJobInput): Promise<AuditJob<Payload> | null> {
    const job = await this.sessions.claimNextJob({ ...input, kind: this.kind });
    return job ? mapJob<Payload>(this.sessions, job) : null;
  }

  async isLeaseActive(input: { jobId: string; leaseToken: string; workerId: string; now: string }): Promise<boolean> {
    return this.sessions.isJobLeaseActive(input);
  }

  async renewLease(input: RenewAuditJobLeaseInput): Promise<AuditJob<Payload>> {
    const job = await this.sessions.renewJobLease(input);
    return mapJob<Payload>(this.sessions, job);
  }

  async completeBatch(input: CompleteAuditJobInput<Payload, Output>): Promise<AuditJob<Payload>> {
    if (!input.done && (input.nextJobId === undefined || input.nextPayload === undefined)) {
      throw new TypeError('nextJobId and nextPayload are required when a batch is not complete');
    }
    const job = await this.sessions.completeJob({
      jobId: input.jobId,
      leaseToken: input.leaseToken,
      now: input.now,
      done: input.done,
      ...(input.output !== undefined ? { output: input.output } : {}),
      ...(!input.done ? {
        nextJob: {
          id: input.nextJobId!,
          payload: input.nextPayload as Record<string, unknown>,
        },
      } : {}),
    });
    return mapJob<Payload>(this.sessions, job);
  }

  async fail(input: FailAuditJobInput): Promise<AuditJob<Payload>> {
    const job = await this.sessions.failJob(input);
    return mapJob<Payload>(this.sessions, job);
  }

  async get(jobId: string): Promise<AuditJob<Payload> | null> {
    const job = await this.sessions.getJob(jobId);
    return job ? mapJob<Payload>(this.sessions, job) : null;
  }

  /** Returns append-only domain output envelopes in batch order for recovery/audit. */
  async getOutputHistory(sessionId: string): Promise<CrawlPersistenceOutput[]> {
    return await this.sessions.getOutputHistory(sessionId) as CrawlPersistenceOutput[];
  }

  /** Reconstructs and validates crawler state from the durable output history. */
  async restoreState(sessionId: string): Promise<CrawlSessionState> {
    return restoreCrawlSessionState(await this.getOutputHistory(sessionId));
  }
}

/**
 * Creates the session repository with an atomic projection hook. The session
 * job output log, legacy normalized audit facts, and session page inventory
 * are committed or rolled back together by the repository transaction.
 */
export function createPostgresCrawlSessionRepository(client: Sql): PostgresCrawlSessionRepository {
  return new PostgresCrawlSessionRepository(client, async (tx, auditId, sessionId, value, now) => {
    if (
      typeof value !== 'object' || value === null ||
      !('kind' in value) ||
      (value.kind !== 'initialization' && value.kind !== 'batch')
    ) {
      throw new TypeError('Crawl session output must be a valid initialization or batch envelope');
    }
    await projectCrawlOutput(
      tx,
      auditId,
      value as CrawlPersistenceOutput,
      now,
      sessionId,
    );
  });
}


/**
 * Creates both independent queues over the same session store. Express and Full
 * workers can share the audit-scoped observation cache while retaining separate
 * batch sequences, leases, and terminal states.
 */
export function createPostgresCrawlSessionJobRepositories(
  sessions: PostgresCrawlSessionRepository,
): {
  express: PostgresCrawlSessionJobRepository<CrawlSessionState, CrawlPersistenceOutput>;
  full: PostgresCrawlSessionJobRepository<CrawlSessionState, CrawlPersistenceOutput>;
} {
  return {
    express: new PostgresCrawlSessionJobRepository(sessions, 'express'),
    full: new PostgresCrawlSessionJobRepository(sessions, 'full'),
  };
}
