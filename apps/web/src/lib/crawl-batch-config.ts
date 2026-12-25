/**
 * Bound each queue's page-fetch work to about 45 seconds. The worker endpoint
 * processes legacy, Express, and Full queues sequentially in one Vercel
 * invocation, so a multi-minute allowance per queue can exceed the 300-second
 * function limit before persistence and report finalization have completed.
 */
export function resolveSafeCrawlBatchSize(
  configuredBatchSize: number,
  concurrency: number,
  timeoutMs: number,
): number {
  const safeConcurrency = Number.isSafeInteger(concurrency)
    ? Math.max(1, Math.min(concurrency, 10))
    : 1;
  const safeTimeoutMs = Number.isSafeInteger(timeoutMs)
    ? Math.max(1_000, Math.min(timeoutMs, 60_000))
    : 15_000;
  const maximumPagesPerWorker = Math.max(1, Math.floor(45_000 / safeTimeoutMs));
  return Math.max(1, Math.min(configuredBatchSize, safeConcurrency * maximumPagesPerWorker));
}
