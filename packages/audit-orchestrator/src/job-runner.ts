import type {
  AuditBatchHandler,
  AuditJobRepository,
  AuditJobRunOutcome,
  AuditJobRunnerOptions,
} from './job-types.js';

export class AuditJobRunner<Payload = unknown, Output = unknown> {
  private readonly repository: AuditJobRepository<Payload, Output>;
  private readonly processBatch: AuditBatchHandler<Payload, Output>;
  private readonly workerId: string;
  private readonly leaseMs: number;
  private readonly now: () => Date;
  private readonly createJobId: () => string;

  constructor(options: AuditJobRunnerOptions<Payload, Output>) {
    if (!options.workerId.trim()) throw new TypeError('workerId must be non-empty');
    this.repository = options.repository;
    this.processBatch = options.processBatch;
    this.workerId = options.workerId;
    this.leaseMs = options.leaseMs ?? 60_000;
    if (!Number.isInteger(this.leaseMs) || this.leaseMs < 1_000 || this.leaseMs > 3_600_000) {
      throw new RangeError('leaseMs must be between 1000 and 3600000');
    }
    this.now = options.now ?? (() => new Date());
    this.createJobId = options.createJobId ?? (() => globalThis.crypto.randomUUID());
  }

  /** Claims and processes exactly one bounded batch; safe to invoke from a short-lived worker. */
  async runNextBatch(): Promise<AuditJobRunOutcome<Payload>> {
    const claimed = await this.repository.claimNext({
      workerId: this.workerId,
      now: this.now().toISOString(),
      leaseMs: this.leaseMs,
    });
    if (!claimed) return { status: 'idle' };

    // Replace repository-generated lease with a runner-generated token is unsafe;
    // repository owns lease creation. Keep the claimed token as the fencing token.
    const leaseToken = claimed.leaseToken;
    if (!leaseToken) throw new Error('Repository returned a processing job without a lease token');

    try {
      const result = await this.processBatch({
        job: claimed,
        workerId: this.workerId,
        renewLease: async () => {
          await this.repository.renewLease({
            jobId: claimed.id,
            leaseToken,
            workerId: this.workerId,
            now: this.now().toISOString(),
            leaseMs: this.leaseMs,
          });
        },
      });
      const job = await this.repository.completeBatch({
        jobId: claimed.id,
        leaseToken,
        now: this.now().toISOString(),
        done: result.done,
        ...(result.output !== undefined ? { output: result.output } : {}),
        ...(result.nextPayload !== undefined ? { nextPayload: result.nextPayload } : {}),
        ...(!result.done ? { nextJobId: this.createJobId() } : {}),
      });
      return { status: job.status === 'completed' ? 'completed' : job.status === 'failed' ? 'failed' : 'queued', job };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown batch processing error';
      const job = await this.repository.fail({
        jobId: claimed.id,
        leaseToken,
        now: this.now().toISOString(),
        error: message,
      });
      return { status: job.status === 'failed' ? 'failed' : 'queued', job };
    }
  }
}
