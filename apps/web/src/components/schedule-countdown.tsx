'use client';

import { useEffect, useState } from 'react';
import { getSecondsUntilNextQuarterHour } from '@/lib/schedule-countdown';

/** Client-only countdown to the shared Europe/Kyiv quarter-hour Schedule. */
export default function ScheduleCountdown() {
  const [secondsRemaining, setSecondsRemaining] = useState<number | null>(null);

  useEffect(() => {
    const update = () => {
      setSecondsRemaining(getSecondsUntilNextQuarterHour(new Date()));
    };

    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const waiting = secondsRemaining === null;
  const label = waiting
    ? '—'
    : String(Math.floor(secondsRemaining / 60)).padStart(2, '0') +
      ':' +
      String(secondsRemaining % 60).padStart(2, '0');

  return (
    <span
      className="absolute bottom-3 right-3 text-[10px] tabular-nums text-slate-500"
      title="До наступного спільного запуску worker за розкладом Europe/Kyiv; час орієнтовний"
      aria-label="До наступного планового запуску worker"
    >
      ◷ {label}
    </span>
  );
}
