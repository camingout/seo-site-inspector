'use client';

import { useState } from 'react';
import AuditWorkspace from './audit-workspace';
import ProRouteWorkspace from './pro-route-workspace';

type WorkspaceMode = 'standard' | 'dependencies';

export default function AnalysisWorkspace() {
  const [mode, setMode] = useState<WorkspaceMode>('standard');

  return (
    <div className="min-w-0">
      <div className="mb-5 rounded-2xl border border-border bg-surface-1 p-2">
        <div className="grid grid-cols-2 gap-2" role="tablist" aria-label="Тип аналізу">
          <button
            type="button"
            role="tab"
            id="standard-analysis-tab"
            aria-selected={mode === 'standard'}
            aria-controls="standard-analysis-panel"
            onClick={() => setMode('standard')}
            className={
              mode === 'standard'
                ? 'flex min-h-[4.5rem] items-center justify-center rounded-xl border border-accent bg-accent px-3 py-3 text-center text-sm font-semibold leading-5 text-accent-contrast shadow-sm transition'
                : 'flex min-h-[4.5rem] items-center justify-center rounded-xl border border-border bg-surface-2 px-3 py-3 text-center text-sm font-medium leading-5 text-text-secondary transition hover:border-border-strong hover:bg-surface-3 hover:text-text-primary'
            }
          >
            Звичайний аудит
          </button>
          <button
            type="button"
            role="tab"
            id="dependencies-analysis-tab"
            aria-selected={mode === 'dependencies'}
            aria-controls="dependencies-analysis-panel"
            onClick={() => setMode('dependencies')}
            className={
              mode === 'dependencies'
                ? 'flex min-h-[4.5rem] items-center justify-center rounded-xl border border-accent bg-accent px-3 py-3 text-center text-sm font-semibold leading-5 text-accent-contrast shadow-sm transition'
                : 'flex min-h-[4.5rem] items-center justify-center rounded-xl border border-border bg-surface-2 px-3 py-3 text-center text-sm font-medium leading-5 text-text-secondary transition hover:border-border-strong hover:bg-surface-3 hover:text-text-primary'
            }
          >
            Аналіз SEO-залежностей
          </button>
        </div>
        <p className="px-2 pb-1 pt-3 text-xs leading-5 text-text-muted">
          Обери режим аналізу. Активні завдання продовжують виконуватися під час перемикання
          вкладок.
        </p>
      </div>

      <section
        id="standard-analysis-panel"
        role="tabpanel"
        aria-labelledby="standard-analysis-tab"
        hidden={mode !== 'standard'}
        className="min-w-0"
      >
        <AuditWorkspace />
      </section>
      <section
        id="dependencies-analysis-panel"
        role="tabpanel"
        aria-labelledby="dependencies-analysis-tab"
        hidden={mode !== 'dependencies'}
        className="min-w-0"
      >
        <ProRouteWorkspace />
      </section>
    </div>
  );
}
