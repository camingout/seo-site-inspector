/**
 * Keep the worst-case page-fetch portion of one invocation below three minutes.
 * This reserves at least two minutes of the Vercel 300-second function budget for
 * parsing, persistence, finalization, and connection cleanup.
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
  const maximumPagesPerWorker = Math.max(1, Math.floor(180_000 / safeTimeoutMs));
  return Math.max(1, Math.min(configuredBatchSize, safeConcurrency * maximumPagesPerWorker));
}
