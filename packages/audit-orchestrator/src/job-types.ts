export type AuditJobStatus = 'queued' | 'processing' | 'completed' | 'failed';

export interface AuditJob<Payload = unknown> {
  id: string;
  auditId: string;
  batchNumber: number;
  status: AuditJobStatus;
  payload: Payload;
  attempts: number;
  maxAttempts: number;
  availableAt: string;
  leaseToken: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface EnqueueAuditJobInput<Payload = unknown, Output = unknown> {
  id: string;
  auditId: string;
  payload: Payload;
  maxAttempts?: number;
  availableAt?: string;
  createdAt?: string;
  /** Initialization observations committed atomically with batch 1 creation. */
  initialOutput?: Output;
}

export interface ClaimAuditJobInput {
  workerId: string;
  now: string;
  leaseMs: number;
}

export interface CompleteAuditJobInput<Payload = unknown, Output = unknown> {
  jobId: string;
  leaseToken: string;
  now: string;
  done: boolean;
  /** Domain-level persistence delta committed under the active lease fence. */
  output?: Output;
  nextPayload?: Payload;
  nextJobId?: string;
}

export interface FailAuditJobInput {
  jobId: string;
  leaseToken: string;
  now: string;
  error: string;
  retryAt?: string;
}

export interface RenewAuditJobLeaseInput {
  jobId: string;
  leaseToken: string;
  workerId: string;
  now: string;
  leaseMs: number;
}

export interface CheckAuditJobLeaseInput {
  jobId: string;
  leaseToken: string;
  workerId: string;
  now: string;
}

/**
 * Implementations must make claimNext and lease-token guarded mutations atomic.
 * A database adapter should claim with a transaction/row lock (e.g. SKIP LOCKED).
 */
export interface AuditJobRepository<Payload = unknown, Output = unknown> {
  enqueue(input: EnqueueAuditJobInput<Payload, Output>): Promise<AuditJob<Payload>>;
  claimNext(input: ClaimAuditJobInput): Promise<AuditJob<Payload> | null>;
  renewLease(input: RenewAuditJobLeaseInput): Promise<AuditJob<Payload>>;
  /** Read-only cancellation/lease check; must not extend or mutate the lease. */
  isLeaseActive(input: CheckAuditJobLeaseInput): Promise<boolean>;
  completeBatch(input: CompleteAuditJobInput<Payload, Output>): Promise<AuditJob<Payload>>;
  fail(input: FailAuditJobInput): Promise<AuditJob<Payload>>;
  get(jobId: string): Promise<AuditJob<Payload> | null>;
}

export interface AuditBatchContext<Payload = unknown> {
  job: AuditJob<Payload>;
  workerId: string;
  renewLease(): Promise<void>;
  /** Aborted when the lease is lost or the worker batch is stopping. */
  signal?: AbortSignal;
}

export interface AuditBatchResult<Payload = unknown, Output = unknown> {
  done: boolean;
  /** Serializable persistence delta; never a raw database handle or ORM row. */
  output?: Output;
  nextPayload?: Payload;
}

export type AuditBatchHandler<Payload = unknown, Output = unknown> = (
  context: AuditBatchContext<Payload>,
) => Promise<AuditBatchResult<Payload, Output>>;

export interface AuditJobRunnerOptions<Payload = unknown, Output = unknown> {
  repository: AuditJobRepository<Payload, Output>;
  processBatch: AuditBatchHandler<Payload, Output>;
  workerId: string;
  leaseMs?: number;
  /** Automatic lease renewal cadence; defaults to one third of leaseMs. */
  heartbeatIntervalMs?: number;
  /** Read-only cancellation poll cadence; defaults to 5000ms. */
  cancellationPollIntervalMs?: number;
  /** Initial delay before retrying a failed batch; defaults to 1000ms. */
  retryBaseDelayMs?: number;
  /** Maximum retry delay; defaults to 60000ms. */
  retryMaxDelayMs?: number;
  now?: () => Date;
  createJobId?: () => string;
}

export type AuditJobRunOutcome<Payload = unknown> =
  | { status: 'idle' }
  | { status: 'cancelled'; job: AuditJob<Payload> }
  | { status: 'completed' | 'queued' | 'failed'; job: AuditJob<Payload> };
