import type {
  AuditJob,
  AuditJobRepository,
  ClaimAuditJobInput,
  CompleteAuditJobInput,
  EnqueueAuditJobInput,
  FailAuditJobInput,
  RenewAuditJobLeaseInput,
} from './job-types.js';

/** Test/development adapter only; it is not shared across processes or restarts. */
export class InMemoryAuditJobRepository<Payload = unknown, Output = unknown> implements AuditJobRepository<Payload, Output> {
  private readonly outputs = new Map<string, Output[]>();
  private readonly jobs = new Map<string, AuditJob<Payload>>();

  async enqueue(input: EnqueueAuditJobInput<Payload, Output>): Promise<AuditJob<Payload>> {
    if (this.jobs.has(input.id)) throw new Error(`Audit job already exists: ${input.id}`);
    if ([...this.jobs.values()].some((job) => job.auditId === input.auditId && job.batchNumber === 1)) {
      throw new Error(`Audit batch already exists: ${input.auditId}/1`);
    }
    const createdAt = input.createdAt ?? new Date().toISOString();
    const availableAt = input.availableAt ?? createdAt;
    if (!Number.isFinite(Date.parse(createdAt)) || !Number.isFinite(Date.parse(availableAt))) {
      throw new TypeError('createdAt and availableAt must be valid timestamps');
    }
    const maxAttempts = input.maxAttempts ?? 3;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) {
      throw new RangeError('maxAttempts must be an integer between 1 and 100');
    }
    const initialOutput = input.initialOutput === undefined ? undefined : structuredClone(input.initialOutput);
    const job: AuditJob<Payload> = {
      id: input.id,
      auditId: input.auditId,
      batchNumber: 1,
      status: 'queued',
      payload: structuredClone(input.payload),
      attempts: 0,
      maxAttempts,
      availableAt,
      leaseToken: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      lastError: null,
      createdAt,
      updatedAt: createdAt,
      completedAt: null,
    };
    this.jobs.set(job.id, job);
    if (initialOutput !== undefined) this.outputs.set(job.id, [initialOutput]);
    return structuredClone(job);
  }

  async claimNext(input: ClaimAuditJobInput): Promise<AuditJob<Payload> | null> {
    const now = Date.parse(input.now);
    if (!Number.isFinite(now)) throw new TypeError('now must be a valid timestamp');
    if (!input.workerId.trim()) throw new TypeError('workerId must be non-empty');
    if (!Number.isInteger(input.leaseMs) || input.leaseMs < 1_000 || input.leaseMs > 3_600_000) {
      throw new RangeError('leaseMs must be between 1000 and 3600000');
    }

    // Compute the expiry before mutating any job. A valid Date can still
    // overflow when the lease duration is added near the Date range boundary.
    const leaseExpiresAt = new Date(now + input.leaseMs);
    if (!Number.isFinite(leaseExpiresAt.getTime())) {
      throw new RangeError('Lease expiry is outside the supported timestamp range');
    }

    for (const job of this.jobs.values()) {
      const expired = job.status === 'processing' && job.leaseExpiresAt !== null &&
        Date.parse(job.leaseExpiresAt) <= now;
      if (expired && job.attempts >= job.maxAttempts) {
        job.status = 'failed';
        job.lastError = job.lastError ?? 'Worker lease expired after maximum attempts';
        job.leaseToken = null;
        job.leaseOwner = null;
        job.leaseExpiresAt = null;
        job.updatedAt = input.now;
      }
    }

    const candidate = [...this.jobs.values()]
      .filter((job) => {
        const expired = job.status === 'processing' &&
          job.leaseExpiresAt !== null && Date.parse(job.leaseExpiresAt) <= now;
        return job.status === 'queued' && Date.parse(job.availableAt) <= now || expired;
      })
      .sort((a, b) => Date.parse(a.availableAt) - Date.parse(b.availableAt) ||
        a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
    if (!candidate) return null;

    candidate.status = 'processing';
    candidate.attempts += 1;
    candidate.leaseToken = globalThis.crypto.randomUUID();
    candidate.leaseOwner = input.workerId;
    candidate.leaseExpiresAt = leaseExpiresAt.toISOString();
    candidate.updatedAt = input.now;
    return structuredClone(candidate);
  }

  async isLeaseActive(input: { jobId: string; leaseToken: string; workerId: string; now: string }): Promise<boolean> {
    const job = this.jobs.get(input.jobId);
    const now = Date.parse(input.now);
    if (!Number.isFinite(now)) throw new TypeError('now must be a valid timestamp');
    return Boolean(job && job.status === 'processing' && job.leaseToken === input.leaseToken &&
      job.leaseOwner === input.workerId && job.leaseExpiresAt !== null && Date.parse(job.leaseExpiresAt) > now);
  }

  async renewLease(input: RenewAuditJobLeaseInput): Promise<AuditJob<Payload>> {
    const job = this.requireLease(input.jobId, input.leaseToken);
    if (job.leaseOwner !== input.workerId) throw new Error('Audit job lease owner mismatch');
    const now = Date.parse(input.now);
    if (!Number.isFinite(now) || !Number.isInteger(input.leaseMs) ||
        input.leaseMs < 1_000 || input.leaseMs > 3_600_000) {
      throw new RangeError('Invalid lease renewal timestamp or duration');
    }
    if (job.leaseExpiresAt === null || Date.parse(job.leaseExpiresAt) <= now) {
      throw new Error('Audit job lease has expired');
    }
    job.leaseExpiresAt = new Date(now + input.leaseMs).toISOString();
    job.updatedAt = input.now;
    return structuredClone(job);
  }

  async completeBatch(input: CompleteAuditJobInput<Payload, Output>): Promise<AuditJob<Payload>> {
    const job = this.requireLease(input.jobId, input.leaseToken);
    const now = Date.parse(input.now);
    if (!Number.isFinite(now) || job.leaseExpiresAt === null || Date.parse(job.leaseExpiresAt) <= now) {
      throw new Error('Audit job lease has expired');
    }
    if (!input.done && input.nextPayload === undefined) {
      throw new TypeError('nextPayload is required when a batch is not complete');
    }
    if (!input.done && (!input.nextJobId?.trim() || this.jobs.has(input.nextJobId))) {
      throw new TypeError('A unique nextJobId is required when a batch is not complete');
    }
    if (!input.done && [...this.jobs.values()].some(
      (existing) => existing.auditId === job.auditId && existing.batchNumber === job.batchNumber + 1,
    )) {
      throw new Error(`Audit batch already exists: ${job.auditId}/${job.batchNumber + 1}`);
    }

    // Prepare the continuation payload before mutating the current batch. A
    // clone failure must leave the active lease and batch state untouched.
    const nextPayload = input.done ? undefined : structuredClone(input.nextPayload as Payload);
    const output = input.output === undefined ? undefined : structuredClone(input.output);

    // Each batch is an immutable history row. Complete this lease-owned batch,
    // then create a distinct queued row for its continuation.
    job.status = 'completed';
    job.completedAt = input.now;
    job.updatedAt = input.now;
    job.leaseToken = null;
    job.leaseOwner = null;
    job.leaseExpiresAt = null;
    job.lastError = null;
    if (output !== undefined) this.outputs.set(job.id, [...(this.outputs.get(job.id) ?? []), output]);

    if (input.done) return structuredClone(job);

    const nextJob: AuditJob<Payload> = {
      ...job,
      id: input.nextJobId!,
      batchNumber: job.batchNumber + 1,
      status: 'queued',
      payload: nextPayload as Payload,
      attempts: 0,
      availableAt: input.now,
      leaseToken: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      lastError: null,
      createdAt: input.now,
      updatedAt: input.now,
      completedAt: null,
    };
    this.jobs.set(nextJob.id, nextJob);
    return structuredClone(nextJob);
  }

  async fail(input: FailAuditJobInput): Promise<AuditJob<Payload>> {
    const job = this.requireLease(input.jobId, input.leaseToken);
    if (!input.error.trim()) throw new TypeError('error must be non-empty');
    const now = Date.parse(input.now);
    if (!Number.isFinite(now)) throw new TypeError('now must be a valid timestamp');
    if (input.retryAt !== undefined && !Number.isFinite(Date.parse(input.retryAt))) {
      throw new TypeError('retryAt must be a valid timestamp');
    }
    if (job.leaseExpiresAt === null || Date.parse(job.leaseExpiresAt) <= now) {
      throw new Error('Audit job lease has expired');
    }
    job.lastError = input.error;
    job.updatedAt = input.now;
    job.leaseToken = null;
    job.leaseOwner = null;
    job.leaseExpiresAt = null;
    if (job.attempts >= job.maxAttempts) {
      job.status = 'failed';
    } else {
      job.status = 'queued';
      job.availableAt = input.retryAt ?? input.now;
    }
    return structuredClone(job);
  }

  async getOutputs(jobId: string): Promise<Output[]> {
    return structuredClone(this.outputs.get(jobId) ?? []);
  }

  async get(jobId: string): Promise<AuditJob<Payload> | null> {
    const job = this.jobs.get(jobId);
    return job ? structuredClone(job) : null;
  }

  private requireLease(jobId: string, leaseToken: string): AuditJob<Payload> {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== 'processing' || job.leaseToken !== leaseToken) {
      throw new Error('Audit job lease is no longer valid');
    }
    return job;
  }
}
