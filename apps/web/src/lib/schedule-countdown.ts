/**
 * Returns the number of whole seconds until the next quarter-hour boundary
 * in the shared Europe/Kyiv worker schedule.
 *
 * At an exact boundary, the next boundary is 15 minutes away. This keeps the
 * countdown cycling while Vercel's scheduled invocation is delayed or queued.
 */
export function getSecondsUntilNextQuarterHour(now: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Kyiv',
    minute: '2-digit',
    second: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 0);
  const second = Number(parts.find((part) => part.type === 'second')?.value ?? 0);
  const minuteRemainder = minute % 15;

  return (15 - minuteRemainder) * 60 - second;
}
