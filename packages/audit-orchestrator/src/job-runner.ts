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
  private readonly heartbeatIntervalMs: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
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
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? Math.floor(this.leaseMs / 3);
    if (!Number.isInteger(this.heartbeatIntervalMs) || this.heartbeatIntervalMs < 1 ||
        this.heartbeatIntervalMs >= this.leaseMs) {
      throw new RangeError('heartbeatIntervalMs must be an integer greater than 0 and less than leaseMs');
    }
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 1_000;
    this.retryMaxDelayMs = options.retryMaxDelayMs ?? 60_000;
    if (!Number.isInteger(this.retryBaseDelayMs) || this.retryBaseDelayMs < 1 ||
        !Number.isInteger(this.retryMaxDelayMs) || this.retryMaxDelayMs < this.retryBaseDelayMs ||
        this.retryMaxDelayMs > 3_600_000) {
      throw new RangeError('Retry delays must be integers with 1 <= retryBaseDelayMs <= retryMaxDelayMs <= 3600000');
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

    // The repository owns lease creation. Keep its token as the fencing token.
    const leaseToken = claimed.leaseToken;
    if (!leaseToken) throw new Error('Repository returned a processing job without a lease token');

    const abortController = new AbortController();
    let heartbeatError: unknown;
    let heartbeatFailed = false;
    let renewalInFlight: Promise<void> | null = null;
    const renewLease = async (): Promise<void> => {
      if (heartbeatFailed) throw heartbeatError;
      if (renewalInFlight) return renewalInFlight;
      renewalInFlight = this.repository.renewLease({
        jobId: claimed.id,
        leaseToken,
        workerId: this.workerId,
        now: this.now().toISOString(),
        leaseMs: this.leaseMs,
      }).then(() => undefined).catch((error: unknown) => {
        if (!heartbeatFailed) {
          heartbeatFailed = true;
          heartbeatError = error;
          abortController.abort(error);
        }
        throw error;
      }).finally(() => {
        renewalInFlight = null;
      });
      return renewalInFlight;
    };

    const heartbeat = setInterval(() => {
      void renewLease().catch(() => {
        // Preserve the first lease error; it is checked before batch commit.
      });
    }, this.heartbeatIntervalMs);
    if (typeof heartbeat === 'object' && 'unref' in heartbeat) heartbeat.unref();

    try {
      const result = await this.processBatch({
        job: claimed,
        workerId: this.workerId,
        renewLease,
        signal: abortController.signal,
      });

      clearInterval(heartbeat);
      if (renewalInFlight) await renewalInFlight;
      if (heartbeatFailed) throw heartbeatError;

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
      abortController.abort(error);
      clearInterval(heartbeat);
      if (renewalInFlight) {
        try { await renewalInFlight; } catch { /* Keep the original batch/lease error. */ }
      }
      const message = error instanceof Error ? error.message : 'Unknown batch processing error';
      const now = this.now();
      const exponent = Math.min(Math.max(claimed.attempts - 1, 0), 30);
      const retryDelayMs = Math.min(this.retryBaseDelayMs * (2 ** exponent), this.retryMaxDelayMs);
      const retryAt = new Date(Math.min(8_640_000_000_000_000, now.getTime() + retryDelayMs)).toISOString();
      const job = await this.repository.fail({
        jobId: claimed.id,
        leaseToken,
        now: now.toISOString(),
        retryAt,
        error: message,
      });
      return { status: job.status === 'failed' ? 'failed' : 'queued', job };
    }
  }
}
