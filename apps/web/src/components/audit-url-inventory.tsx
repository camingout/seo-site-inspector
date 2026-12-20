'use client';

import { useEffect, useRef, useState } from 'react';

type CrawlStatus = 'discovered' | 'queued' | 'processing' | 'completed' | 'skipped' | 'failed';

interface AuditUrlItem {
  id: string;
  url: string;
  originalUrl: string;
  depth: number;
  status: CrawlStatus;
  httpStatus: number | null;
  contentType: string | null;
  redirectTarget: string | null;
  robotsAllowed: boolean | null;
  skipReason: string | null;
  failureReason: string | null;
  page: {
    title: string | null;
    metaDescription: string | null;
    canonical: string | null;
    metaRobots: string | null;
    language: string | null;
    headingCount: number;
  } | null;
  issues: {
    critical: number;
    errors: number;
    warnings: number;
    notices: number;
    recommendations: number;
  };
}

interface UrlIssue {
  id: string;
  checkId: string;
  category: string;
  scope: string;
  severity: string;
  message: string;
  recommendation: string | null;
  evidence: Record<string, unknown>;
}

type IssueSeverity = 'critical' | 'error' | 'warning' | 'notice' | 'recommendation';
type IssueSeverityFilter = IssueSeverity | 'all';

interface UrlIssuesResponse {
  checkRun: { id: string; checksVersion: string; completedAt: string | null } | null;
  issues: UrlIssue[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

interface AuditUrlsResponse {
  urls: AuditUrlItem[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

const statusLabels: Record<CrawlStatus, string> = {
  discovered: 'Виявлено',
  queued: 'У черзі',
  processing: 'Обробляється',
  completed: 'Завершено',
  skipped: 'Пропущено',
  failed: 'Помилка',
};

function IssueCount({ label, value, tone }: { label: string; value: number; tone: string }) {
  if (value === 0) return null;
  return <span className={'rounded-md border px-2 py-1 text-xs ' + tone}>{label}: {value}</span>;
}

export default function AuditUrlInventory({ auditId }: { auditId: string }) {
  const [status, setStatus] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AuditUrlsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedUrlId, setExpandedUrlId] = useState<string | null>(null);
  const [issuePayloads, setIssuePayloads] = useState<Record<string, UrlIssuesResponse>>({});
  const [issueLoading, setIssueLoading] = useState<Record<string, boolean>>({});
  const [issueErrors, setIssueErrors] = useState<Record<string, string>>({});
  const [issueSeverity, setIssueSeverity] = useState<IssueSeverityFilter>('all');
  const issueRequestSequence = useRef<Record<string, number>>({});

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError(null);
      const params = new URLSearchParams({ page: String(page), pageSize: '20' });
      if (status) params.set('status', status);
      if (search) params.set('q', search);
      try {
        const response = await fetch(
          '/api/audits/' + encodeURIComponent(auditId) + '/urls?' + params.toString(),
          { cache: 'no-store', signal: controller.signal },
        );
        const payload = await response.json() as AuditUrlsResponse | { error?: string };
        if (!response.ok) {
          throw new Error('error' in payload && payload.error ? payload.error : 'Не вдалося завантажити URL');
        }
        setData(payload as AuditUrlsResponse);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : 'Не вдалося завантажити URL');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [auditId, page, search, status]);

  async function loadIssues(urlId: string, requestedPage = 1, severity: IssueSeverityFilter = issueSeverity) {
    const requestId = (issueRequestSequence.current[urlId] ?? 0) + 1;
    issueRequestSequence.current[urlId] = requestId;
    setIssueLoading((current) => ({ ...current, [urlId]: true }));
    setIssueErrors((current) => ({ ...current, [urlId]: '' }));
    try {
      const params = new URLSearchParams({ page: String(requestedPage), pageSize: '50' });
      if (severity !== 'all') params.set('severity', severity);
      const response = await fetch(
        '/api/audits/' + encodeURIComponent(auditId) + '/urls/' + encodeURIComponent(urlId) + '/issues?' + params.toString(),
        { cache: 'no-store' },
      );
      const payload = await response.json() as UrlIssuesResponse | { error?: string };
      if (!response.ok) throw new Error('error' in payload && payload.error ? payload.error : 'Не вдалося завантажити проблеми');
      if (issueRequestSequence.current[urlId] !== requestId) return;
      setIssuePayloads((current) => ({ ...current, [urlId]: payload as UrlIssuesResponse }));
    } catch (cause) {
      if (issueRequestSequence.current[urlId] !== requestId) return;
      setIssueErrors((current) => ({ ...current, [urlId]: cause instanceof Error ? cause.message : 'Не вдалося завантажити проблеми' }));
    } finally {
      if (issueRequestSequence.current[urlId] === requestId) {
        setIssueLoading((current) => ({ ...current, [urlId]: false }));
      }
    }
  }

  function toggleIssues(urlId: string) {
    if (expandedUrlId === urlId) {
      setExpandedUrlId(null);
      return;
    }
    setExpandedUrlId(urlId);
    void loadIssues(urlId, 1, issueSeverity);
  }

  function applySearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setSearch(searchInput.trim());
  }

  return (
    <section className="lg:col-span-2 min-w-0 rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold tracking-[0.18em] text-sky-400 uppercase">Інвентаризація</p>
          <h2 className="mt-2 text-2xl font-semibold">Список URL</h2>
          <p className="mt-1 text-sm text-slate-500">HTTP-статуси, метадані сторінок і кількість SEO-проблем.</p>
        </div>
        {data ? <p className="text-xs text-slate-500">{data.pagination.total.toLocaleString('uk-UA')} URL</p> : null}
      </div>

      <div className="mt-5 flex flex-col gap-3 sm:flex-row">
        <form onSubmit={applySearch} className="flex min-w-0 flex-1 gap-2">
          <label htmlFor="audit-url-search" className="sr-only">Пошук URL</label>
          <input
            id="audit-url-search"
            type="search"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Знайти URL або частину адреси"
            className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm outline-none focus:border-sky-500"
          />
          <button type="submit" className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800">
            Знайти
          </button>
        </form>
        <label className="flex items-center gap-2 text-sm text-slate-400">
          Статус
          <select
            value={status}
            onChange={(event) => { setStatus(event.target.value); setPage(1); }}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-200"
          >
            <option value="">Усі</option>
            {(Object.keys(statusLabels) as CrawlStatus[]).map((item) => (
              <option key={item} value={item}>{statusLabels[item]}</option>
            ))}
          </select>
        </label>
      </div>

      {error ? <p role="alert" className="mt-4 rounded-lg border border-rose-900 bg-rose-950/40 p-3 text-sm text-rose-200">{error}</p> : null}
      {loading && !data ? <p className="mt-5 text-sm text-slate-400">Завантажуємо URL…</p> : null}
      {data && data.urls.length === 0 ? (
        <p className="mt-5 rounded-xl border border-dashed border-slate-700 p-5 text-sm text-slate-400">
          За вибраними умовами URL не знайдено.
        </p>
      ) : null}

      {data && data.urls.length > 0 ? (
        <div className="mt-5 space-y-3">
          {data.urls.map((item) => (
            <article key={item.id} className="min-w-0 rounded-xl border border-slate-800 bg-slate-950/50 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md border border-slate-700 px-2 py-1 text-xs text-slate-300">{statusLabels[item.status]}</span>
                <span className="text-xs text-slate-500">Глибина: {item.depth}</span>
                {item.httpStatus !== null ? (
                  <span className={'rounded-md border px-2 py-1 text-xs ' + (item.httpStatus >= 400 ? 'border-rose-900 text-rose-300' : item.httpStatus >= 300 ? 'border-amber-900 text-amber-300' : 'border-emerald-900 text-emerald-300')}>
                    HTTP {item.httpStatus}
                  </span>
                ) : null}
                {item.robotsAllowed === false ? <span className="text-xs text-amber-300">Заборонено robots.txt</span> : null}
              </div>
              <p className="mt-3 break-all text-sm font-medium text-sky-300">{item.url}</p>
              {item.failureReason ? (
                <p className="mt-2 break-words rounded-lg border border-rose-900/70 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
                  Помилка обходу: {item.failureReason}
                </p>
              ) : null}
              {item.skipReason ? (
                <p className="mt-2 break-words rounded-lg border border-amber-900/70 bg-amber-950/20 px-3 py-2 text-xs text-amber-200">
                  Причина пропуску: {item.skipReason}
                </p>
              ) : null}
              {item.redirectTarget ? (
                <p className="mt-2 break-all text-xs text-slate-400">
                  Перенаправлення: <span className="text-sky-300">{item.redirectTarget}</span>
                </p>
              ) : null}
              {item.page ? (
                <div className="mt-2 space-y-1">
                  <p className="text-sm text-slate-200">{item.page.title || 'Без title'}</p>
                  <p className="text-xs leading-5 text-slate-500">{item.page.metaDescription || 'Meta description відсутній'}</p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                    <span>H1–H6: {item.page.headingCount}</span>
                    {item.page.language ? <span>Мова: {item.page.language}</span> : null}
                    {item.page.canonical ? <span className="max-w-full truncate" title={item.page.canonical}>Canonical: {item.page.canonical}</span> : null}
                    {item.page.metaRobots ? <span>Robots: {item.page.metaRobots}</span> : null}
                  </div>
                </div>
              ) : (
                <p className="mt-2 text-xs text-slate-500">Дані HTML-сторінки ще не збережені.</p>
              )}
              {item.redirectTarget ? <p className="mt-2 break-all text-xs text-amber-300">Перенаправлення → {item.redirectTarget}</p> : null}
              {item.skipReason || item.failureReason ? (
                <p className="mt-2 text-xs text-rose-300">{item.failureReason || item.skipReason}</p>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-800 pt-3">
                <IssueCount label="Критично" value={item.issues.critical} tone="border-rose-900 text-rose-300" />
                <IssueCount label="Помилки" value={item.issues.errors} tone="border-orange-900 text-orange-300" />
                <IssueCount label="Попередження" value={item.issues.warnings} tone="border-amber-900 text-amber-300" />
                <IssueCount label="Зауваження" value={item.issues.notices} tone="border-sky-900 text-sky-300" />
                <IssueCount label="Рекомендації" value={item.issues.recommendations} tone="border-slate-700 text-slate-400" />
                {Object.values(item.issues).every((count) => count === 0) ? <span className="text-xs text-slate-500">Проблем не зафіксовано</span> : null}
              </div>
              <div className="mt-3 border-t border-slate-800 pt-3">
                <button type="button" aria-expanded={expandedUrlId === item.id}
                  onClick={() => void toggleIssues(item.id)}
                  className="text-sm font-medium text-sky-300 hover:text-sky-200">
                  {expandedUrlId === item.id ? 'Приховати деталі' : 'Детальніше про SEO-проблеми'}
                  {item.issues.critical + item.issues.errors + item.issues.warnings + item.issues.notices + item.issues.recommendations > 0
                    ? ' (' + (item.issues.critical + item.issues.errors + item.issues.warnings + item.issues.notices + item.issues.recommendations) + ')' : ''}
                </button>
                {expandedUrlId === item.id ? (
                  <div className="mt-3 space-y-3">
                    {issueLoading[item.id] ? <p className="text-xs text-slate-400">Завантажуємо деталі перевірок…</p> : null}
                    {issueErrors[item.id] ? (
                      <div className="flex flex-wrap items-center gap-3">
                        <p role="alert" className="text-xs text-rose-300">{issueErrors[item.id]}</p>
                        <button type="button" onClick={() => {
                          setIssuePayloads((current) => { const next = { ...current }; delete next[item.id]; return next; });
                          void loadIssues(item.id, issuePayloads[item.id]?.pagination.page ?? 1, issueSeverity);
                        }} className="text-xs text-sky-300 underline">Повторити</button>
                      </div>
                    ) : null}
                    {issuePayloads[item.id]?.checkRun ? (
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <label className="flex items-center gap-2 text-xs text-slate-400">
                          Критичність
                          <select
                            value={issueSeverity}
                            onChange={(event) => {
                              const nextSeverity = event.target.value as IssueSeverityFilter;
                              setIssueSeverity(nextSeverity);
                              void loadIssues(item.id, 1, nextSeverity);
                            }}
                            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-slate-200"
                          >
                            <option value="all">Усі рівні</option>
                            <option value="critical">Критично</option>
                            <option value="error">Помилки</option>
                            <option value="warning">Попередження</option>
                            <option value="notice">Зауваження</option>
                            <option value="recommendation">Рекомендації</option>
                          </select>
                        </label>
                        <span className="text-xs text-slate-500">
                          {issuePayloads[item.id]!.pagination.total.toLocaleString('uk-UA')} проблем
                        </span>
                      </div>
                    ) : null}
                    {issuePayloads[item.id] && issuePayloads[item.id]!.issues.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        {issuePayloads[item.id]!.checkRun ? 'Для цієї сторінки проблем у останньому запуску перевірок не знайдено.' : 'Перевірки SEO ще не запускалися.'}
                      </p>
                    ) : null}
                    {issuePayloads[item.id]?.issues.map((issue) => (
                      <div key={issue.id} className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={'rounded border px-2 py-1 text-[11px] uppercase ' + (
                            issue.severity === 'critical' || issue.severity === 'error' ? 'border-rose-900 text-rose-300'
                              : issue.severity === 'warning' ? 'border-amber-900 text-amber-300' : 'border-slate-700 text-slate-300'
                          )}>{issue.severity}</span>
                          <span className="text-xs text-slate-400">{issue.category}</span>
                          <code className="text-xs text-slate-500">{issue.checkId}</code>
                        </div>
                        <p className="mt-2 text-sm text-slate-200">{issue.message}</p>
                        {issue.recommendation ? <p className="mt-2 text-sm leading-5 text-emerald-300">Рекомендація: {issue.recommendation}</p> : null}
                        {Object.keys(issue.evidence).length > 0 ? (
                          <details className="mt-2">
                            <summary className="cursor-pointer text-xs text-slate-400">Докази перевірки</summary>
                            <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-slate-950 p-2 text-[11px] text-slate-400">{JSON.stringify(issue.evidence, null, 2)}</pre>
                          </details>
                        ) : null}
                      </div>
                    ))}
                    {issuePayloads[item.id]?.pagination.totalPages && issuePayloads[item.id]!.pagination.totalPages > 1 ? (
                      <div className="flex items-center justify-between border-t border-slate-800 pt-3">
                        <p className="text-xs text-slate-500">
                          Сторінка {issuePayloads[item.id]!.pagination.page} із {issuePayloads[item.id]!.pagination.totalPages}
                        </p>
                        <div className="flex gap-2">
                          <button type="button" disabled={issuePayloads[item.id]!.pagination.page <= 1 || issueLoading[item.id]} onClick={() => void loadIssues(item.id, issuePayloads[item.id]!.pagination.page - 1, issueSeverity)} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs disabled:opacity-40">Назад</button>
                          <button type="button" disabled={issuePayloads[item.id]!.pagination.page >= issuePayloads[item.id]!.pagination.totalPages || issueLoading[item.id]} onClick={() => void loadIssues(item.id, issuePayloads[item.id]!.pagination.page + 1, issueSeverity)} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs disabled:opacity-40">Далі</button>
                        </div>
                      </div>
                    ) : null}
                    {issuePayloads[item.id]?.checkRun ? (
                      <p className="text-[11px] text-slate-600">Запуск перевірок: {issuePayloads[item.id]!.checkRun?.checksVersion || 'версія не вказана'}</p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </article>
          ))}
        </div>
      ) : null}

      {data && data.pagination.totalPages > 1 ? (
        <div className="mt-5 flex items-center justify-between border-t border-slate-800 pt-4">
          <p className="text-xs text-slate-500">
            Сторінка {data.pagination.page} із {data.pagination.totalPages}
          </p>
          <div className="flex gap-2">
            <button type="button" disabled={page <= 1 || loading} onClick={() => setPage((current) => current - 1)} className="rounded-lg border border-slate-700 px-3 py-2 text-sm disabled:opacity-40">Назад</button>
            <button type="button" disabled={page >= data.pagination.totalPages || loading} onClick={() => setPage((current) => current + 1)} className="rounded-lg border border-slate-700 px-3 py-2 text-sm disabled:opacity-40">Далі</button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
