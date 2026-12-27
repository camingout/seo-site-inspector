export type WorkerScheduleState = {
  phase: 'countdown' | 'waiting';
  seconds: number;
};

/**
 * Calculates time until the first scheduled slot after a job was queued.
 * Pro's priority slot is every 30 minutes; the shared worker runs every 15.
 */
export function getWorkerScheduleState(
  nowMs: number,
  queuedAt: string,
  cadenceMinutes: 15 | 30 = 15,
): WorkerScheduleState | null {
  const queuedAtMs = Date.parse(queuedAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(queuedAtMs)) return null;

  const cadenceMs = cadenceMinutes * 60_000;
  const scheduledAt = (Math.floor(queuedAtMs / cadenceMs) + 1) * cadenceMs;

  if (nowMs < scheduledAt) {
    return {
      phase: 'countdown',
      seconds: Math.ceil((scheduledAt - nowMs) / 1000),
    };
  }

  return {
    phase: 'waiting',
    seconds: Math.floor((nowMs - scheduledAt) / 1000),
  };
}
