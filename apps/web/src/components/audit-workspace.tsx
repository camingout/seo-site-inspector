'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { findActiveAuditId, isAuditActive } from '@/lib/audit-history';
import { type DomainVersionCheck } from '@/lib/domain-version-check';
import { describePathProbe, shouldShowPathProbe } from '@/lib/domain-path-probe-label';
import AuditReportPanel from './audit-report-panel';
import MainAuditResult from './main-audit-result';
import AuditUrlInventory from './audit-url-inventory';

type AuditStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

interface AuditHistoryItem {
  id: string;
  siteUrl: string;
  mode: string;
  status: AuditStatus;
  createdAt: string;
  completedAt: string | null;
  totalUrls: number;
  processedUrls: number;
  hasReport: boolean;
  healthScore: number | null;
  reportKind: 'final_full' | 'provisional_express' | null;
}

interface AuditHistoryResponse {
  audits: AuditHistoryItem[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

interface CrawlSessionProgress {
  status: string;
  progress: { total: number; processed: number; remaining: number; percent: number };
  error: string | null;
}

interface TemplateAuditDiagnosticEvent {
  sequence: number;
  at: string;
  type: string;
  summary: string;
  urls: string[];
  details: Record<string, string | number | boolean>;
}

interface AuditProgressResponse {
  audit: {
    id: string;
    siteUrl: string;
    mode: string;
    auditType: 'full' | 'template_deep';
    status: AuditStatus;
    createdAt: string;
    startedAt: string | null;
    completedAt: string | null;
  };
  templateAudit: {
    inventoryUrlCount: number;
    selectedUrlCount: number;
    templateCount: number;
  } | null;
  templateDiagnostics: TemplateAuditDiagnosticEvent[];
  progress: {
    total: number;
    processed: number;
    remaining: number;
    percent: number;
  };
  urls: {
    completed: number;
    skipped: number;
    failed: number;
    discovered: number;
    queued: number;
    processing: number;
  };
  batches: {
    total: number;
    completed: number;
    queued: number;
    processing: number;
    failed: number;
  };
  sitemap: {
    validEntries: number;
    invalidEntries: number;
  };
  hasReport: boolean;
  reportKind: 'provisional_express' | 'final_full' | null;
  sessions: {
    express: CrawlSessionProgress | null;
    full: CrawlSessionProgress | null;
  } | null;
}

const statusLabels: Record<AuditStatus, string> = {
  queued: 'У черзі',
  running: 'Виконується',
  completed: 'Завершено',
  failed: 'Помилка',
  cancelled: 'Скасовано',
};

function isDocumentVisible(): boolean {
  return document.visibilityState === 'visible';
}

async function readJsonResponse<T>(response: Response, fallbackMessage: string): Promise<T> {
  const body = await response.text();
  try {
    return JSON.parse(body) as T;
  } catch {
    const detail = body.trim().replace(/\s+/g, ' ').slice(0, 240);
    throw new Error(
      `${fallbackMessage}: сервер повернув не JSON (HTTP ${response.status}).${detail ? ' ' + detail : ''}`,
    );
  }
}

function formatDate(value: string | null): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat('uk-UA', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

function Metric({ label, value, detail }: { label: string; value: number; detail?: string }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
      <p className="text-sm text-slate-400">{label}</p>
      <p className="mt-2 text-2xl font-semibold tabular-nums">{value.toLocaleString('uk-UA')}</p>
      {detail ? <p className="mt-1 text-xs text-slate-500">{detail}</p> : null}
    </div>
  );
}

function htaccessSnippet(primaryUrl: string, domain: string): string {
  const primaryHost = new URL(primaryUrl).hostname;
  const alternateHost = primaryHost === domain ? 'www.' + domain : domain;
  const escapedHost = alternateHost.replaceAll('.', '\\.');
  return [
    'RewriteEngine On',
    'RewriteCond %{HTTPS} !=on [OR]',
    'RewriteCond %{HTTP_HOST} ^' + escapedHost + '$ [NC]',
    'RewriteRule ^ ' + primaryUrl.replace(/\/$/, '') + '%{REQUEST_URI} [R=301,L]',
  ].join('\n');
}

export default function AuditWorkspace() {
  const [siteUrl, setSiteUrl] = useState('');
  const [mode, setMode] = useState<'combined' | 'sitemap' | 'crawl'>('combined');
  const [auditType, setAuditType] = useState<'full' | 'template_deep'>('full');
  const [domainCheck, setDomainCheck] = useState<DomainVersionCheck | null>(null);
  const [primaryUrl, setPrimaryUrl] = useState('');
  const [checkingDomain, setCheckingDomain] = useState(false);
  const [auditId, setAuditId] = useState<string | null>(null);
  const [history, setHistory] = useState<AuditHistoryResponse | null>(null);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const historyRequestId = useRef(0);
  const [audit, setAudit] = useState<AuditProgressResponse | null>(null);
  const [startingAudit, setStartingAudit] = useState<{ siteUrl: string; auditType: 'full' | 'template_deep'; mode: 'combined' | 'sitemap' | 'crawl' } | null>(null);
  const auditRequestId = useRef(0);
  const requestedAuditType = useRef<'full' | 'template_deep'>('full');
  const [submitting, setSubmitting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const domainCheckRequestId = useRef(0);

  const [scheduleCountdown, setScheduleCountdown] = useState<number | null>(null);
  const scheduleWaitingRef = useRef(false);

  useEffect(() => {
    const updateCountdown = () => {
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
      const remaining = minuteRemainder === 0
        ? (second === 0 ? 0 : 900 - second)
        : (15 - minuteRemainder) * 60 - second;
      if (minuteRemainder === 0 || remaining <= 0) scheduleWaitingRef.current = true;
      setScheduleCountdown(scheduleWaitingRef.current ? 0 : remaining);
    };

    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const refreshHistory = useCallback(async (page: number) => {
    const requestId = ++historyRequestId.current;
    try {
      const response = await fetch('/api/audits/history?page=' + page + '&pageSize=10', {
        cache: 'no-store',
      });
      const payload = await response.json() as AuditHistoryResponse | { error?: string };
      if (requestId !== historyRequestId.current) return;
      if (!response.ok) {
        throw new Error('error' in payload && payload.error ? payload.error : 'Не вдалося завантажити історію');
      }
      setHistoryError(null);
      const historyPayload = payload as AuditHistoryResponse;
      setHistory(historyPayload);
      setAuditId((current) => current ?? findActiveAuditId(historyPayload.audits));
    } catch (cause) {
      if (requestId !== historyRequestId.current) return;
      setHistoryError(cause instanceof Error ? cause.message : 'Не вдалося завантажити історію');
    } finally {
      if (requestId === historyRequestId.current) setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    const requestId = ++historyRequestId.current;
    const controller = new AbortController();
    const loadHistory = async () => {
      try {
        const response = await fetch('/api/audits/history?page=' + historyPage + '&pageSize=10', {
          cache: 'no-store',
          signal: controller.signal,
        });
        const payload = await response.json() as AuditHistoryResponse | { error?: string };
        if (controller.signal.aborted || requestId !== historyRequestId.current) return;
        if (!response.ok) {
          throw new Error('error' in payload && payload.error ? payload.error : 'Не вдалося завантажити історію');
        }
        setHistoryError(null);
        const historyPayload = payload as AuditHistoryResponse;
        setHistory(historyPayload);
        setAuditId((current) => current ?? findActiveAuditId(historyPayload.audits));
      } catch (cause) {
        if (controller.signal.aborted || requestId !== historyRequestId.current) return;
        setHistoryError(cause instanceof Error ? cause.message : 'Не вдалося завантажити історію');
      } finally {
        if (!controller.signal.aborted && requestId === historyRequestId.current) setHistoryLoading(false);
      }
    };

    void loadHistory();
    return () => {
      controller.abort();
      if (requestId === historyRequestId.current) historyRequestId.current += 1;
    };
  }, [historyPage]);

  const refreshAudit = useCallback(async (id: string, signal?: AbortSignal) => {
    const response = await fetch('/api/audits/' + encodeURIComponent(id), {
      cache: 'no-store',
      signal: signal ?? null,
    });
    const payload = await response.json() as AuditProgressResponse | { error?: string };
    if (signal?.aborted) return null;
    if (!response.ok) {
      throw new Error('error' in payload && payload.error ? payload.error : 'Не вдалося отримати стан аудиту');
    }
    setAudit(payload as AuditProgressResponse);
    setStartingAudit(null);
    return payload as AuditProgressResponse;
  }, []);

  useEffect(() => {
    if (!auditId) return;
    let cancelled = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();

    const schedule = (delay: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void poll(), delay);
    };

    const poll = async () => {
      if (cancelled || controller.signal.aborted || !isDocumentVisible() || inFlight) return;
      inFlight = true;
      let nextDelay = 5_000;
      let shouldContinue = true;
      try {
        const result = await refreshAudit(auditId, controller.signal);
        if (cancelled || controller.signal.aborted) return;
        // A missing response is tolerated; active audits keep their polling cycle.
        if (result && !isAuditActive(result.audit.status)) {
          shouldContinue = false;
        }
      } catch (cause) {
        if (cancelled || controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : 'Помилка оновлення прогресу');
        nextDelay = 10_000;
      } finally {
        inFlight = false;
        if (!cancelled && !controller.signal.aborted && shouldContinue && isDocumentVisible()) {
          schedule(nextDelay);
        }
      }
    };

    const refreshWhenVisible = () => {
      if (isDocumentVisible()) {
        if (timer) clearTimeout(timer);
        void poll();
      }
    };

    document.addEventListener('visibilitychange', refreshWhenVisible);
    window.addEventListener('focus', refreshWhenVisible);
    void poll();
    return () => {
      cancelled = true;
      controller.abort();
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      window.removeEventListener('focus', refreshWhenVisible);
      if (timer) clearTimeout(timer);
    };
  }, [auditId, refreshAudit]);

  const hasActiveHistory = Boolean(history?.audits.some((item) => isAuditActive(item.status)));

  useEffect(() => {
    if (!hasActiveHistory) return;
    let cancelled = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const pollHistory = async () => {
      if (cancelled || inFlight || !isDocumentVisible()) return;
      inFlight = true;
      try {
        await refreshHistory(historyPage);
      } finally {
        inFlight = false;
        if (!cancelled && isDocumentVisible()) {
          timer = setTimeout(pollHistory, 10_000);
        }
      }
    };
    const refreshWhenVisible = () => {
      if (isDocumentVisible()) {
        if (timer) clearTimeout(timer);
        void pollHistory();
      }
    };

    timer = setTimeout(pollHistory, 10_000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    window.addEventListener('focus', refreshWhenVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      window.removeEventListener('focus', refreshWhenVisible);
      if (timer) clearTimeout(timer);
    };
  }, [hasActiveHistory, historyPage, refreshHistory]);

  async function checkDomain(primary = primaryUrl) {
    const requestId = ++domainCheckRequestId.current;
    const requestedSiteUrl = siteUrl.trim();
    setError(null);
    setCheckingDomain(true);
    try {
      const response = await fetch('/api/domain-check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ siteUrl: requestedSiteUrl, ...(primary ? { primaryUrl: primary } : {}) }),
      });
      const payload = await response.json() as DomainVersionCheck | { error?: string };
      if (!response.ok || !('probes' in payload)) {
        throw new Error('error' in payload && payload.error ? payload.error : 'Не вдалося перевірити адреси сайту');
      }
      if (requestId !== domainCheckRequestId.current) return;
      setDomainCheck(payload);
      setPrimaryUrl(payload.primaryUrl ?? payload.suggestedPrimaryUrl ?? '');
    } catch (cause) {
      if (requestId !== domainCheckRequestId.current) return;
      setError(cause instanceof Error ? cause.message : 'Не вдалося перевірити адреси сайту');
    } finally {
      if (requestId === domainCheckRequestId.current) setCheckingDomain(false);
    }
  }

  async function submitAudit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The submitter field is not consistently exposed by every browser/React event path.
    // Capture the clicked audit button explicitly so template_deep can never silently
    // fall back to the default full audit.
    const selectedAuditType = requestedAuditType.current;
    setAuditType(selectedAuditType);
    setError(null);
    if (!siteUrl.trim()) { setError('Вкажи адресу сайту.'); return; }
    if (domainCheck?.ready) {
      await startAudit(selectedAuditType);
      return;
    }
    // If the user selected a canonical host, re-check that exact choice instead
    // of silently clearing it and reverting to automatic detection.
    await checkDomain(domainCheck ? primaryUrl : '');
  }

  async function startAudit(selectedAuditType: 'full' | 'template_deep' = auditType) {
    const selectedPrimary = domainCheck?.primaryUrl ?? domainCheck?.suggestedPrimaryUrl ?? primaryUrl;
    if (!domainCheck?.ready || !selectedPrimary) return;
    const requestId = ++auditRequestId.current;
    setError(null); setAudit(null); setAuditId(null); setSubmitting(true);
    setStartingAudit({ siteUrl: selectedPrimary, auditType: selectedAuditType, mode: selectedAuditType === 'template_deep' ? 'sitemap' : mode });
    try {
      const response = await fetch('/api/audits', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ siteUrl: selectedPrimary, primaryUrl: selectedPrimary, mode: selectedAuditType === 'template_deep' ? 'sitemap' : mode, auditType: selectedAuditType }),
      });
      const payload = await readJsonResponse<{ auditId?: string; error?: string; status?: string }>(response, 'Не вдалося створити аудит');
      if (!response.ok || !payload.auditId) throw new Error(payload.error ?? 'Не вдалося створити аудит');
      if (requestId !== auditRequestId.current) {
        void refreshHistory(1);
        return;
      }
      setAuditId(payload.auditId); setSiteUrl(selectedPrimary); setDomainCheck(null); setHistoryPage(1);
      void refreshHistory(1);
    } catch (cause) {
      if (requestId === auditRequestId.current) {
        setStartingAudit(null);
        setError(cause instanceof Error ? cause.message : 'Не вдалося створити аудит');
      }
    } finally { setSubmitting(false); }
  }

  async function cancelAudit(id: string) {
    if (!window.confirm('Зупинити цей аудит? Уже збережені результати залишаться в історії.')) return;
    setCancelling(true);
    setError(null);
    try {
      const response = await fetch('/api/audits/' + encodeURIComponent(id) + '/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      });
      const payload = await response.json() as { cancelled?: boolean; error?: string };
      if (!response.ok || !payload.cancelled) throw new Error(payload.error ?? 'Не вдалося зупинити аудит');
      await refreshAudit(id);
      await refreshHistory(historyPage);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не вдалося зупинити аудит');
    } finally {
      setCancelling(false);
    }
  }
  async function retryAudit(id: string) {
    const requestId = ++auditRequestId.current;
    setError(null);
    setRetrying(true);
    try {
      const response = await fetch('/api/audits/' + encodeURIComponent(id) + '/retry', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      });
      const payload = await response.json() as { auditId?: string; error?: string };
      if (payload.auditId) {
        if (requestId === auditRequestId.current) {
          setAudit(null);
          setAuditId(payload.auditId);
        }
        setHistoryPage(1);
        void refreshHistory(1);
      }
      if (!response.ok || !payload.auditId) {
        throw new Error(payload.error ?? 'Не вдалося повторити аудит');
      }
    } catch (cause) {
      if (requestId === auditRequestId.current) {
        setError(cause instanceof Error ? cause.message : 'Не вдалося повторити аудит');
      }
    } finally {
      setRetrying(false);
    }
  }

  const isActive = audit?.audit.status === 'queued' || audit?.audit.status === 'running';

  return (
    <div className="grid w-full min-w-0 gap-5 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)] lg:gap-6">
      <section id="new-audit-form" className="min-w-0 max-w-full scroll-mt-24 rounded-xl border border-border bg-surface-1 p-4 sm:p-5 lg:p-6">
        <div className="mb-6">
          <p className="text-xs font-semibold tracking-[0.16em] text-accent uppercase">Новий аудит</p>
          <h2 className="mt-2 text-2xl font-semibold">Перевір свій сайт</h2>
          <p className="mt-2 text-sm leading-6 text-text-secondary">
            Запусти технічний SEO-обхід. Прогрес зберігатиметься в базі, навіть якщо закрити цю вкладку.
          </p>
        </div>

        <form onSubmit={submitAudit} className="space-y-5">
          <div>
            <label htmlFor="site-url" className="mb-2 block text-sm font-medium text-slate-300">
              Адреса сайту
            </label>
            <input
              id="site-url"
              type="url"
              required
              value={siteUrl}
              onChange={(event) => { domainCheckRequestId.current += 1; setCheckingDomain(false); setSiteUrl(event.target.value); requestedAuditType.current = 'full'; setDomainCheck(null); setPrimaryUrl(''); }}
              placeholder="https://example.com"
              className="w-full rounded-xl border border-border bg-canvas px-4 py-3 text-base outline-none transition placeholder:text-slate-600 focus:border-sky-500 focus:ring-2 focus:ring-sky-500/20"
            />
          </div>

          {domainCheck?.ready ? (
            <div>
              <label htmlFor="audit-mode" className="mb-2 block text-sm font-medium text-slate-300">
                Джерело URL для повного аудиту
              </label>
              <select
                id="audit-mode"
                value={mode}
                onChange={(event) => setMode(event.target.value as typeof mode)}
                className="w-full rounded-xl border border-border bg-canvas px-4 py-3 outline-none focus:border-accent"
              >
                <option value="combined">Sitemap + внутрішні посилання</option>
                <option value="sitemap">Лише sitemap</option>
                <option value="crawl">Лише обхід посилань</option>
              </select>
            </div>
          ) : null}

          <p className="text-sm leading-6 text-slate-500">
            Аудит підтримує сайти із sitemap до 500 унікальних сторінок.
          </p>

          {error ? (
            <p role="alert" className="text-sm leading-6 text-rose-300">
              {error}
            </p>
          ) : null}

          {domainCheck ? (
            <div className="min-w-0 max-w-full space-y-4 overflow-hidden">
              <div>
                <h3 className="font-semibold text-slate-100">Перевірка основної адреси</h3>
                <p className="mt-2 break-words text-sm leading-6 text-text-secondary">Сайт має відкриватися за однією HTTPS-адресою. Два незалежно доступні хости можуть створювати дублікати сторінок і розділяти пошукові сигнали.</p>
                <p className="mt-2 break-words text-xs leading-5 text-slate-500">Додатковий тестовий URL перевіряє лише те, чи зберігають перенаправлення шлях і query-параметри. Його HTTP-код не є перевіркою коректності 404: тестовий шлях навмисно не має відповідної сторінки. Перевірка 404 для неіснуючих URL належить до окремого блоку SEO-аудиту.</p>
              </div>
              <div className="min-w-0 divide-y divide-slate-800">
                {domainCheck.probes.map((probe) => (
                  <div key={probe.url} className="min-w-0 max-w-full overflow-hidden px-1 py-3 text-xs first:pt-1 last:pb-1">
                    <p className="min-w-0 break-all font-medium text-slate-200">{probe.url}</p>
                    <p className={probe.error ? 'mt-1 text-amber-300' : 'mt-1 text-slate-400'}>
                      {probe.error ? 'Не вдалося перевірити' : 'HTTP ' + probe.status}
                      {probe.stage ? ' · Етап: ' + ({ dns: 'DNS', connection: 'з’єднання', tls: 'TLS', http: 'HTTP', redirect: 'перенаправлення', validation: 'перевірка адреси', unknown: 'невідомо' }[probe.stage]) : ''}
                      {probe.finalUrl ? ' · Фінальна адреса: ' + probe.finalUrl : ''}
                    </p>
                    {probe.error ? <p className="mt-1 break-words text-amber-200">Помилка {probe.errorCode ?? 'unknown'}: {probe.error}</p> : null}
                    {probe.diagnostics ? <p className="mt-1 break-words text-slate-400">HTTP-відповідь: {probe.diagnostics.status ?? 'невідомо'} · Отримано байтів: {probe.diagnostics.bytesReceived ?? 'невідомо'} · Тіло повне: {probe.diagnostics.responseComplete === true ? 'так' : probe.diagnostics.responseComplete === false ? 'ні' : 'невідомо'}</p> : null}
                    {probe.diagnostics?.responseHeaders?.location ? <p className="mt-1 min-w-0 break-all text-slate-500">Останній Location: {probe.diagnostics.responseHeaders.location}</p> : null}
                    {probe.status !== null && probe.status >= 400 ? <p className="mt-1 text-amber-300">Сервер повернув HTTP {probe.status}; це відповідь сервера, а не помилка DNS/TLS.</p> : null}
                    {(probe.diagnostics?.redirectChain ?? probe.redirectChain).length ? <p className="mt-1 min-w-0 break-all text-slate-500">Перенаправлення: {(probe.diagnostics?.redirectChain ?? probe.redirectChain).map((hop) => hop.status + ' → ' + hop.to).join(' · ')}</p> : null}
                    {shouldShowPathProbe(probe) ? (
                      <>
                        <p className={probe.pathPreserved === true ? 'mt-1 break-words text-slate-500' : 'mt-1 break-words text-amber-300'}>
                          Збереження шляху й query під час редіректу: {describePathProbe(probe)}
                        </p>
                        {probe.pathProbeFinalUrl ? <p className="mt-1 min-w-0 break-all text-slate-500">Фінальна адреса тестового URL: {probe.pathProbeFinalUrl}</p> : null}
                      </>
                    ) : null}
                    {probe.pathProbeError ? <p className="mt-1 break-words text-amber-200">Помилка тесту шляху {probe.pathProbeErrorCode ?? 'unknown'}: {probe.pathProbeError}</p> : null}
                  </div>
                ))}
              </div>
              {domainCheck.duplicateHosts || !domainCheck.suggestedPrimaryUrl || !domainCheck.ready ? (
                <div>
                  <label htmlFor="primary-url" className="mb-2 block text-sm font-medium text-slate-300">Основна адреса сайту</label>
                  <select id="primary-url" value={primaryUrl} onChange={(event) => setPrimaryUrl(event.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-3 text-sm outline-none focus:border-sky-500">
                    <option value="">Обери основну адресу</option>
                    <option value={'https://' + domainCheck.domain + '/'}>{'https://' + domainCheck.domain}</option>
                    <option value={'https://www.' + domainCheck.domain + '/'}>{'https://www.' + domainCheck.domain}</option>
                  </select>
                </div>
              ) : null}
              {domainCheck.issues.map((issue) => <p key={issue} className="text-sm text-rose-300">• {issue}</p>)}
              {domainCheck.warnings.map((warning) => <p key={warning} className="text-sm text-amber-300">• {warning}</p>)}
              {!domainCheck.ready && primaryUrl ? (
                <div className="space-y-3">
                  <p className="text-sm font-medium text-slate-200">Приклад правила для Apache (.htaccess)</p>
                  <pre className="overflow-x-auto whitespace-pre text-xs leading-5 text-sky-200">{htaccessSnippet(primaryUrl, domainCheck.domain)}</pre>
                  <p className="text-xs leading-5 text-slate-500">Додай правило до наявного .htaccess перед правилами CMS, не замінюючи весь файл. Переконайся, що mod_rewrite увімкнений. Для Nginx, CDN або проксі потрібне відповідне правило. Не вставляй приклад без адаптації; перевір відсутність циклів і збереження шляхів та параметрів URL.</p>
                </div>
              ) : null}
              {domainCheck.ready ? <p className="text-sm font-medium text-emerald-300">Основну адресу підтверджено. {domainCheck.warnings.length ? 'Недоступні варіанти залишилися окремими попередженнями.' : 'Перевірені альтернативні адреси ведуть на неї.'}</p> : null}
              <button type="button" onClick={() => void checkDomain(primaryUrl)} disabled={checkingDomain || !primaryUrl} className="w-full rounded-lg border border-slate-600 px-4 py-3 text-sm font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-50">
                {checkingDomain ? 'Перевіряємо чотири адреси…' : 'Перевірити ще раз'}
              </button>
            </div>
          ) : null}
          {!domainCheck ? (
            <button type="submit" name="action" value="primary_check" onClick={() => { requestedAuditType.current = 'full'; }} disabled={checkingDomain || submitting || retrying || !siteUrl.trim()} className="flex min-h-14 w-full items-center justify-center rounded-xl bg-accent px-4 py-3 text-center font-semibold text-accent-contrast transition hover:bg-accent-strong disabled:cursor-not-allowed disabled:opacity-50">
              {checkingDomain ? 'Перевіряємо основну адресу…' : 'Первинна перевірка сайту'}
            </button>
          ) : null}
          {domainCheck?.ready ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <button type="submit" name="auditType" value="full" onClick={() => { requestedAuditType.current = 'full'; }} disabled={checkingDomain || submitting || retrying} className="flex min-h-14 items-center justify-center rounded-xl bg-emerald-500 px-4 py-3 text-center font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50">
                  {submitting ? 'Створюємо аудит…' : 'Повний аудит сайту'}
                </button>
                <button type="submit" name="auditType" value="template_deep" onClick={() => { requestedAuditType.current = 'template_deep'; }} disabled={checkingDomain || submitting || retrying} className="flex min-h-14 items-center justify-center rounded-xl border border-accent/70 bg-surface-2 px-4 py-3 text-center font-semibold text-text-primary transition hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50">
                  {submitting ? 'Створюємо аудит…' : 'Глибокий аудит шаблонів'}
                </button>
              </div>
              <p className="text-xs leading-5 text-slate-500">
                Повний аудит обходить усі доступні URL. Глибокий аудит групує URL із sitemap за шаблонами та поглиблено перевіряє репрезентативні сторінки.
              </p>
            </>
          ) : null}
        </form>
      </section>

      <MainAuditResult auditId={auditId} hasReport={Boolean(audit?.hasReport && audit.reportKind)} reportKind={audit?.reportKind ?? null} siteUrl={audit?.audit.siteUrl ?? null} />

      {audit?.hasReport && audit.reportKind ? (
        <div className="min-w-0 max-w-full lg:col-span-2">
          <AuditReportPanel key={audit.audit.id} auditId={audit.audit.id} siteUrl={audit.audit.siteUrl} showSummary={false} />
        </div>
      ) : null}

      <section className="lg:col-span-2 min-w-0 rounded-xl border border-border bg-surface-1 p-4 sm:p-5 lg:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold tracking-[0.16em] text-accent uppercase">Моніторинг</p>
            <h2 className="mt-2 text-2xl font-semibold">Стан аудиту</h2>
          </div>
          {audit ? (
            <span className={
              audit.audit.status === 'completed'
                ? 'rounded-full border border-emerald-800 bg-emerald-950/50 px-3 py-1 text-xs font-medium text-emerald-300'
                : audit.audit.status === 'failed' || audit.audit.status === 'cancelled'
                  ? 'rounded-full border border-rose-800 bg-rose-950/50 px-3 py-1 text-xs font-medium text-rose-300'
                  : 'rounded-full border border-sky-800 bg-sky-950/50 px-3 py-1 text-xs font-medium text-sky-300'
            }>
              {statusLabels[audit.audit.status] ?? audit.audit.status}
            </span>
          ) : null}
        </div>

        {!audit && startingAudit ? (
          <div className="mt-6 space-y-4 rounded-xl border border-sky-900/70 bg-sky-950/20 p-5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-sky-800 bg-sky-950/50 px-3 py-1 text-xs font-medium text-sky-300">Запускається</span>
              <span className="text-xs text-slate-500">Очікуємо перші дані від сервера</span>
            </div>
            <div className="min-w-0">
              <p className="break-all text-sm font-medium text-slate-200">{startingAudit.siteUrl}</p>
              <span className="mt-2 inline-flex rounded-full border border-sky-800 bg-sky-950/50 px-3 py-1 text-xs font-semibold text-sky-200">
                {startingAudit.auditType === 'template_deep' ? 'Глибокий аудит шаблонів' : 'Повний аудит сайту'}
              </span>
              <p className="mt-2 text-xs text-slate-400">
                {startingAudit.auditType === 'template_deep' ? 'Джерело URL: sitemap' : startingAudit.mode === 'combined' ? 'Джерело URL: sitemap + внутрішні посилання' : startingAudit.mode === 'sitemap' ? 'Джерело URL: лише sitemap' : 'Джерело URL: лише внутрішні посилання'}
              </p>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-800">
              <div className="h-full w-1/3 animate-pulse rounded-full bg-sky-400" />
            </div>
          </div>
        ) : !audit ? (
          <div className="mt-8 flex min-h-72 flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 px-6 text-center">
            <div className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-slate-800 text-xl">⌁</div>
            <p className="font-medium text-slate-300">Поки немає активного аудиту</p>
            <p className="mt-2 max-w-sm text-sm leading-6 text-slate-500">
              Після запуску тут з’являться статус, кількість оброблених сторінок і прогрес обходу.
            </p>
          </div>
        ) : (
          <div className="mt-6 space-y-6">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-slate-200">{audit.audit.siteUrl}</p>
              <span className="mt-2 inline-flex rounded-full border border-sky-800 bg-sky-950/50 px-3 py-1 text-xs font-semibold text-sky-200">
                {audit.audit.auditType === 'template_deep' ? 'Глибокий аудит шаблонів' : 'Повний аудит сайту'}
              </span>
              <p className="mt-1 break-all text-xs text-slate-500">ID: {audit.audit.id}</p>
              <p className="mt-1 text-xs text-slate-500">Створено: {formatDate(audit.audit.createdAt)}</p>
            </div>

            <div>
              <div className="mb-2 flex items-end justify-between gap-3">
                <span className="text-sm text-slate-400">{audit.audit.auditType === 'template_deep' ? 'Прогрес вибіркового обходу шаблонів' : 'Прогрес повного обходу'}</span>
                <span className="text-2xl font-semibold tabular-nums">{audit.progress.percent}%</span>
              </div>
              <div
                role="progressbar"
                aria-label="Прогрес обходу URL"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={audit.progress.percent}
                className="h-3 overflow-hidden rounded-full bg-slate-800"
              >
                <div
                  className="h-full rounded-full bg-sky-400 transition-all duration-500"
                  style={{ width: audit.progress.percent + '%' }}
                />
              </div>
              <p className="mt-2 text-xs text-slate-500">
                {audit.progress.processed.toLocaleString('uk-UA')} оброблено з {audit.progress.total.toLocaleString('uk-UA')} URL · залишилося {audit.progress.remaining.toLocaleString('uk-UA')}
              </p>
              {audit.audit.auditType === 'template_deep' && audit.templateAudit ? (
                <p className="mt-2 text-xs leading-5 text-sky-200/80">
                  У sitemap: {audit.templateAudit.inventoryUrlCount.toLocaleString('uk-UA')} URL · відібрано для глибокої перевірки: {audit.templateAudit.selectedUrlCount.toLocaleString('uk-UA')} · груп шаблонів: {audit.templateAudit.templateCount.toLocaleString('uk-UA')}.
                </p>
              ) : null}
            </div>

            {audit.audit.auditType === 'template_deep' && audit.templateDiagnostics.length > 0 ? (
              <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-4" aria-label="Журнал діагностики Template Discovery">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-medium text-slate-200">Журнал Template Discovery</h3>
                  <span className="text-xs tabular-nums text-slate-500">{audit.templateDiagnostics.length} подій</span>
                </div>
                <p className="mt-1 text-xs leading-5 text-slate-500">
                  Послідовність відбору, сигнали HTML, мовні групи та використання ліміту. Журнал зберігається разом із прогресом аудиту.
                </p>
                <ol className="mt-4 max-h-96 space-y-3 overflow-y-auto pr-1">
                  {[...audit.templateDiagnostics].reverse().map((event) => (
                    <li key={event.sequence} className="border-l border-slate-700 pl-3">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-xs font-semibold text-sky-200">{event.type}</span>
                        <time className="text-xs text-slate-500">{formatDate(event.at)}</time>
                      </div>
                      <p className="mt-1 text-sm leading-5 text-slate-300">{event.summary}</p>
                      {event.urls.length > 0 ? (
                        <ul className="mt-1 space-y-1 text-xs text-slate-400">
                          {event.urls.map((url) => <li key={url} className="break-all">{url}</li>)}
                        </ul>
                      ) : null}
                      {Object.keys(event.details).length > 0 ? (
                        <p className="mt-1 break-words text-xs text-slate-500">
                          {Object.entries(event.details).map(([key, value]) => key + ': ' + String(value)).join(' · ')}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}

            {audit.sessions ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {(['express', 'full'] as const).map((kind) => {
                  const session = audit.sessions?.[kind];
                  if (!session) return null;
                  return (
                    <div key={kind} className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                      <div className="flex items-center justify-between gap-3">
                        <p className="font-medium text-slate-200">{kind === 'express' ? 'Express Audit' : audit.audit.auditType === 'template_deep' ? 'Template Deep Audit' : 'Full Audit'}</p>
                        <span className="text-xs text-slate-400">{statusLabels[session.status as AuditStatus] ?? session.status}</span>
                      </div>
                      <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-800">
                        <div className="h-full rounded-full bg-sky-400 transition-all" style={{ width: session.progress.percent + '%' }} />
                      </div>
                      <p className="mt-2 text-xs text-slate-500">
                        {session.progress.processed.toLocaleString('uk-UA')} із {session.progress.total.toLocaleString('uk-UA')} URL · {session.progress.percent}%
                      </p>
                      {session.error ? <p className="mt-2 text-xs text-rose-300">{session.error}</p> : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Metric label="Успішно" value={audit.urls.completed} />
              <Metric label="У черзі" value={audit.urls.queued + audit.urls.discovered} />
              <Metric label="У процесі" value={audit.urls.processing} />
              <Metric label="Пропущено" value={audit.urls.skipped} />
              <Metric label="Помилки URL" value={audit.urls.failed} />
              <div className="relative rounded-xl border border-slate-800 bg-slate-950/70 p-4">
                <span
                  className="absolute right-3 top-3 text-[10px] tabular-nums text-slate-500"
                  title="До наступного спільного запуску worker за розкладом Europe/Kyiv; час орієнтовний"
                  aria-label={scheduleCountdown === 0 || scheduleCountdown === null
                    ? 'Очікуємо запуск worker за розкладом'
                    : 'До наступного планового запуску worker'}
                >
                  ◷ {scheduleCountdown === null || scheduleCountdown === 0
                    ? 'Очікуємо запуск'
                    : String(Math.floor(scheduleCountdown / 60)).padStart(2, '0') + ':' + String(scheduleCountdown % 60).padStart(2, '0')}
                </span>
                <p className="pr-24 text-sm text-slate-400">Пакети</p>
                <p className="mt-2 text-2xl font-semibold tabular-nums">{audit.batches.completed.toLocaleString('uk-UA')}</p>
                <p className="mt-1 text-xs text-slate-500">із {audit.batches.total.toLocaleString('uk-UA')} завершено</p>
              </div>
            </div>

            <div className="flex flex-wrap gap-x-5 gap-y-2 border-t border-slate-800 pt-4 text-xs text-slate-500">
              <span>Sitemap: {audit.sitemap.validEntries} валідних</span>
              <span>{audit.sitemap.invalidEntries} некоректних</span>
              <span>{audit.batches.failed} пакетів із помилкою</span>
            </div>

            {audit.audit.status === 'completed' && audit.hasReport ? (
              <div className="rounded-xl border border-emerald-900/70 bg-emerald-950/30 p-4 text-sm text-emerald-200">
                Повний аудит завершено. Фінальний звіт сформовано та збережено.
              </div>
            ) : audit.audit.status === 'failed' ? (
              <div className="rounded-xl border border-rose-900/70 bg-rose-950/30 p-4 text-sm text-rose-200">
                <p>{audit.hasReport && audit.reportKind === 'provisional_express'
                  ? 'Повний аудит не завершився; попередній результат Express Audit збережено.'
                  : 'Аудит завершився з помилкою. Дані про виконані URL збережено.'}</p>
                <button
                  type="button"
                  onClick={() => void retryAudit(audit.audit.id)}
                  disabled={retrying || submitting}
                  className="mt-3 rounded-lg bg-rose-400 px-4 py-2 font-semibold text-slate-950 transition hover:bg-rose-300 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {retrying ? 'Створюємо повторний аудит…' : 'Повторити аудит'}
                </button>
              </div>
            ) : audit.audit.status === 'running' && audit.hasReport && audit.reportKind === 'provisional_express' ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-800 bg-amber-950/30 p-4">
                <p className="text-sm text-amber-200">Попередній результат Express Audit доступний; Full Audit продовжує роботу.</p>
                <button
                  type="button"
                  onClick={() => void cancelAudit(audit.audit.id)}
                  disabled={cancelling || retrying || submitting}
                  className="rounded-lg border border-rose-800 bg-rose-950/40 px-4 py-2 text-sm font-semibold text-rose-200 transition hover:bg-rose-900/60 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {cancelling ? 'Зупиняємо аудит…' : 'Зупинити аудит'}
                </button>
              </div>
            ) : isActive ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-slate-500">Оновлення прогресу автоматично кожні 5 секунд.</p>
                <button
                  type="button"
                  onClick={() => void cancelAudit(audit.audit.id)}
                  disabled={cancelling || retrying || submitting}
                  className="rounded-lg border border-rose-800 bg-rose-950/40 px-4 py-2 text-sm font-semibold text-rose-200 transition hover:bg-rose-900/60 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {cancelling ? 'Зупиняємо аудит…' : 'Зупинити аудит'}
                </button>
              </div>
            ) : null}
          </div>
        )}
      </section>

      <section className="lg:col-span-2 rounded-xl border border-border bg-surface-1 p-4 sm:p-5 lg:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold tracking-[0.16em] text-accent uppercase">Збережені дані</p>
            <h2 className="mt-2 text-2xl font-semibold">Історія аудитів</h2>
            <p className="mt-1 text-sm text-slate-500">Відкривай попередні запуски та повертайся до їхніх звітів.</p>
          </div>
          <button
            type="button"
            onClick={() => {
              setHistoryLoading(true);
              setHistoryError(null);
              void refreshHistory(historyPage);
            }}
            disabled={historyLoading}
            className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-300 disabled:opacity-50"
          >
            {historyLoading ? 'Оновлення…' : 'Оновити'}
          </button>
        </div>
        {historyError ? <p role="alert" className="mt-4 text-sm text-rose-300">{historyError}</p> : null}
        {!historyLoading && history?.audits.length === 0 ? (
          <p className="mt-5 rounded-xl border border-dashed border-slate-700 p-5 text-sm text-slate-500">
            Історія поки порожня. Перший аудит з’явиться тут після запуску.
          </p>
        ) : null}
        {history?.audits.length ? (
          <div className="mt-5 divide-y divide-slate-800">
            {history.audits.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setError(null);
                  auditRequestId.current += 1;
                  document.getElementById('main-audit-result')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  if (auditId === item.id) {
                    void refreshAudit(item.id).catch((cause: unknown) => {
                      setError(cause instanceof Error ? cause.message : 'Не вдалося відкрити аудит');
                    });
                    return;
                  }
                  setAudit(null);
                  setAuditId(item.id);
                }}
                aria-current={auditId === item.id ? 'true' : undefined}
                className={
                  'flex w-full flex-col gap-3 rounded-lg px-3 py-4 text-left transition sm:flex-row sm:items-center sm:justify-between hover:bg-slate-800/50 ' +
                  (auditId === item.id ? 'bg-slate-800/70 ring-1 ring-sky-700/60' : '')
                }
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-slate-200">{item.siteUrl}</span>
                  <span className="mt-1 block text-xs text-slate-500">
                    {formatDate(item.createdAt)} · {item.totalUrls.toLocaleString('uk-UA')} URL · {item.processedUrls.toLocaleString('uk-UA')} оброблено
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-3">
                  <span className="text-xs text-slate-400">{statusLabels[item.status]}</span>
                  {item.hasReport ? (
                    <span className="rounded-full border border-emerald-900 bg-emerald-950/40 px-2 py-1 text-xs text-emerald-300">
                      {item.reportKind === 'provisional_express' ? 'Express' : 'Звіт'}
                    </span>
                  ) : null}
                  {item.healthScore !== null ? (
                    <span className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs tabular-nums text-slate-200">
                      {Math.round(item.healthScore)}/100
                    </span>
                  ) : null}
                  {auditId === item.id ? <span className="text-xs text-sky-300">Відкрито</span> : null}
                </span>
              </button>
            ))}
          </div>
        ) : null}
        {history?.pagination.totalPages && history.pagination.totalPages > 1 ? (
          <div className="mt-4 flex items-center justify-between border-t border-slate-800 pt-4">
            <span className="text-xs text-slate-500">
              Сторінка {history.pagination.page} із {history.pagination.totalPages} · {history.pagination.total} аудитів
            </span>
            <span className="flex gap-2">
              <button
                type="button"
                disabled={historyPage <= 1 || historyLoading}
                onClick={() => {
                  const next = historyPage - 1;
                  setHistoryLoading(true);
                  setHistoryPage(next);
                }}
                className="rounded-lg border border-slate-700 px-3 py-2 text-sm disabled:opacity-40"
              >Назад</button>
              <button
                type="button"
                disabled={historyPage >= history.pagination.totalPages || historyLoading}
                onClick={() => {
                  const next = historyPage + 1;
                  setHistoryLoading(true);
                  setHistoryPage(next);
                }}
                className="rounded-lg border border-slate-700 px-3 py-2 text-sm disabled:opacity-40"
              >Далі</button>
            </span>
          </div>
        ) : null}
      </section>
      {audit ? <AuditUrlInventory key={audit.audit.id} auditId={audit.audit.id} /> : null}
    </div>
  );
}
