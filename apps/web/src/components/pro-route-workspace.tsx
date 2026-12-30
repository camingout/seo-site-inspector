'use client';

import { useCallback, useEffect, useState } from 'react';
import { effectiveFindingSeverity } from '@/lib/audit-report';
import ScheduleCountdown from './schedule-countdown';

type ProStatus =
  'queued' | 'running' | 'completed' | 'partial' | 'blocked' | 'failed' | 'cancelled';
interface ProNode {
  url: string;
  kind: string;
  requestedUrl: string;
  finalUrl: string | null;
  status: number | null;
  title: string | null;
  htmlLang: string | null;
  indexable: boolean | null;
  fetchState: 'verified' | 'unavailable' | 'not_fetched';
  failureReason: string | null;
}
interface ProEdge {
  from: string;
  to: string;
  relation:
    | 'breadcrumb_parent'
    | 'url_parent_candidate'
    | 'internal_parent_child'
    | 'internal_link'
    | 'canonical'
    | 'hreflang';
  source: string;
  verification: 'verified' | 'declared' | 'candidate' | 'conflict' | 'unavailable' | 'not_observed';
  language?: string;
  details?: string;
}
interface ProFinding {
  code: string;
  severity: 'warning' | 'error';
  from: string;
  to?: string;
  message: string;
}
type ProCheckResultClass =
  | 'critical_problem'
  | 'serious_problem'
  | 'recommendation'
  | 'heuristic_signal'
  | 'information'
  | 'coverage_note';

function proResultClassLabel(resultClass?: ProCheckResultClass): string {
  switch (resultClass) {
    case 'critical_problem':
      return 'Критична проблема';
    case 'serious_problem':
      return 'Серйозна проблема';
    case 'recommendation':
      return 'Рекомендація';
    case 'heuristic_signal':
      return 'Евристичний сигнал';
    case 'information':
      return 'Інформація';
    case 'coverage_note':
      return 'Покриття';
    default:
      return 'Не класифіковано';
  }
}

interface ProPageCheckResult {
  check: string;
  category: string;
  severity: 'critical' | 'error' | 'warning' | 'notice' | 'recommendation';
  status: 'passed' | 'failed' | 'skipped' | 'insufficient_data';
  resultClass?: ProCheckResultClass;
  scoringEligibility?: 'included' | 'excluded';
  confidence?: 'high' | 'medium' | 'low';
  visibility?: 'main' | 'details' | 'hidden';
  message: string;
  recommendation: string | null;
}
interface ProPageAnalysisPage {
  requestedUrl: string;
  finalUrl: string;
  httpStatus: number | null;
  contentType: string | null;
  analysisStatus: 'completed' | 'incomplete';
  context: { page: { title: string | null } } | null;
  checkResults: ProPageCheckResult[];
  failureReason: string | null;
}
interface ProReport {
  schemaVersion: '1';
  status: 'blocked' | 'completed' | 'partial';
  request: {
    submittedUrl: string;
    derivedRoot: string | null;
    primaryOrigin: string | null;
    normalizedTerminalUrl: string | null;
    finalTerminalUrl: string | null;
  };
  preflight: {
    passed: boolean;
    stopReason: string | null;
    rootVariants: Array<{
      variantUrl: string;
      finalUrl: string | null;
      status: number | null;
      failureReason: string | null;
      redirectChain: Array<{ from: string; to: string; status: number }>;
    }>;
    terminalRedirectChain: Array<{ from: string; to: string; status: number }>;
  };
  graph: null | { nodes: ProNode[]; edges: ProEdge[]; findings: ProFinding[] };
  healthScore: null | {
    overallScore: number | null;
    coverage: number;
    criticalIssues: number;
    modules: Array<{
      module: string;
      score: number | null;
      status: string;
      weight: number;
      penalty: number;
      testedChecks: number;
      totalChecks: number;
    }>;
  };
  healthScoreScope: null | {
    fetchedPages: number;
    analyzedPages: number;
    incompletePages: number;
  };
  pageAnalysis?: {
    fetchedPages: number;
    analyzedPages: number;
    incompletePages: number;
    totalFindings: number;
    pages: ProPageAnalysisPage[];
  };
  execution: null | {
    limits: { maxPages: number; maxLanguagePages: number; maxDurationMs: number };
    stats: {
      fetchedPages: number;
      failedPages: number;
      skippedDuplicates: number;
      truncated: boolean;
    };
    stopReasons: string[];
  };
  summary: {
    nodes: number;
    verifiedNodes: number;
    unavailableNodes: number;
    notFetchedNodes: number;
    verifiedRelationships: number;
    declaredRelationships: number;
    candidateRelationships: number;
    conflictingRelationships: number;
    languageRelationships: number;
    findings: number;
    errorFindings: number;
    warningFindings: number;
  };
}
// prettier-ignore
function PageAnalysisReport({
  pageAnalysis,
  healthScore,
  healthScoreScope,
}: {
  pageAnalysis: NonNullable<ProReport['pageAnalysis']>;
  healthScore: ProReport['healthScore'];
  healthScoreScope: ProReport['healthScoreScope'];
}) {
  return (
                <div className="rounded-xl border border-border p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="font-semibold text-text-primary">
                        Стандартний SEO-аналіз сторінок
                      </h3>
                      <p className="mt-1 text-xs text-text-muted">
                        {pageAnalysis.analyzedPages} із {pageAnalysis.fetchedPages}{' '}
                        отриманих сторінок пройшли стандартні перевірки · проблем і недостатніх
                        даних: {pageAnalysis.totalFindings}
                      </p>
                    </div>
                    <span className="rounded-full border border-border px-2 py-1 text-xs text-text-secondary">
                      Неповний аналіз: {pageAnalysis.incompletePages}
                    </span>
                  </div>
                  {healthScore ? (
                    <div className="mt-3 rounded-lg bg-surface-2 p-3">
                      <div className="flex flex-wrap items-end justify-between gap-3">
                        <div>
                          <p className="text-xs font-semibold text-text-primary">
                            Health Score у межах Pro-вибірки
                          </p>
                          <p className="mt-1 text-xs text-text-muted">
                            Оцінка враховує стандартні перевірки повністю проаналізованих сторінок і підтверджені міжсторінкові проблеми, для яких визначено модуль Health Score.
                          </p>
                        </div>
                        <p className="text-2xl font-semibold tabular-nums text-text-primary">
                          {healthScore.overallScore === null
                            ? '—'
                            : `${healthScore.overallScore}/100`}
                        </p>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary">
                        <span>Покриття оцінюваних перевірок: {healthScore.coverage}%</span>
                        <span>Критичних проблем: {healthScore.criticalIssues}</span>
                        {healthScoreScope ? (
                          <span>
                            Повний аналіз сторінок: {healthScoreScope.analyzedPages}/
                            {healthScoreScope.fetchedPages}
                          </span>
                        ) : null}
                      </div>
                      <details className="mt-3">
                        <summary className="cursor-pointer text-xs text-text-muted">
                          Модулі Health Score
                        </summary>
                        <div className="mt-2 grid gap-2 sm:grid-cols-2">
                          {healthScore.modules
                            .filter((module) => module.totalChecks > 0)
                            .map((module) => (
                              <div
                                key={module.module}
                                className="flex items-center justify-between gap-2 rounded-md border border-border p-2 text-xs"
                              >
                                <span className="text-text-secondary">{module.module}</span>
                                <span className="tabular-nums text-text-primary">
                                  {module.score === null ? '—' : module.score.toFixed(2)}
                                  {' · '}
                                  {module.status}
                                </span>
                              </div>
                            ))}
                        </div>
                      </details>
                    </div>
                  ) : null}
                  {pageAnalysis.pages.length ? (
                    <div className="mt-3 space-y-3">
                      {pageAnalysis.pages.map((page) => {
                        const pageFindings = page.checkResults.filter(
                          (check) =>
                            check.visibility === 'main' ||
                            (check.visibility === undefined &&
                              check.status === 'failed' &&
                              check.severity === 'critical'),
                        );
                        return (
                          <article
                            key={page.requestedUrl}
                            className="rounded-lg bg-surface-2 p-3"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={
                                  page.analysisStatus === 'completed'
                                    ? 'rounded-full border border-emerald-800 px-2 py-1 text-[11px] text-emerald-300'
                                    : 'rounded-full border border-amber-800 px-2 py-1 text-[11px] text-amber-300'
                                }
                              >
                                {page.analysisStatus === 'completed'
                                  ? 'Перевірено'
                                  : 'Неповний аналіз'}
                              </span>
                              <span className="text-[11px] text-text-muted">
                                HTTP {page.httpStatus ?? '—'}
                              </span>
                              {page.analysisStatus === 'completed' ? (
                                <span className="text-[11px] text-text-muted">
                                  Перевірок: {page.checkResults.length} · Критичних проблем:{' '}
                                  {pageFindings.length}
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-2 break-all text-xs font-medium text-text-primary">
                              {page.finalUrl}
                            </p>
                            {page.requestedUrl !== page.finalUrl ? (
                              <p className="mt-1 break-all text-[11px] text-text-muted">
                                Запитаний URL: {page.requestedUrl}
                              </p>
                            ) : null}
                            {page.context?.page.title ? (
                              <p className="mt-1 text-xs text-text-secondary">
                                {page.context.page.title}
                              </p>
                            ) : null}
                            {page.analysisStatus === 'incomplete' ? (
                              <p className="mt-2 text-xs text-amber-300">
                                {page.failureReason ??
                                  'Сторінку не вдалося повністю проаналізувати.'}
                              </p>
                            ) : (
                              <>
                                {pageFindings.length ? (
                                  <div className="mt-3 space-y-2">
                                    {pageFindings.map((check, index) => (
                                      <div
                                        key={check.check + index}
                                        className="rounded-md border border-border bg-canvas p-2"
                                      >
                                        <p
                                          className={
                                            effectiveFindingSeverity(check) === 'critical' ||
                                            effectiveFindingSeverity(check) === 'error'
                                              ? 'text-xs font-semibold text-rose-300'
                                              : 'text-xs font-semibold text-amber-300'
                                          }
                                        >
                                          {effectiveFindingSeverity(check).toUpperCase()} · {check.check}
                                        </p>
                                        <p className="mt-1 text-xs text-text-secondary">
                                          {check.message}
                                        </p>
                                        {check.recommendation ? (
                                          <p className="mt-1 text-xs text-text-muted">
                                            {check.recommendation}
                                          </p>
                                        ) : null}
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <p className="mt-2 text-xs text-emerald-300">
                                    Критичних проблем не виявлено; інші діагностики доступні в переліку перевірок.
                                  </p>
                                )}
                                <details className="mt-3">
                                  <summary className="cursor-pointer text-xs text-text-muted">
                                    Усі перевірки ({page.checkResults.length})
                                  </summary>
                                  <div className="mt-2 space-y-1">
                                    {page.checkResults.map((check, index) => (
                                      <div
                                        key={check.check + index}
                                        className="flex flex-wrap items-baseline gap-x-2 rounded-md bg-canvas p-2 text-[11px]"
                                      >
                                        <span className="font-medium text-text-primary">
                                          {check.check}
                                        </span>
                                        <span className="text-text-muted">
                                          {proResultClassLabel(check.resultClass)}
                                        </span>
                                        <span className="text-text-muted">{check.status}</span>
                                        <span className="text-text-secondary">
                                          {check.message}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                </details>
                              </>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="mt-3 text-sm text-text-secondary">
                      Сторінки ще не отримані або Preflight не пройшов.
                    </p>
                  )}
                </div>
  );
}

interface ProEvent {
  id: number;
  invocationId: string;
  event: string;
  level: 'info' | 'warning' | 'error';
  message: string;
  details: Record<string, unknown>;
  durationMs: number | null;
  createdAt: string;
}
const eventLabel: Record<string, string> = {
  analysis_created: 'Завдання додано до черги',
  worker_claimed: 'Worker забрав завдання',
  analysis_slice_finished: 'Підсумок ітерації',
  checkpoint_saved: 'Checkpoint збережено',
  analysis_completed: 'Аналіз завершено',
  worker_error: 'Помилка Worker',
};
function durationLabel(value: number | null): string {
  if (value === null) return '';
  return value >= 60_000 ? (value / 60_000).toFixed(1) + ' хв' : (value / 1000).toFixed(1) + ' с';
}
interface ProAnalysis {
  id: string;
  domain: string;
  submittedUrl: string;
  status: ProStatus;
  schemaVersion: string;
  engineVersion: string;
  report: ProReport | null;
  summary: Record<string, number>;
  errorMessage: string | null;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}
const statusLabel: Record<ProStatus, string> = {
  queued: 'У черзі',
  running: 'Виконується',
  completed: 'Завершено',
  partial: 'Частковий результат',
  blocked: 'Заблоковано Preflight',
  failed: 'Помилка',
  cancelled: 'Скасовано',
};
const active = (status: ProStatus) => status === 'queued' || status === 'running';
const relationLabel: Record<ProEdge['relation'], string> = {
  breadcrumb_parent: 'Батьківська сторінка з breadcrumbs',
  url_parent_candidate: 'Кандидат за структурою URL',
  internal_parent_child: 'Внутрішнє посилання parent → child',
  internal_link: 'Звичайне внутрішнє посилання (доказ для аналізу)',
  canonical: 'Canonical',
  hreflang: 'Мовна альтернатива',
};
const verificationLabel: Record<ProEdge['verification'], string> = {
  verified: 'Підтверджено',
  declared: 'Задекларовано',
  candidate: 'Кандидат',
  conflict: 'Конфлікт',
  unavailable: 'Не перевірено',
  not_observed: 'Не спостерігається',
};
function shortUrl(value: string): string {
  try {
    const url = new URL(value);
    return url.pathname + url.search || '/';
  } catch {
    return value;
  }
}
function dateLabel(value: string | null): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat('uk-UA', { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(value),
  );
}
async function readPayload<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(payload.error ?? 'Не вдалося виконати запит');
  return payload;
}

export default function ProRouteWorkspace() {
  const [submittedUrl, setSubmittedUrl] = useState('');
  const [analysis, setAnalysis] = useState<ProAnalysis | null>(null);
  const [history, setHistory] = useState<ProAnalysis[]>([]);
  const [events, setEvents] = useState<ProEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshWarning, setRefreshWarning] = useState<string | null>(null);

  const loadHistory = useCallback(async (domain: string) => {
    const response = await fetch('/api/pro/analyses?domain=' + encodeURIComponent(domain), {
      cache: 'no-store',
    });
    const payload = await readPayload<{ analyses: ProAnalysis[] }>(response);
    setHistory(payload.analyses);
  }, []);

  const loadAnalysis = useCallback(async (id: string) => {
    const response = await fetch('/api/pro/analyses/' + encodeURIComponent(id), {
      cache: 'no-store',
    });
    const payload = await readPayload<{ analysis: ProAnalysis; events?: ProEvent[] }>(response);
    setAnalysis(payload.analysis);
    setEvents(payload.events ?? []);
    return payload.analysis;
  }, []);

  useEffect(() => {
    if (!analysis || !active(analysis.status)) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const response = await fetch('/api/pro/analyses/' + encodeURIComponent(analysis.id), {
          cache: 'no-store',
        });
        const payload = await readPayload<{ analysis: ProAnalysis; events?: ProEvent[] }>(response);
        if (disposed) return;
        setAnalysis(payload.analysis);
        setEvents(payload.events ?? []);
        setRefreshWarning(null);
        if (!active(payload.analysis.status)) {
          try {
            await loadHistory(payload.analysis.domain);
          } catch {
            if (!disposed) {
              setRefreshWarning(
                'Звіт отримано, але історію аналізів не вдалося оновити. Сам звіт збережений і доступний нижче.',
              );
            }
          }
          return;
        }
      } catch {
        if (!disposed) {
          setRefreshWarning(
            'Не вдалося оновити стан аудиту. Повторна спроба відбудеться автоматично; збережений звіт не втрачено.',
          );
        }
      }
      if (!disposed) timer = setTimeout(poll, 5_000);
    };
    timer = setTimeout(poll, 2_000);
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
    };
  }, [analysis?.id, analysis?.status, loadHistory]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setRefreshWarning(null);
    setLoading(true);
    try {
      const response = await fetch('/api/pro/analyses', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ submittedUrl: submittedUrl.trim() }),
      });
      const payload = await readPayload<{ analysis: ProAnalysis }>(response);
      setAnalysis(payload.analysis);
      setEvents([]);
      try {
        await loadHistory(payload.analysis.domain);
      } catch {
        setRefreshWarning(
          'Аудит створено, але історію аналізів не вдалося оновити. Результат буде доступний після завершення.',
        );
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не вдалося створити Pro-аналіз');
    } finally {
      setLoading(false);
    }
  }

  async function cancel() {
    if (!analysis) return;
    setCancelling(true);
    setError(null);
    setRefreshWarning(null);
    try {
      const response = await fetch(
        '/api/pro/analyses/' + encodeURIComponent(analysis.id) + '/cancel',
        { method: 'POST' },
      );
      const payload = await readPayload<{ analysis: ProAnalysis }>(response);
      setAnalysis(payload.analysis);
      try {
        await loadHistory(payload.analysis.domain);
      } catch {
        setRefreshWarning('Стан аудиту оновлено, але історію аналізів не вдалося оновити.');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не вдалося скасувати Pro-аналіз');
    } finally {
      setCancelling(false);
    }
  }

  async function selectHistory(item: ProAnalysis) {
    setError(null);
    setRefreshWarning(null);
    try {
      await loadAnalysis(item.id);
      setSubmittedUrl(item.submittedUrl);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не вдалося завантажити звіт');
    }
  }

  async function refreshHistoryForInput() {
    let domain: string;
    try {
      const url = new URL(submittedUrl.trim());
      domain = url.hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      setHistory([]);
      setRefreshWarning(null);
      return;
    }

    try {
      await loadHistory(domain);
      setRefreshWarning(null);
    } catch {
      setRefreshWarning(
        'Не вдалося завантажити історію аналізів. Спробуйте оновити її пізніше.',
      );
    }
  }

  const report = analysis?.report ?? null;
  const graph = report?.graph ?? null;
  // Ordinary outgoing links are relationship evidence, not route hierarchy.
  // Keep them in the persisted graph for cross-page analysis, but never dump
  // hundreds of candidates into the route-focused UI block.
  const routeEdges = graph?.edges.filter((edge) => edge.relation !== 'internal_link') ?? [];
  const supportingInternalLinkCount =
    graph?.edges.filter((edge) => edge.relation === 'internal_link').length ?? 0;

  return (
    <section
      id="pro-route-analysis"
      className="mt-8 min-w-0 rounded-2xl border border-accent/30 bg-surface-1 p-4 sm:p-6 lg:p-7"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-3xl">
          <p className="text-xs font-semibold tracking-[0.16em] text-accent uppercase">
            Аналіз SEO-залежностей
          </p>
          <h2 className="mt-2 text-2xl font-semibold tracking-tight text-text-primary sm:text-3xl">
            Аналіз SEO-залежностей
          </h2>
          <p className="mt-2 text-sm leading-6 text-text-secondary">
            Вкажи сторінку сайту. Pro виконає стандартні SEO-перевірки кожної отриманої сторінки, а
            потім побудує граф залежностей: breadcrumbs, внутрішні зв’язки, canonical і hreflang.
            Результати перевірок сторінок і міжсторінкових зв’язків показуються окремо.
          </p>
        </div>
        {analysis ? (
          <span className="rounded-full border border-border bg-surface-2 px-3 py-1 text-xs font-medium text-text-secondary">
            {statusLabel[analysis.status]}
          </span>
        ) : null}
      </div>

      <form onSubmit={submit} className="mt-6 flex flex-col gap-3 sm:flex-row">
        <label className="min-w-0 flex-1">
          <span className="mb-2 block text-sm font-medium text-text-primary">
            URL кінцевої сторінки
          </span>
          <input
            type="url"
            required
            value={submittedUrl}
            onChange={(event) => setSubmittedUrl(event.target.value)}
            placeholder="https://example.com/catalog/product"
            className="w-full rounded-xl border border-border bg-canvas px-4 py-3 text-sm text-text-primary outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/20"
          />
        </label>
        <div className="sm:self-end">
          <button
            type="submit"
            disabled={loading || !submittedUrl.trim()}
            className="flex min-h-12 w-full items-center justify-center rounded-xl bg-accent px-5 py-3 text-sm font-semibold text-accent-contrast transition hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
          >
            {loading ? 'Додаємо в чергу…' : 'Запустити Pro'}
          </button>
        </div>
      </form>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void refreshHistoryForInput()}
          disabled={!submittedUrl.trim()}
          className="text-xs font-medium text-accent underline-offset-4 hover:underline disabled:opacity-40"
        >
          Завантажити історію цього домену
        </button>
        <span className="text-xs text-text-muted">
          Збереження в Neon · окремий запуск для кожного аналізу
        </span>
      </div>

      {error ? (
        <p
          role="alert"
          className="mt-4 rounded-lg border border-rose-900/60 bg-rose-950/20 p-3 text-sm text-rose-300"
        >
          {error}
        </p>
      ) : null}

      {refreshWarning ? (
        <p
          role="status"
          aria-live="polite"
          className="mt-3 rounded-lg border border-amber-800/60 bg-amber-950/20 p-3 text-sm text-amber-200"
        >
          {refreshWarning}
        </p>
      ) : null}

      {analysis ? (
        <div className="mt-6 space-y-5">
          <div className="relative flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-2 p-4">
            {analysis.status === 'queued' ? <ScheduleCountdown /> : null}
            <div className="min-w-0">
              <p className="break-all text-sm font-medium text-text-primary">
                {analysis.submittedUrl}
              </p>
              <p className="mt-1 text-xs text-text-muted">
                Створено: {dateLabel(analysis.createdAt)} · Спроба: {analysis.attempts}/
                {analysis.maxAttempts}
              </p>
              {analysis.errorMessage ? (
                <p className="mt-2 text-sm text-rose-300">{analysis.errorMessage}</p>
              ) : null}
            </div>
            {active(analysis.status) ? (
              <button
                type="button"
                onClick={() => void cancel()}
                disabled={cancelling}
                className="rounded-lg border border-rose-800 px-3 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-950/30 disabled:opacity-50"
              >
                {cancelling ? 'Скасовуємо…' : 'Скасувати'}
              </button>
            ) : null}
          </div>

          {/* prettier-ignore */}
          <div className="rounded-xl border border-border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold text-text-primary">Журнал виконання Pro</h3>
              <span className="text-xs text-text-muted">Останні {events.length} подій (максимум 200)</span>
            </div>
            {events.length ? (
              <ol className="mt-3 space-y-3">
                {events.map((item) => (
                  <li key={item.id} className="grid gap-1 border-l-2 border-border pl-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={item.level === 'error' ? 'text-xs font-semibold text-rose-300' : item.level === 'warning' ? 'text-xs font-semibold text-amber-300' : 'text-xs font-semibold text-text-primary'}>
                        {eventLabel[item.event] ?? item.event}
                      </span>
                      <span className="text-[11px] text-text-muted">{dateLabel(item.createdAt)}</span>
                      {item.durationMs !== null ? <span className="text-[11px] text-text-muted">· {durationLabel(item.durationMs)}</span> : null}
                    </div>
                    <p className="text-xs text-text-secondary">{item.message}</p>
                    {item.event === 'analysis_slice_finished' ? (
                      <p className="text-[11px] text-text-muted">
                        Сторінок: {String(item.details.fetchedPages ?? 0)} · Помилок: {String(item.details.failedPages ?? 0)} · Вузлів: {String(item.details.nodes ?? 0)} · Зв’язків: {String(item.details.edges ?? 0)} · У черзі: {String(item.details.remainingQueue ?? 0)}
                      </p>
                    ) : null}
                    {item.event === 'worker_error' && typeof item.details.message === 'string' ? (
                      <p className="break-words text-xs text-rose-300">{item.details.message}</p>
                    ) : null}
                    <p className="text-[10px] text-text-muted">Запуск Worker: {item.invocationId}</p>
                  </li>
                ))}
              </ol>
            ) : <p className="mt-2 text-sm text-text-secondary">Подій поки немає. Журнал наповниться, коли Worker забере завдання.</p>}
          </div>

          {report ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  ['Вузли графа', report.summary.nodes],
                  ['Перевірені сторінки', report.summary.verifiedNodes],
                  ['Підтверджені зв’язки', report.summary.verifiedRelationships],
                  ['Проблеми', report.summary.findings],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-xl border border-border bg-canvas p-4">
                    <p className="text-xs text-text-muted">{label}</p>
                    <p className="mt-2 text-2xl font-semibold tabular-nums text-text-primary">
                      {value}
                    </p>
                  </div>
                ))}
              </div>

              {report.pageAnalysis ? (
                <PageAnalysisReport
                  pageAnalysis={report.pageAnalysis}
                  healthScore={report.healthScore}
                  healthScoreScope={report.healthScoreScope}
                />
              ) : null}

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-border p-4">
                  <h3 className="font-semibold text-text-primary">Preflight домену</h3>
                  <p className="mt-2 text-sm text-text-secondary">
                    Основний origin: {report.request.primaryOrigin ?? 'не визначено'}
                  </p>
                  <p className="mt-1 break-all text-xs text-text-muted">
                    Кінцева URL:{' '}
                    {report.request.normalizedTerminalUrl ?? report.request.submittedUrl}
                  </p>
                  {report.preflight.stopReason ? (
                    <p className="mt-2 text-sm text-rose-300">
                      Причина зупинки: {report.preflight.stopReason}
                    </p>
                  ) : null}
                  <div className="mt-3 space-y-2">
                    {report.preflight.rootVariants.map((variant) => (
                      <div key={variant.variantUrl} className="rounded-lg bg-surface-2 p-2 text-xs">
                        <p className="break-all text-text-primary">{variant.variantUrl}</p>
                        <p className="mt-1 text-text-muted">
                          HTTP {variant.status ?? '—'}
                          {variant.finalUrl ? ' · ' + variant.finalUrl : ''}
                        </p>
                        {variant.failureReason ? (
                          <p className="mt-1 text-rose-300">{variant.failureReason}</p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
                <div className="rounded-xl border border-border p-4">
                  <h3 className="font-semibold text-text-primary">Обмеження та виконання</h3>
                  {report.execution ? (
                    <>
                      <p className="mt-2 text-sm text-text-secondary">
                        Завантажено сторінок: {report.execution.stats.fetchedPages} · Помилок:{' '}
                        {report.execution.stats.failedPages}
                      </p>
                      <p className="mt-1 text-xs text-text-muted">
                        Ліміти: {report.execution.limits.maxPages} сторінок ·{' '}
                        {report.execution.limits.maxLanguagePages} мовних альтернатив ·{' '}
                        {Math.round(report.execution.limits.maxDurationMs / 1000)} секунд
                      </p>
                      {report.execution.stopReasons.map((reason) => (
                        <p key={reason} className="mt-2 text-xs text-amber-300">
                          {reason}
                        </p>
                      ))}
                    </>
                  ) : (
                    <p className="mt-2 text-sm text-text-secondary">
                      Граф не запускався, оскільки Preflight не пройшов.
                    </p>
                  )}
                </div>
              </div>

              {graph ? (
                <>
                  <div className="rounded-xl border border-border p-4">
                    <h3 className="font-semibold text-text-primary">Зв’язки маршруту</h3>
                    <p className="mt-1 text-xs text-text-muted">
                      Breadcrumbs — задекларована ієрархія; URL-вкладеність — лише кандидат;
                      hreflang — паралельна мовна гілка. Звичайні внутрішні посилання не є
                      елементами маршруту.
                    </p>
                    {supportingInternalLinkCount > 0 ? (
                      <p className="mt-2 text-xs text-text-muted">
                        Окремо збережено {supportingInternalLinkCount} внутрішніх посилань для
                        аналізу перелінковки та підтвердження зв’язків між уже вибраними сторінками.
                      </p>
                    ) : null}
                    <div className="mt-3 space-y-2">
                      {routeEdges.map((edge, index) => (
                        <div
                          key={edge.from + edge.to + edge.relation + index}
                          className="grid min-w-0 gap-2 rounded-lg bg-surface-2 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]"
                        >
                          <div className="min-w-0">
                            <p className="break-all text-xs text-text-secondary">
                              {shortUrl(edge.from)}
                            </p>
                            <p className="my-1 text-xs text-text-muted">
                              ↓ {relationLabel[edge.relation]}
                            </p>
                            <p className="break-all text-xs font-medium text-text-primary">
                              {shortUrl(edge.to)}
                            </p>
                          </div>
                          <div className="flex flex-wrap content-start gap-2">
                            <span className="h-fit rounded-full border border-border px-2 py-1 text-[11px] text-text-secondary">
                              {verificationLabel[edge.verification]}
                            </span>
                            <span className="h-fit rounded-full border border-border px-2 py-1 text-[11px] text-text-muted">
                              Джерело: {edge.source}
                            </span>
                            {edge.language ? (
                              <span className="h-fit rounded-full border border-border px-2 py-1 text-[11px] text-text-muted">
                                {edge.language}
                              </span>
                            ) : null}
                            {edge.details ? (
                              <p className="w-full text-xs text-text-muted">{edge.details}</p>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-xl border border-border p-4">
                    <h3 className="font-semibold text-text-primary">Сторінки графа</h3>
                    <div className="mt-3 grid gap-2 lg:grid-cols-2">
                      {graph.nodes.map((node) => (
                        <div key={node.url} className="min-w-0 rounded-lg bg-surface-2 p-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-full border border-border px-2 py-1 text-[11px] text-text-muted">
                              {node.kind}
                            </span>
                            <span className="rounded-full border border-border px-2 py-1 text-[11px] text-text-secondary">
                              {node.fetchState}
                            </span>
                            <span className="text-[11px] text-text-muted">
                              HTTP {node.status ?? '—'}
                            </span>
                          </div>
                          <p className="mt-2 break-all text-xs font-medium text-text-primary">
                            {node.url}
                          </p>
                          {node.title ? (
                            <p className="mt-1 text-xs text-text-secondary">{node.title}</p>
                          ) : null}
                          <p className="mt-1 text-[11px] text-text-muted">
                            lang: {node.htmlLang ?? '—'} · indexable:{' '}
                            {node.indexable === null ? '—' : node.indexable ? 'так' : 'ні'}
                          </p>
                          {node.failureReason ? (
                            <p className="mt-1 text-xs text-rose-300">{node.failureReason}</p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              ) : null}

              {graph?.findings.length ? (
                <div className="rounded-xl border border-border p-4">
                  <h3 className="font-semibold text-text-primary">Виявлені проблеми</h3>
                  <div className="mt-3 space-y-2">
                    {graph.findings.map((finding, index) => (
                      <div
                        key={finding.code + finding.from + index}
                        className="rounded-lg bg-surface-2 p-3"
                      >
                        <p
                          className={
                            finding.severity === 'error'
                              ? 'text-xs font-semibold text-rose-300'
                              : 'text-xs font-semibold text-amber-300'
                          }
                        >
                          {finding.severity.toUpperCase()} · {finding.code}
                        </p>
                        <p className="mt-1 text-sm text-text-secondary">{finding.message}</p>
                        <p className="mt-1 break-all text-xs text-text-muted">
                          {finding.from}
                          {finding.to ? ' → ' + finding.to : ''}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {history.length ? (
        <div className="mt-7 border-t border-border pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-text-primary">
              Історія Pro-аналізів · {history[0]?.domain}
            </h3>
            <span className="text-xs text-text-muted">{history.length} останніх запусків</span>
          </div>
          <div className="mt-3 grid gap-2 md:grid-cols-2">
            {history.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => void selectHistory(item)}
                className={
                  analysis?.id === item.id
                    ? 'min-w-0 rounded-xl border border-accent bg-surface-2 p-3 text-left'
                    : 'min-w-0 rounded-xl border border-border bg-canvas p-3 text-left transition hover:border-accent/60'
                }
              >
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-text-primary">
                    {statusLabel[item.status]}
                  </span>
                  <span className="text-[11px] text-text-muted">{dateLabel(item.createdAt)}</span>
                </span>
                <span className="mt-2 block break-all text-xs text-text-secondary">
                  {item.submittedUrl}
                </span>
                <span className="mt-2 block text-[11px] text-text-muted">
                  Спроба {item.attempts}/{item.maxAttempts} · {item.summary?.nodes ?? 0} вузлів
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
