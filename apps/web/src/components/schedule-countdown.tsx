'use client';

import { useEffect, useRef, useState } from 'react';

/** Client-only countdown to the shared Europe/Kyiv quarter-hour Schedule. */
// prettier-ignore
export default function ScheduleCountdown() {
  const [secondsRemaining, setSecondsRemaining] = useState<number | null>(null);
  const waitingForWorkerRef = useRef(false);

  useEffect(() => {
    const update = () => {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Kyiv',
        minute: '2-digit',
        second: '2-digit',
        hour: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(new Date());
      const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 0);
      const second = Number(parts.find((part) => part.type === 'second')?.value ?? 0);
      const minuteRemainder = minute % 15;
      const remaining = (15 - minuteRemainder) * 60 - second;

      // Once the planned boundary is reached, don't pretend the worker has
      // started. The schedule can be delayed by Vercel; refresh to re-arm it.
      if (minuteRemainder === 0 || remaining <= 0) waitingForWorkerRef.current = true;
      setSecondsRemaining(waitingForWorkerRef.current ? 0 : remaining);
    };

    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const waiting = secondsRemaining === null || secondsRemaining === 0;
  const label = waiting
    ? 'Очікуємо запуск'
    : String(Math.floor(secondsRemaining / 60)).padStart(2, '0') + ':' +
      String(secondsRemaining % 60).padStart(2, '0');

  return (
    <span
      className="absolute right-3 top-3 text-[10px] tabular-nums text-slate-500"
      title="До наступного спільного запуску worker за розкладом Europe/Kyiv; час орієнтовний"
      aria-label={
        waiting ? 'Очікуємо запуск worker за розкладом' : 'До наступного планового запуску worker'
      }
    >
      ◷ {label}
    </span>
  );
}
