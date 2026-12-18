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

export interface EnqueueAuditJobInput<Payload = unknown> {
  id: string;
  auditId: string;
  payload: Payload;
  maxAttempts?: number;
  availableAt?: string;
  createdAt?: string;
}

export interface ClaimAuditJobInput {
  workerId: string;
  now: string;
  leaseMs: number;
}

export interface CompleteAuditJobInput<Payload = unknown> {
  jobId: string;
  leaseToken: string;
  now: string;
  done: boolean;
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

/**
 * Implementations must make claimNext and lease-token guarded mutations atomic.
 * A database adapter should claim with a transaction/row lock (e.g. SKIP LOCKED).
 */
export interface AuditJobRepository<Payload = unknown> {
  enqueue(input: EnqueueAuditJobInput<Payload>): Promise<AuditJob<Payload>>;
  claimNext(input: ClaimAuditJobInput): Promise<AuditJob<Payload> | null>;
  renewLease(input: RenewAuditJobLeaseInput): Promise<AuditJob<Payload>>;
  completeBatch(input: CompleteAuditJobInput<Payload>): Promise<AuditJob<Payload>>;
  fail(input: FailAuditJobInput): Promise<AuditJob<Payload>>;
  get(jobId: string): Promise<AuditJob<Payload> | null>;
}

export interface AuditBatchContext<Payload = unknown> {
  job: AuditJob<Payload>;
  workerId: string;
  renewLease(): Promise<void>;
}

export interface AuditBatchResult<Payload = unknown> {
  done: boolean;
  nextPayload?: Payload;
}

export type AuditBatchHandler<Payload = unknown> = (
  context: AuditBatchContext<Payload>,
) => Promise<AuditBatchResult<Payload>>;

export interface AuditJobRunnerOptions<Payload = unknown> {
  repository: AuditJobRepository<Payload>;
  processBatch: AuditBatchHandler<Payload>;
  workerId: string;
  leaseMs?: number;
  now?: () => Date;
  createJobId?: () => string;
}

export type AuditJobRunOutcome<Payload = unknown> =
  | { status: 'idle' }
  | { status: 'completed' | 'queued' | 'failed'; job: AuditJob<Payload> };
