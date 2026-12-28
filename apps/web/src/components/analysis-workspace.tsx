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
                ? 'min-h-12 cursor-pointer rounded-xl border border-accent bg-accent px-3 py-3 text-sm font-semibold text-accent-contrast shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2'
                : 'min-h-12 cursor-pointer rounded-xl border border-border bg-surface-2 px-3 py-3 text-sm font-semibold text-text-primary shadow-sm transition-colors hover:bg-surface-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2'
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
                ? 'min-h-12 cursor-pointer rounded-xl border border-accent bg-accent px-3 py-3 text-sm font-semibold text-accent-contrast shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2'
                : 'min-h-12 cursor-pointer rounded-xl border border-border bg-surface-2 px-3 py-3 text-sm font-semibold text-text-primary shadow-sm transition-colors hover:bg-surface-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2'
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
