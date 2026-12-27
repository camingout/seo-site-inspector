'use client';

import { useEffect, useState } from 'react';
import { getWorkerScheduleState } from '@/lib/worker-schedule';

interface ScheduleCountdownProps {
  queuedAt: string;
  cadenceMinutes?: 15 | 30;
  label?: string;
  className?: string;
}

function formatDuration(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0');
}

/** Shows the next scheduled worker slot, then elapsed wait until the job is claimed. */
export default function ScheduleCountdown({
  queuedAt,
  cadenceMinutes = 15,
  label = 'Наступний запуск Worker',
  className = 'absolute right-3 top-3 text-[10px] tabular-nums text-slate-500',
}: ScheduleCountdownProps) {
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const schedule = now === null
    ? null
    : getWorkerScheduleState(now, queuedAt, cadenceMinutes);

  const text = schedule === null
    ? 'Розраховуємо час…'
    : schedule.phase === 'countdown'
      ? label + ' орієнтовно через ' + formatDuration(schedule.seconds)
      : 'Очікуємо запуск Worker · +' + formatDuration(schedule.seconds);

  return (
    <span
      className={className}
      title="Розклад є орієнтиром: фактичний запуск може затриматися через Vercel або завантаженість черг."
    >
      ◷ {text}
    </span>
  );
}
