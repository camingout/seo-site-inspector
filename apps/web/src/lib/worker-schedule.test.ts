import { describe, expect, it } from 'vitest';
import { getWorkerScheduleState } from './worker-schedule';

const minute = 60_000;

describe('getWorkerScheduleState', () => {
  it('counts down to the next shared-worker 15-minute slot', () => {
    const queuedAt = new Date(10 * minute).toISOString();
    expect(getWorkerScheduleState(14 * minute, queuedAt, 15)).toEqual({
      phase: 'countdown',
      seconds: 60,
    });
  });

  it('counts down to the next Pro priority slot on the 30-minute cadence', () => {
    const queuedAt = new Date(20 * minute).toISOString();
    expect(getWorkerScheduleState(29 * minute, queuedAt, 30)).toEqual({
      phase: 'countdown',
      seconds: 60,
    });
  });

  it('shows elapsed wait after the scheduled slot instead of freezing at zero', () => {
    const queuedAt = new Date(10 * minute).toISOString();
    expect(getWorkerScheduleState(16 * minute + 12_000, queuedAt, 15)).toEqual({
      phase: 'waiting',
      seconds: 72,
    });
  });

  it('uses the next slot when the job is queued exactly on a boundary', () => {
    const queuedAt = new Date(15 * minute).toISOString();
    expect(getWorkerScheduleState(15 * minute, queuedAt, 15)).toEqual({
      phase: 'countdown',
      seconds: 900,
    });
  });

  it('returns null for an invalid queued timestamp', () => {
    expect(getWorkerScheduleState(0, 'not-a-date', 15)).toBeNull();
  });
});
