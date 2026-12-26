'use client';

import { useEffect, useState } from 'react';

type SeverityCounts = {
  critical: number;
  error: number;
  warning: number;
  notice: number;
  recommendation: number;
};

interface MainResultReport {
  reportKind: 'provisional_express' | 'final_full';
  generatedAt: string;
  audit: { crawledPages: number };
  summary: { findingGroups: number };
  healthScore: { overallScore: number | null; coverage: number };
  severityCounts: SeverityCounts;
}

interface ComparisonResponse {
  comparison: {
    compatibility: 'comparable' | 'different_scope';
    scopeNote: string | null;
    scoreDelta: number | null;
    previousAudit: { createdAt: string; score: number | null; crawledPages: number; reportKind: string };
    currentAudit: { crawledPages: number; reportKind: string };
    severityCounts: {
      previous: Record<string, number>;
      current: Record<string, number>;
      delta: Record<string, number>;
    };
    counts: { resolved: number; new: number; persisting: number; unknown: number; changed: number };
    findings: Array<{ status: 'resolved' | 'new' | 'persisting' | 'changed' | 'unknown'; check: string; category: string; severity: string; message: string; previousUrls: number; currentUrls: number; resolvedUrls: number; newUrls: number }>;
  } | null;
  message?: string;
  error?: string;
}

interface LoadedReportState {
  key: string;
  report: MainResultReport | null;
  loading: boolean;
  error: string | null;
}

function ukrainianPlural(
  count: number,
  forms: [singular: string, paucal: string, plural: string],
): string {
  const absolute = Math.abs(count);
  const lastTwo = absolute % 100;
  const lastOne = absolute % 10;

  if (lastOne === 1 && lastTwo !== 11) return forms[0];
  if (lastOne >= 2 && lastOne <= 4 && (lastTwo < 12 || lastTwo > 14)) return forms[1];
  return forms[2];
}

function formatIssueSummary(counts: SeverityCounts): string {
  if (counts.critical === 0 && counts.error === 0 && counts.warning === 0) {
    return 'Проблем не виявлено. Чудовий результат!';
  }

  return [
    counts.critical + ' ' + ukrainianPlural(counts.critical, ['критична проблема', 'критичні проблеми', 'критичних проблем']),
    counts.error + ' ' + ukrainianPlural(counts.error, ['помилка', 'помилки', 'помилок']),
    counts.warning + ' ' + ukrainianPlural(counts.warning, ['попередження', 'попередження', 'попереджень']),
  ].join(', ').replace(/, ([^,]*)$/, ' та $1').replace(/^/, 'Виявлено: ');
}

export default function MainAuditResult({
  auditId,
  hasReport,
  reportKind,
  siteUrl,
}: {
  auditId: string | null;
  hasReport: boolean;
  reportKind: 'provisional_express' | 'final_full' | null;
  siteUrl: string | null;
}) {
  const [loadedState, setLoadedState] = useState<LoadedReportState | null>(null);
  const [comparison, setComparison] = useState<ComparisonResponse | null>(null);
  const [comparisonLoading, setComparisonLoading] = useState(false);
  const [comparisonError, setComparisonError] = useState<string | null>(null);
  const reportKey = auditId && hasReport ? `${auditId}:${reportKind ?? 'unknown'}` : null;

  useEffect(() => {
    if (!auditId || !hasReport || !reportKey) return;

    const controller = new AbortController();
    let timer: ReturnType<typeof setInterval> | undefined;
    let cancelled = false;

    const load = async () => {
      try {
        const response = await fetch(
          '/api/audits/' + encodeURIComponent(auditId) + '/report?page=1&pageSize=1',
          {
            cache: 'no-store',
            signal: controller.signal,
          },
        );
        const payload = (await response.json()) as MainResultReport | { error?: string };
        if (!response.ok) {
          throw new Error(
            'error' in payload && payload.error
              ? payload.error
              : 'Не вдалося завантажити головний результат',
          );
        }
        if (cancelled) return;
        setLoadedState({
          key: reportKey,
          report: payload as MainResultReport,
          loading: false,
          error: null,
        });
      } catch (cause) {
        if (cancelled || controller.signal.aborted) return;
        setLoadedState((current) => ({
          key: reportKey,
          report: current?.key === reportKey ? current.report : null,
          loading: false,
          error: cause instanceof Error
            ? cause.message
            : 'Не вдалося завантажити головний результат',
        }));
      }
    };

    void load();
    if (reportKind === 'provisional_express') {
      timer = setInterval(() => {
        void load();
      }, 10_000);
    }

    return () => {
      cancelled = true;
      controller.abort();
      if (timer) clearInterval(timer);
    };
  }, [auditId, hasReport, reportKind, reportKey]);

  useEffect(() => {
    if (!auditId || !hasReport || !reportKey) {
      setComparison(null);
      return;
    }
    const controller = new AbortController();
    setComparisonLoading(true);
    setComparisonError(null);
    setComparison(null);
    fetch('/api/audits/' + encodeURIComponent(auditId) + '/comparison', {
      cache: 'no-store',
      signal: controller.signal,
    }).then(async (response) => {
      const payload = await response.json() as ComparisonResponse;
      if (!response.ok) throw new Error(payload.error ?? 'Не вдалося порівняти аудити');
      if (!controller.signal.aborted) setComparison(payload);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setComparisonError(cause instanceof Error ? cause.message : 'Не вдалося порівняти аудити');
    }).finally(() => {
      if (!controller.signal.aborted) setComparisonLoading(false);
    });
    return () => controller.abort();
  }, [auditId, hasReport, reportKey]);

  const activeState = reportKey && loadedState?.key === reportKey ? loadedState : null;
  const report = activeState?.report ?? null;
  const loading = reportKey !== null && (activeState?.loading ?? true);
  const error = activeState?.error ?? null;
  const score = report?.healthScore.overallScore;

  return (
    <>
    <section
      id="main-audit-result"
      aria-live="polite"
      className="scroll-mt-24 min-w-0 rounded-xl border border-border bg-surface-1 p-4 sm:p-5 lg:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-xs font-semibold tracking-[0.16em] text-accent uppercase">
          Результат аудиту
        </p>
        {siteUrl ? <p className="max-w-full break-all rounded-lg border border-accent/25 bg-surface-2 px-3 py-2 text-sm font-semibold text-text-primary">Сайт: {siteUrl}</p> : null}
      </div>
      {!auditId ? (
        <div className="mt-5 flex min-h-44 flex-col justify-center rounded-xl border border-dashed border-slate-700 bg-slate-950/40 p-5">
          <h2 className="text-lg font-semibold text-slate-200">
            Результат з’явиться після першого аудиту
          </h2>
          <p className="mt-2 text-sm leading-6 text-slate-400">
            Введіть адресу сайту у формі ліворуч і запустіть перевірку. Тут будуть Health Score та
            найважливіші висновки.
          </p>
        </div>
      ) : !hasReport ? (
        <div className="mt-5 flex min-h-44 flex-col justify-center rounded-xl border border-dashed border-slate-700 bg-slate-950/40 p-5">
          <h2 className="text-lg font-semibold text-slate-200">Готуємо результат аудиту</h2>
          <p className="mt-2 text-sm leading-6 text-slate-400">
            Щойно буде сформовано перший звіт, тут з’явиться загальна оцінка сайту. Для великих
            сайтів спочатку може з’явитися попередній результат Express Audit.
          </p>
        </div>
      ) : loading && !report ? (
        <p className="mt-5 text-sm text-slate-400">Завантажуємо головний результат…</p>
      ) : error ? (
        <p
          role="alert"
          className="mt-5 rounded-xl border border-rose-900 bg-rose-950/40 p-3 text-sm text-rose-200"
        >
          {error}
        </p>
      ) : report ? (
        <div className="mt-5 space-y-4">
          {report.reportKind === 'provisional_express' ? (
            <p className="rounded-lg border border-amber-800 bg-amber-950/30 p-3 text-sm leading-5 text-amber-200">
              Попередній результат Express Audit. Повний аудит ще виконується; оцінка може
              змінитися.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-border bg-canvas p-4">
            <div className="min-w-0">
              <p className="text-sm text-slate-400">Health Score</p>
              <p className="mt-1 text-sm text-slate-300">
                {score == null
                  ? 'Недостатньо даних'
                  : score >= 90
                    ? 'Дуже добре'
                    : score >= 70
                      ? 'Є що покращити'
                      : 'Потрібні виправлення'}
              </p>
              <p className="mt-2 text-xs text-slate-500">
                Покриття перевірок: {Math.round(report.healthScore.coverage)}%
              </p>
            {comparison?.comparison ? (
              <p className="mt-2 text-xs text-slate-400">
                Попередній результат: {comparison.comparison.previousAudit.score == null ? "—" : Math.round(comparison.comparison.previousAudit.score)} · Зміна: {comparison.comparison.scoreDelta == null ? "—" : (comparison.comparison.scoreDelta > 0 ? "+" : "") + comparison.comparison.scoreDelta + " балів"}
              </p>
            ) : null}
            </div>
            <p className="text-4xl font-bold tabular-nums text-emerald-300">
              {score == null ? '—' : Math.round(score)}
              <span className="text-lg text-slate-500">/100</span>
            </p>
          </div>
          <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-3">
            <div className="rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
              <p className="text-xs text-rose-200/80">Критичні</p>
              <p className="mt-1 text-2xl font-semibold text-rose-200">
                {report.severityCounts.critical}
              </p>
            </div>
            <div className="rounded-lg border border-orange-900/60 bg-orange-950/20 p-3">
              <p className="text-xs text-orange-200/80">Помилки</p>
              <p className="mt-1 text-2xl font-semibold text-orange-200">
                {report.severityCounts.error}
              </p>
            </div>
            <div className="rounded-lg border border-amber-900/60 bg-amber-950/20 p-3">
              <p className="text-xs text-amber-200/80">Попередження</p>
              <p className="mt-1 text-2xl font-semibold text-amber-200">
                {report.severityCounts.warning}
              </p>
            </div>
          </div>
          <p className="text-sm leading-5 text-slate-400">
            {formatIssueSummary(report.severityCounts)}
          </p>

        </div>
      ) : null}
    </section>
    {(comparisonLoading || comparisonError || comparison?.comparison || comparison?.message) ? (
    <details className="group lg:col-span-2 min-w-0 rounded-xl border border-border bg-surface-1 p-4 sm:p-5 lg:p-6">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-base font-semibold text-slate-100 marker:hidden">
        <span>
          Порівняння з попереднім аудитом
          <span className="ml-2 text-xs font-normal text-slate-500">Натисни, щоб розгорнути деталі</span>
        </span>
        <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="h-5 w-5 shrink-0 text-slate-400 transition-transform duration-200 group-open:rotate-180">
          <path d="m5 7.5 5 5 5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      <div className="mt-4">
          <div className="rounded-xl border border-slate-700 bg-slate-950/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-semibold text-slate-100">Динаміка порівняно з попереднім аудитом</h3>
                <p className="mt-1 text-xs text-slate-500">Автоматичне порівняння з останнім збереженим звітом цього сайту.</p>
              </div>
              {comparison?.comparison ? (
                <span className="text-xs text-slate-400">{new Intl.DateTimeFormat('uk-UA', { dateStyle: 'medium' }).format(new Date(comparison.comparison.previousAudit.createdAt))}</span>
              ) : null}
            </div>
            {comparisonLoading ? <p className="mt-3 text-sm text-slate-400">Порівнюємо з попереднім аудитом…</p> : null}
            {comparisonError ? <p role="alert" className="mt-3 text-sm text-rose-300">{comparisonError}</p> : null}
            {!comparisonLoading && comparison?.message ? <p className="mt-3 text-sm text-slate-400">{comparison.message}</p> : null}
            {comparison?.comparison ? (
              <div className="mt-4 space-y-3">
                {comparison.comparison.scopeNote ? <p className="rounded-lg border border-amber-800 bg-amber-950/30 p-3 text-xs leading-5 text-amber-200">{comparison.comparison.scopeNote}</p> : null}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-lg border border-emerald-900/60 bg-emerald-950/20 p-3">
                    <p className="text-xs text-emerald-200/80">Виправлено</p>
                    <p className="mt-1 text-2xl font-semibold text-emerald-200">{comparison.comparison.counts.resolved}</p>
                  </div>
                  <div className="rounded-lg border border-rose-900/60 bg-rose-950/20 p-3">
                    <p className="text-xs text-rose-200/80">Нові проблеми</p>
                    <p className="mt-1 text-2xl font-semibold text-rose-200">{comparison.comparison.counts.new}</p>
                  </div>
                  <div className="rounded-lg border border-amber-900/60 bg-amber-950/20 p-3">
                    <p className="text-xs text-amber-200/80">Змінилися</p>
                    <p className="mt-1 text-2xl font-semibold text-amber-200">{comparison.comparison.counts.changed}</p>
                  </div>
                  <div className="rounded-lg border border-slate-700 bg-slate-900/70 p-3">
                    <p className="text-xs text-slate-400">Залишилися</p>
                    <p className="mt-1 text-2xl font-semibold text-slate-200">{comparison.comparison.counts.persisting}</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-400">
                  <span>Health Score: {comparison.comparison.previousAudit.score == null || score == null ? '—' : Math.round(comparison.comparison.previousAudit.score) + ' → ' + Math.round(score) + ' (' + (comparison.comparison.scoreDelta! > 0 ? '+' : '') + comparison.comparison.scoreDelta + ' балів)'}</span>
                  <span>Сторінки: {comparison.comparison.previousAudit.crawledPages} → {comparison.comparison.currentAudit.crawledPages}</span>
                  <span>Критичні: {comparison.comparison.severityCounts.previous.critical} → {comparison.comparison.severityCounts.current.critical}</span>
                  <span>Помилки: {comparison.comparison.severityCounts.previous.error} → {comparison.comparison.severityCounts.current.error}</span>
                  <span>Попередження: {comparison.comparison.severityCounts.previous.warning} → {comparison.comparison.severityCounts.current.warning}</span>
                  {comparison.comparison.counts.unknown ? <span>Невідомий статус: {comparison.comparison.counts.unknown}</span> : null}
                </div>
                {comparison.comparison.findings.length ? (
                  <div className="space-y-2 border-t border-slate-800 pt-3">
                    {comparison.comparison.findings.slice(0, 8).map((finding, index) => (
                      <div key={finding.check + ':' + finding.category + ':' + index} className="rounded-lg border border-slate-800 px-3 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={'rounded-full px-2 py-0.5 text-[11px] ' + (finding.status === 'resolved' ? 'bg-emerald-950 text-emerald-200' : finding.status === 'new' ? 'bg-rose-950 text-rose-200' : finding.status === 'changed' ? 'bg-amber-950 text-amber-200' : finding.status === 'unknown' ? 'bg-slate-800 text-slate-300' : 'bg-slate-800 text-slate-300')}>
                            {({ resolved: 'Виправлено', new: 'Нове', changed: 'Змінилося', persisting: 'Залишилося', unknown: 'Невідомо' } as const)[finding.status]}
                          </span>
                          <span className="text-xs text-slate-500">{finding.severity}</span>
                        </div>
                        <p className="mt-1 text-sm text-slate-200">{finding.message}</p>
                        <p className="mt-1 text-xs text-slate-500">URL: {finding.previousUrls} → {finding.currentUrls}{finding.resolvedUrls ? ' · зникло на ' + finding.resolvedUrls : ''}{finding.newUrls ? ' · нових ' + finding.newUrls : ''}</p>
                      </div>
                    ))}
                    {comparison.comparison.findings.length > 8 ? <p className="text-xs text-slate-500">Ще {comparison.comparison.findings.length - 8} груп проблем не показано в короткому огляді.</p> : null}
                  </div>
                ) : <p className="text-sm text-slate-400">Зіставлених проблем не знайдено.</p>}
              </div>
            ) : null}
          </div>
      </div>
    </details>
    ) : null}
    </>
  );
}
