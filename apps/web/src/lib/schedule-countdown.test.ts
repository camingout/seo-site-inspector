import { describe, expect, it } from 'vitest';
import { getSecondsUntilNextQuarterHour } from './schedule-countdown.js';

describe('worker schedule countdown', () => {
  it('counts down to the next Europe/Kyiv quarter-hour boundary', () => {
    // 12:14:59 in Kyiv (UTC+2 during winter).
    expect(getSecondsUntilNextQuarterHour(new Date('2026-12-30T10:14:59.000Z'))).toBe(1);
  });

  it.each([
    ['12:15', '2026-12-30T10:15:00.000Z'],
    ['12:30', '2026-12-30T10:30:00.000Z'],
    ['12:45', '2026-12-30T10:45:00.000Z'],
    ['13:00', '2026-12-30T11:00:00.000Z'],
  ])('starts a fresh 15-minute countdown at the %s boundary', (_label, iso) => {
    expect(getSecondsUntilNextQuarterHour(new Date(iso))).toBe(15 * 60);
  });

  it('does not get stuck at zero after crossing a boundary', () => {
    const beforeBoundary = getSecondsUntilNextQuarterHour(new Date('2026-12-30T10:14:59.000Z'));
    const atBoundary = getSecondsUntilNextQuarterHour(new Date('2026-12-30T10:15:00.000Z'));
    const afterBoundary = getSecondsUntilNextQuarterHour(new Date('2026-12-30T10:15:01.000Z'));

    expect(beforeBoundary).toBe(1);
    expect(atBoundary).toBe(900);
    expect(afterBoundary).toBe(899);
  });

  it('uses the Kyiv timezone during daylight saving time', () => {
    // 12:14:59 in Kyiv (UTC+3 during summer).
    expect(getSecondsUntilNextQuarterHour(new Date('2026-07-15T09:14:59.000Z'))).toBe(1);
  });
});
