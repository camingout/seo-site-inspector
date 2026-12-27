'use client';

import { useEffect, useRef, useState } from 'react';
import { findingModuleId } from '@/lib/audit-report';

type Severity = 'critical' | 'error' | 'warning' | 'notice' | 'recommendation';

interface ActionableIssueView {
  id: string;
  checks: string[];
  title: string;
  explanation: string;
  recommendedAction: string | null;
  severity: Severity;
  disposition: 'problem' | 'coverage_note';
  observationConfidence: 'confirmed' | 'insufficient_data';
  causeConfidence: 'confirmed' | 'probable' | 'hypothesis' | 'unknown';
  representativeUrl: string;
  similarUrls: string[];
  affectedUrlCount: number;
  evidence: Array<{ url: string; evidence: Record<string, unknown> }>;
  causeNote: string;
}

interface AuditReportResponse {
  reportKind: 'provisional_express' | 'final_full';
  generatedAt: string;
  audit: {
    auditType?: 'full' | 'template_deep';
    templateAudit?: {
      inventoryUrlCount: number;
      selectedUrlCount: number;
      checkedUrlCount: number;
      templates: Array<{
        key: string;
        label: string;
        urlCount: number;
        selectedUrls: string[];
        checkedUrls: string[];
        checkedUrlCount: number;
        representativeGroups?: string[][];
        representativeResults?: Array<{
          url: string;
          outcome:
            | 'checked'
            | 'http_error'
            | 'redirect'
            | 'non_html'
            | 'no_content'
            | 'partial_content'
            | 'fetch_failed'
            | 'skipped'
            | 'not_parsed'
            | 'not_attempted';
          httpStatus: number | null;
          contentType: string | null;
          reason: string | null;
        }>;
        selectionReason: string;
        detectedSignals?: Array<{
          type: string;
          confidence: number;
          evidence: string[];
          representativeUrls: string[];
        }>;
        hreflangGroups?: string[][];
        hreflangOnlyUrls?: string[];
      }>;
    };
    discoveredUrls: number;
    crawledPages: number;
    attemptedUrls?: number;
    completedUrls?: number;
    failedUrls?: number;
    skippedUrls?: number;
    httpErrorUrls?: number;
    auditScope?: {
      kind: 'express';
      reason:
        | 'robots_missing_and_sitemap_missing'
        | 'sitemap_inventory_incomplete'
        | 'site_exceeds_express_threshold';
      maxPages: 25;
      maxDepth: 1;
      selectionStrategy: 'homepage_then_first_unique_in_scope_links_in_document_order';
      message: string;
    };
  };
  summary: {
    totalChecks: number;
    passedChecks: number;
    failedChecks: number;
    skippedChecks: number;
    insufficientDataChecks: number;
    findingGroups: number;
    affectedPages: number;
  };
  healthScore: {
    overallScore: number | null;
    coverage: number;
    criticalIssues: number;
    explanation: string;
    modules: Array<{
      module: string;
      weight: number;
      score: number | null;
      penalty: number;
      status: string;
      totalChecks: number;
      testedChecks: number;
      insufficientDataChecks: number;
      skippedChecks: number;
      failedChecks: number;
      affectedPages: number;
      explanation: string;
    }>;
  };
  severityCounts: Record<Severity, number>;
  sitemapProfile: {
    inventory: 'complete' | 'partial';
    sampledUrlCount: number;
    documentCount: number;
    fetchFailureCount: number;
    truncated: boolean;
    fetchedAt?: string | null;
    lastmod: {
      validCount: number;
      invalidCount: number;
      missingCount: number;
      validCoveragePercent: number;
    };
    pathDepthDistribution: Array<{ depth: number; urlCount: number }>;
    localePrefixHints: Array<{ prefix: string; urlCount: number }>;
  } | null;
  siteDiagnostics: {
    generatedAt: string;
    signals: Array<{
      kind: 'google_presence' | 'domain_registration' | 'sitemap_freshness';
      status: 'available' | 'unavailable' | 'inconclusive';
      checkedAt: string;
      source: string;
      note: string | null;
      checkedUrlCount?: number | null;
      indexedUrlCount?: number | null;
      evidenceUrls?: string[];
      inspections?: Array<{
        url: string;
        verdict: string | null;
        coverageState: string | null;
        lastCrawlTime: string | null;
        googleCanonical: string | null;
        userCanonical: string | null;
        referringSitemaps: string[];
      }>;
      registered?: boolean | null;
      registrationAt?: string | null;
      expirationAt?: string | null;
      registrar?: string | null;
      documentCount?: number | null;
      inventoryStatus?: 'complete' | 'partial' | null;
      fetchFailureCount?: number | null;
      truncated?: boolean | null;
      totalUrlCount?: number | null;
      validLastmodCount?: number | null;
      newestLastmodAt?: string | null;
      oldestLastmodAt?: string | null;
      fetchedAt?: string | null;
    }>;
    insights: Array<{
      code: string;
      severity: 'info' | 'warning';
      confidence: 'low' | 'medium' | 'high';
      message: string;
      evidence: string[];
    }>;
  } | null;
  sitemapCoverage: {
    status: 'passed' | 'failed' | 'skipped' | 'insufficient_data';
    discoveredUrlCount: number;
    inSitemapCount: number;
    missingFromSitemapCount: number;
    missingFromSitemapPercent: number;
    missingUrls: string[];
    missingUrlsTruncated: boolean;
    coverageComplete: boolean;
  } | null;
  modulePages?: Record<string, number>;
  moduleSeverities?: Record<string, Severity>;
  relationshipRootCauses?: Array<{
    id: string;
    confidence: 'confirmed' | 'probable' | 'unknown';
    findingCount: number;
    affectedUrls: string[];
    findings: Array<{
      check: string;
      message: string;
      relationshipRoles: string[];
      affectedUrls: string[];
    }>;
  }>;
  actionableIssues?: ActionableIssueView[];
  findings: Array<{
    templateAssessment?: {
      classification:
        'confirmed_template_problem' | 'likely_systemic_problem' | 'individual_url_issue';
      templateKeys: string[];
      matchedRepresentativeCount: number;
      checkedRepresentativeCount: number;
    };
    check: string;
    category: string;
    scope: string;
    severity: Severity;
    message: string;
    recommendation: string | null;
    occurrences: number;
    affectedUrlCount: number;
    affectedUrls: string[];
    affectedUrlsPage?: number;
    affectedUrlsPageSize?: number;
    affectedUrlsHasMore?: boolean;
    hreflangDetails?: Array<{ url: string; evidence: Record<string, unknown> }>;
    relationshipDetails?: Array<{ url: string; evidence: Record<string, unknown> }>;
    linkDetails?: Array<{
      sourceUrl: string | null;
      targetUrl: string;
      anchorTexts: string[];
      occurrences: number;
      targetStatus: number | null;
      finalUrl: string | null;
      redirectChain: unknown[];
      robotsStatus: string | null;
      robotsMatchedRule: string | null;
    }>;
    linkDetailsTotal?: number;
    linkDetailsPage?: number;
    linkDetailsPageSize?: number;
    linkDetailsHasMore?: boolean;
    sitemapDetails?: Array<{
      url: string;
      count: number | null;
      sources: string[];
      sourceSitemaps: string[];
      relatedUrls: string[];
      finalUrl: string | null;
      redirectCount: number | null;
    }>;
    sitemapDetailsTotal?: number;
    sitemapWarningDetails?: Array<{ url: string; reason: string; sourceSitemap: string | null }>;
    sitemapWarningDetailsTotal?: number;
    crawlFailureDetails?: {
      failureCount: number;
      failures: Array<{
        requestedUrl: string;
        finalUrl: string | null;
        status: number | null;
        error: string | null;
      }>;
    };
    sitemapFetchFailureDetails?: {
      failureCount: number;
      failures: Array<{ url: string; sourceSitemap: string | null; reason: string; code: string }>;
    };
    crawlDetails?: {
      skippedCount: number;
      skippedUrls: Array<{ url: string; reason: string }>;
      overflowInternalLinkCount: number;
      overflowInternalLinkSamples: Array<{ url: string; reason: string }>;
    };
  }>;
  pagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

const severityLabels: Record<Severity, string> = {
  critical: 'Критично',
  error: 'Помилка',
  warning: 'Попередження',
  notice: 'Зауваження',
  recommendation: 'Рекомендація',
};

const severityStyles: Record<Severity, string> = {
  critical: 'border-rose-700 bg-rose-950/50 text-rose-200',
  error: 'border-orange-800 bg-orange-950/40 text-orange-200',
  warning: 'border-amber-800 bg-amber-950/40 text-amber-200',
  notice: 'border-sky-800 bg-sky-950/40 text-sky-200',
  recommendation: 'border-slate-700 bg-slate-800/60 text-slate-300',
};

const severityRank: Record<Severity, number> = {
  critical: 0,
  error: 1,
  warning: 2,
  notice: 3,
  recommendation: 4,
};

const severityOutline: Record<Severity, string> = {
  critical: 'border-rose-500/90 shadow-[inset_0_0_0_1px_rgba(244,63,94,0.18)]',
  error: 'border-orange-500/85 shadow-[inset_0_0_0_1px_rgba(249,115,22,0.16)]',
  warning: 'border-amber-400/80 shadow-[inset_0_0_0_1px_rgba(251,191,36,0.14)]',
  notice: 'border-sky-400/70',
  recommendation: 'border-slate-500/70',
};

const scoreModuleLabels: Record<string, string> = {
  crawlability_indexability: 'Обхід та індексація',
  http_status_availability: 'HTTP-статуси й доступність',
  canonical: 'Canonical',
  metadata: 'Метадані',
  internal_links: 'Внутрішні посилання',
  sitemap: 'Sitemap',
  headings: 'Заголовки',
  semantic_structure: 'Семантична структура',
  images: 'Зображення',
  structured_data: 'Структуровані дані',
  international_seo: 'Міжнародне SEO',
};

function ReportMetric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-2 text-xl font-semibold tabular-nums">{value}</p>
    </div>
  );
}

export default function AuditReportPanel({
  auditId,
  siteUrl,
  showSummary = true,
}: {
  auditId: string;
  siteUrl: string;
  showSummary?: boolean;
}) {
  const [severity, setSeverity] = useState<Severity | ''>('');
  const [page, setPage] = useState(1);
  const [linkPages, setLinkPages] = useState<Record<number, number>>({});
  const [affectedPages, setAffectedPages] = useState<Record<number, number>>({});
  const [report, setReport] = useState<AuditReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pendingModuleNavigation = useRef<string | null>(null);
  const templateTableRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const scheduleRefresh = () => {
      if (!stopped && !controller.signal.aborted) {
        timer = setTimeout(() => void load(), 10_000);
      }
    };

    async function load() {
      try {
        const query = new URLSearchParams({ page: String(page), pageSize: '100' });
        for (const [key, value] of Object.entries(linkPages))
          query.set('linkPage:' + key, String(value));
        for (const [key, value] of Object.entries(affectedPages))
          query.set('affectedPage:' + key, String(value));
        if (severity) query.set('severity', severity);
        const response = await fetch(
          '/api/audits/' + encodeURIComponent(auditId) + '/report?' + query.toString(),
          { cache: 'no-store', signal: controller.signal },
        );
        const payload = (await response.json()) as AuditReportResponse | { error?: string };
        if (!response.ok) {
          throw new Error(
            'error' in payload && payload.error ? payload.error : 'Не вдалося завантажити звіт',
          );
        }
        if (controller.signal.aborted) return;
        const nextReport = payload as AuditReportResponse;
        setReport(nextReport);
        setError(null);
        if (nextReport.reportKind === 'provisional_express') {
          scheduleRefresh();
        } else {
          stopped = true;
          if (timer) clearTimeout(timer);
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : 'Не вдалося завантажити звіт');
        // Retry transient failures so the final report can appear without a reload.
        scheduleRefresh();
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    // Keep the current report visible while pagination/filters refresh; the
    // initial loading state is already true and is cleared by load() finally.
    void load();
    return () => {
      stopped = true;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [auditId, page, severity, linkPages, affectedPages]);

  useEffect(() => {
    const moduleId = pendingModuleNavigation.current;
    if (!moduleId || !report || report.pagination.page !== page) return;
    const target = document.getElementById('finding-module-' + moduleId);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    pendingModuleNavigation.current = null;
  }, [page, report]);

  function changeSeverity(value: string) {
    setSeverity(value as Severity | '');
    setPage(1);
    setLinkPages({});
    setAffectedPages({});
  }

  return (
    <section className="mt-5 w-full min-w-0 max-w-full scroll-mt-24 rounded-xl border border-border bg-surface-1 p-3 sm:p-5 lg:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold tracking-[0.16em] text-accent uppercase">
            Результати
          </p>
          <h3 className="mt-2 text-xl font-semibold tracking-tight text-text-primary sm:text-2xl">
            SEO-звіт
          </h3>
          <p className="mt-3 max-w-full break-all rounded-lg border border-accent/25 bg-surface-2 px-3 py-2 text-sm font-semibold text-text-primary">
            Сайт: {siteUrl}
          </p>
        </div>
        {report ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-xs text-slate-500">
              Сформовано:{' '}
              {new Intl.DateTimeFormat('uk-UA', { dateStyle: 'medium', timeStyle: 'short' }).format(
                new Date(report.generatedAt),
              )}
            </p>
            <a
              href={'/api/audits/' + encodeURIComponent(auditId) + '/export'}
              className="inline-flex items-center justify-center rounded-lg border border-slate-700 px-3 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-800"
              download
            >
              Експортувати CSV
            </a>
          </div>
        ) : null}
      </div>

      {loading && !report ? (
        <p className="mt-6 text-sm text-slate-400">Завантажуємо результати…</p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="mt-5 rounded-xl border border-rose-900 bg-rose-950/40 p-3 text-sm text-rose-200"
        >
          {error}
        </p>
      ) : null}

      {report ? (
        <>
          {report.reportKind === 'provisional_express' ? (
            <div
              role="status"
              className="mt-5 rounded-xl border border-amber-800 bg-amber-950/30 p-4"
            >
              <p className="font-semibold text-amber-200">Попередній результат Express Audit</p>
              <p className="mt-2 text-sm leading-6 text-slate-300">
                Цей звіт охоплює лише обмежену Express-перевірку. Він не є фінальним Full Audit і не
                повинен трактуватися як остаточна оцінка сайту. Full Audit може ще виконуватися або
                завершитися помилкою.
              </p>
            </div>
          ) : null}
          {report.audit.auditScope?.kind === 'express' ? (
            <div
              role="status"
              className="mt-5 rounded-xl border border-amber-800 bg-amber-950/30 p-4"
            >
              <p className="font-semibold text-amber-200">Express Audit · обмежена перевірка</p>
              <p className="mt-2 text-sm leading-6 text-slate-300">
                {report.audit.auditScope.message}
              </p>
              {report.audit.auditScope.reason === 'sitemap_inventory_incomplete' ? (
                <p className="mt-2 text-xs text-amber-200/90">
                  Причина: повноту sitemap не підтверджено; кількість сторінок понад ліміт не
                  встановлена.
                </p>
              ) : null}
              <p className="mt-2 text-xs text-slate-400">
                Межі: до {report.audit.auditScope.maxPages} URL, глибина{' '}
                {report.audit.auditScope.maxDepth}; головна сторінка та перші унікальні внутрішні
                посилання в порядку документа.
              </p>
            </div>
          ) : null}
          {report.actionableIssues && report.actionableIssues.length > 0 ? (
            <section aria-labelledby="actionable-overview-title" className="mt-8 scroll-mt-24">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.16em] text-sky-300">
                    Короткий підсумок
                  </p>
                  <h4
                    id="actionable-overview-title"
                    className="mt-1 text-xl font-semibold text-slate-100"
                  >
                    З чого почати
                  </h4>
                  <p className="mt-1 text-sm text-slate-400">
                    Рекомендації згруповані за однаковими результатами перевірок. Вони не змінюють
                    технічну оцінку.
                  </p>
                </div>
                <div className="flex gap-4 text-sm">
                  <span className="text-slate-300">
                    <strong className="text-slate-100">
                      {
                        report.actionableIssues.filter((issue) => issue.disposition === 'problem')
                          .length
                      }
                    </strong>{' '}
                    проблем
                  </span>
                  <span className="text-slate-400">
                    <strong className="text-slate-200">
                      {
                        report.actionableIssues.filter(
                          (issue) => issue.disposition === 'coverage_note',
                        ).length
                      }
                    </strong>{' '}
                    приміток про покриття
                  </span>
                </div>
              </div>
              {report.actionableIssues.some((issue) => issue.disposition === 'problem') ? (
                <div className="mt-5 space-y-5">
                  {report.actionableIssues
                    .filter((issue) => issue.disposition === 'problem')
                    .sort(
                      (left, right) => severityRank[left.severity] - severityRank[right.severity],
                    )
                    .slice(0, 8)
                    .map((issue) => (
                      <article key={issue.id} className="border-l-2 border-accent/40 py-1 pl-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={
                              'rounded-full border px-2.5 py-1 text-xs ' +
                              severityStyles[issue.severity]
                            }
                          >
                            {severityLabels[issue.severity]}
                          </span>
                          <span className="text-xs text-slate-500">
                            {issue.affectedUrlCount} сторінок
                          </span>
                          <span className="text-xs text-slate-500">
                            {issue.observationConfidence === 'confirmed'
                              ? 'Проблему підтверджено'
                              : 'Потребує перевірки'}
                          </span>
                        </div>
                        <h5 className="mt-2 font-semibold text-slate-100">{issue.title}</h5>
                        <p className="mt-1 text-sm leading-6 text-slate-300">{issue.explanation}</p>
                        {issue.recommendedAction ? (
                          <p className="mt-2 text-sm text-sky-200">
                            <strong>Що зробити:</strong> {issue.recommendedAction}
                          </p>
                        ) : null}
                        <details
                          className="mt-3 border-t border-border pt-3"
                          open={
                            issue.title.toLowerCase().includes('canonical') &&
                            issue.title.toLowerCase().includes('sitemap')
                          }
                        >
                          <summary className="cursor-pointer text-sm font-medium text-slate-300">
                            {issue.title.toLowerCase().includes('canonical') &&
                            issue.title.toLowerCase().includes('sitemap')
                              ? `URL, яких немає в sitemap (${issue.affectedUrlCount})`
                              : `Сторінки проблеми (${issue.affectedUrlCount})`}
                          </summary>
                          <ul className="mt-2 max-h-64 space-y-2 overflow-y-auto">
                            {Array.from(
                              new Set(
                                [issue.representativeUrl, ...issue.similarUrls].filter(Boolean),
                              ),
                            ).map((url) => (
                              <li key={url} className="break-all text-xs text-sky-300">
                                <a
                                  href={url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="underline underline-offset-2 hover:text-sky-200"
                                >
                                  {url}
                                </a>
                              </li>
                            ))}
                          </ul>
                          {issue.evidence.length > 0 ? (
                            <p className="mt-2 text-xs text-slate-500">
                              Деталі перевірки доступні у відповідному пункті технічного звіту.
                            </p>
                          ) : null}
                        </details>
                      </article>
                    ))}
                  {report.actionableIssues.filter((issue) => issue.disposition === 'problem')
                    .length > 8 ? (
                    <p className="text-xs text-slate-500">
                      Показано 8 найпріоритетніших груп. Повний перелік залишається нижче в
                      технічному звіті.
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="mt-4 text-sm text-slate-400">
                  Підтверджених проблем у сформованих групах немає.
                </p>
              )}
              {report.actionableIssues.some((issue) => issue.disposition === 'coverage_note') ? (
                <div className="mt-4 border-t border-slate-800 pt-3">
                  <h5 className="font-semibold text-slate-200">
                    Що не вдалося повністю перевірити
                  </h5>
                  <div className="mt-2 space-y-2">
                    {report.actionableIssues
                      .filter((issue) => issue.disposition === 'coverage_note')
                      .map((issue) => (
                        <details
                          key={issue.id}
                          className="border-b border-border/70 py-3 last:border-0"
                        >
                          <summary className="cursor-pointer text-sm text-slate-300">
                            {issue.title}{' '}
                            <span className="text-xs text-slate-500">
                              · {issue.affectedUrlCount} URL
                            </span>
                          </summary>
                          <p className="mt-2 text-sm text-slate-400">{issue.explanation}</p>
                          {issue.recommendedAction ? (
                            <p className="mt-1 text-sm text-slate-300">{issue.recommendedAction}</p>
                          ) : null}
                          {issue.representativeUrl ? (
                            <a
                              href={issue.representativeUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="mt-2 block break-all text-xs text-sky-300 underline"
                            >
                              {issue.representativeUrl}
                            </a>
                          ) : null}
                        </details>
                      ))}
                  </div>
                </div>
              ) : null}
            </section>
          ) : null}

          {report.audit.auditType === 'template_deep' && report.audit.templateAudit ? (
            <section
              aria-label="Покриття шаблонів"
              className="mt-6 w-full min-w-0 max-w-full rounded-xl border border-accent/25 bg-surface-2 p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.16em] text-sky-300">
                    Глибокий аудит шаблонів
                  </p>
                  <h4 className="mt-2 text-lg font-semibold text-slate-100">
                    Покриття типів сторінок
                  </h4>
                  <p className="mt-1 text-sm text-slate-400">
                    В інвентарі sitemap і стартової сторінки —{' '}
                    {report.audit.templateAudit.inventoryUrlCount} URL. Попередньо згруповано в{' '}
                    {report.audit.templateAudit.templates.length} URL-груп; відібрано{' '}
                    {report.audit.templateAudit.selectedUrlCount} представників. HTML успішно
                    отримано й перевірено для {report.audit.templateAudit.checkedUrlCount} сторінок.
                  </p>
                </div>
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-400">
                  Таблиця ширша за блок — гортайте горизонтально
                </p>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label="Прокрутити таблицю вліво"
                    onClick={() =>
                      templateTableRef.current?.scrollBy({ left: -320, behavior: 'smooth' })
                    }
                    className="rounded-md border border-slate-700 px-2 py-1 text-sm text-slate-300 transition hover:bg-slate-800 focus-visible:outline focus-visible:outline-1 focus-visible:outline-sky-500"
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    aria-label="Прокрутити таблицю вправо"
                    onClick={() =>
                      templateTableRef.current?.scrollBy({ left: 320, behavior: 'smooth' })
                    }
                    className="rounded-md border border-slate-700 px-2 py-1 text-sm text-slate-300 transition hover:bg-slate-800 focus-visible:outline focus-visible:outline-1 focus-visible:outline-sky-500"
                  >
                    →
                  </button>
                </div>
              </div>
              <div
                ref={templateTableRef}
                role="region"
                aria-label="Таблиця покриття шаблонів"
                tabIndex={0}
                className="mt-4 max-h-[32rem] w-full min-w-0 max-w-full overflow-auto overscroll-contain rounded-lg focus-visible:outline focus-visible:outline-1 focus-visible:outline-sky-500"
              >
                <table className="w-full min-w-[48rem] text-left text-sm">
                  <thead className="sticky top-0 z-10 bg-slate-950 text-xs text-slate-500">
                    <tr>
                      <th className="pb-2 pr-4 font-medium">URL-група</th>
                      <th className="pb-2 pr-4 font-medium">URL у групі</th>
                      <th className="pb-2 pr-4 font-medium">HTML перевірено</th>
                      <th className="pb-2 pr-4 font-medium">Виявлені типи</th>
                      <th className="pb-2 font-medium">Вибірка</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.audit.templateAudit.templates.map((template) => (
                      <tr key={template.key} className="border-t border-slate-800">
                        <td className="py-3 pr-4">
                          <span className="font-medium text-slate-200">{template.label}</span>
                          <p className="mt-1 text-xs text-slate-500">{template.key}</p>
                        </td>
                        <td className="py-3 pr-4 tabular-nums text-slate-300">
                          {template.urlCount}
                        </td>
                        <td className="py-3 pr-4 tabular-nums text-slate-300">
                          {template.checkedUrlCount} / {template.selectedUrls.length}
                        </td>
                        <td className="py-3 pr-4 text-xs text-slate-300">
                          {(template.detectedSignals?.length ?? 0) > 0 ? (
                            <div className="space-y-3">
                              {(template.detectedSignals ?? []).map((signal) => (
                                <div key={signal.type + signal.representativeUrls.join('|')}>
                                  <p className="font-medium text-sky-200">
                                    {signal.type === 'unknown' ? 'Тип не визначено' : signal.type} ·{' '}
                                    {Math.round(signal.confidence * 100)}%
                                  </p>
                                  {signal.evidence.length > 0 ? (
                                    <p className="mt-1 text-slate-400">
                                      {signal.evidence.join(' · ')}
                                    </p>
                                  ) : (
                                    <p className="mt-1 text-slate-500">
                                      Недостатньо структурних або семантичних ознак для
                                      класифікації.
                                    </p>
                                  )}
                                  <ul className="mt-1 space-y-1">
                                    {signal.representativeUrls.map((url) => (
                                      <li key={url}>
                                        <a
                                          href={url}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="break-all text-sky-300 underline decoration-sky-800 underline-offset-2 hover:text-sky-200"
                                        >
                                          {url}
                                        </a>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <span className="text-slate-500">Недостатньо сигналів</span>
                          )}
                          {(template.hreflangGroups?.length ?? 0) > 0 && (
                            <div className="mt-3 border-t border-slate-800 pt-2">
                              <p className="font-medium text-slate-200">Мовні версії</p>
                              {(template.hreflangGroups ?? []).map((group, index) => (
                                <ul key={index} className="mt-1 space-y-1">
                                  {group.map((url) => (
                                    <li key={url} className="break-all">
                                      <a
                                        href={url}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="text-sky-300 underline decoration-sky-800 underline-offset-2 hover:text-sky-200"
                                      >
                                        {url}
                                      </a>
                                      {template.hreflangOnlyUrls?.includes(url) && (
                                        <span className="ml-1 text-amber-300">поза sitemap</span>
                                      )}
                                    </li>
                                  ))}
                                </ul>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="py-3 text-xs text-slate-400">
                          <p>{template.selectionReason}</p>
                          <ul className="mt-2 space-y-2">
                            {(
                              template.representativeResults ??
                              template.selectedUrls.map((url) => ({
                                url,
                                outcome: template.checkedUrls.includes(url)
                                  ? ('checked' as const)
                                  : ('not_attempted' as const),
                                httpStatus: null,
                                contentType: null,
                                reason: null,
                              }))
                            ).map((item) => {
                              const status = {
                                checked: {
                                  label: 'HTML перевірено',
                                  className: 'text-emerald-300',
                                },
                                http_error: { label: 'HTTP-помилка', className: 'text-rose-300' },
                                redirect: {
                                  label: 'Редирект не завершено',
                                  className: 'text-amber-300',
                                },
                                non_html: {
                                  label: 'Не-HTML відповідь',
                                  className: 'text-amber-300',
                                },
                                no_content: {
                                  label: 'Відповідь без документа',
                                  className: 'text-amber-300',
                                },
                                partial_content: {
                                  label: 'Неповна відповідь',
                                  className: 'text-amber-300',
                                },
                                fetch_failed: {
                                  label: 'Помилка завантаження',
                                  className: 'text-rose-300',
                                },
                                skipped: {
                                  label: 'Не завантажувався',
                                  className: 'text-amber-300',
                                },
                                not_parsed: {
                                  label: 'HTML не розібрано',
                                  className: 'text-amber-300',
                                },
                                not_attempted: {
                                  label: 'Не було спроби завантаження',
                                  className: 'text-amber-300',
                                },
                              }[item.outcome];
                              return (
                                <li key={item.url} className="min-w-0">
                                  <a
                                    href={item.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="break-all text-sky-300 underline decoration-sky-800 underline-offset-2 hover:text-sky-200"
                                  >
                                    {item.url}
                                  </a>
                                  <p className={`mt-0.5 ${status.className}`}>
                                    {status.label}
                                    {item.httpStatus !== null ? ` · HTTP ${item.httpStatus}` : ''}
                                  </p>
                                  {item.reason ? (
                                    <p className="mt-0.5 break-words text-xs text-slate-500">
                                      {item.reason}
                                    </p>
                                  ) : null}
                                  {item.contentType ? (
                                    <p className="mt-0.5 text-xs text-slate-500">
                                      {item.contentType}
                                    </p>
                                  ) : null}
                                </li>
                              );
                            })}
                          </ul>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-xs leading-5 text-slate-500">
                Відсоток біля типу сторінки — евристична впевненість класифікатора за знайденими
                сигналами, а не статистична ймовірність і не частка всіх сторінок сайту.
              </p>
              <p className="mt-3 text-xs leading-5 text-amber-200/90">
                Висновки стосуються поглиблено перевірених URL. Кількість URL у шаблоні показує
                потенційне охоплення, але не означає, що кожна сторінка групи була завантажена й
                перевірена. У цьому режимі внутрішні посилання не обходяться, тому повнота sitemap
                відносно всіх внутрішніх URL не оцінюється.
              </p>
            </section>
          ) : null}
          {showSummary ? (
            <section
              aria-label="Підсумок SEO-аудиту"
              className="mt-6 rounded-2xl border border-slate-700 bg-slate-950/70 p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.16em] text-sky-300">
                    {report.reportKind === 'provisional_express'
                      ? 'Попередній результат'
                      : 'Головний результат'}
                  </p>
                  <h4 className="mt-2 text-xl font-semibold text-slate-100">
                    {report.audit.auditType === 'template_deep'
                      ? 'Наскільки добре підготовлені перевірені шаблони?'
                      : 'Наскільки добре підготовлений ваш сайт?'}
                  </h4>
                  <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">
                    {report.audit.auditType === 'template_deep'
                      ? 'Health Score відображає результати перевірок відібраних представників шаблонів. Це оцінка перевіреної вибірки, а не всіх сторінок сайту; вона не прогнозує позиції у Google.'
                      : 'Health Score показує, як сайт пройшов технічні SEO-перевірки. Це не прогноз позицій у Google і не гарантія потрапляння до пошуку.'}
                  </p>
                </div>
                <div className="min-w-36 rounded-xl border border-slate-700 bg-slate-900 px-5 py-4 text-center">
                  <p className="text-xs text-slate-400">
                    {report.audit.auditType === 'template_deep'
                      ? 'Health Score вибірки'
                      : 'Health Score'}
                  </p>
                  <p className="mt-1 text-4xl font-bold tabular-nums text-emerald-300">
                    {report.healthScore.overallScore === null
                      ? '—'
                      : Math.round(report.healthScore.overallScore)}
                    <span className="text-lg text-slate-500">/100</span>
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    {report.healthScore.overallScore === null
                      ? 'Недостатньо даних'
                      : report.healthScore.overallScore >= 90
                        ? 'Дуже добре'
                        : report.healthScore.overallScore >= 70
                          ? 'Є що покращити'
                          : 'Потрібні виправлення'}
                  </p>
                </div>
              </div>
              <div className="mt-5 grid gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-rose-900/60 bg-rose-950/20 p-4">
                  <p className="text-xs text-rose-200/80">Критичні проблеми</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums text-rose-200">
                    {report.severityCounts.critical}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">Виправити насамперед</p>
                </div>
                <div className="rounded-xl border border-orange-900/60 bg-orange-950/20 p-4">
                  <p className="text-xs text-orange-200/80">Помилки</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums text-orange-200">
                    {report.severityCounts.error}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">Можуть заважати SEO</p>
                </div>
                <div className="rounded-xl border border-amber-900/60 bg-amber-950/20 p-4">
                  <p className="text-xs text-amber-200/80">Попередження</p>
                  <p className="mt-1 text-2xl font-semibold tabular-nums text-amber-200">
                    {report.severityCounts.warning}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">Рекомендовано перевірити</p>
                </div>
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-4 text-sm">
                <p className="text-slate-300">
                  {report.healthScore.overallScore === 100 &&
                  report.severityCounts.critical +
                    report.severityCounts.error +
                    report.severityCounts.warning +
                    report.severityCounts.notice +
                    report.severityCounts.recommendation ===
                    0
                    ? 'За перевіреними правилами проблем не виявлено.'
                    : report.summary.findingGroups === 0
                      ? 'Проблемних результатів не знайдено серед виконаних перевірок.'
                      : 'Знайдено ' +
                        report.summary.findingGroups +
                        ' груп результатів, що потребують уваги.'}
                </p>
                <p className="text-xs text-slate-500">
                  {report.audit.auditType === 'template_deep'
                    ? `Перевірено ${report.audit.templateAudit?.checkedUrlCount ?? report.audit.crawledPages} HTML-сторінок із ${report.audit.templateAudit?.selectedUrlCount ?? 0} відібраних · покриття правил ${Math.round(report.healthScore.coverage)}%`
                    : `Перевірено ${report.audit.crawledPages} HTML-сторінок · покриття правил ${Math.round(report.healthScore.coverage)}%`}
                </p>
              </div>
              {report.healthScore.coverage < 100 || report.healthScore.overallScore === null ? (
                <p className="mt-3 rounded-lg border border-amber-800/70 bg-amber-950/20 p-3 text-xs leading-5 text-amber-200">
                  Частину перевірок не вдалося виконати або для них недостатньо даних. Оцінку слід
                  розглядати разом із показником покриття.
                </p>
              ) : null}
            </section>
          ) : null}

          <details className="mt-4 rounded-xl border border-slate-800 bg-slate-950/40 p-4">
            <summary className="cursor-pointer font-semibold text-slate-200">
              Як сформовано оцінку
            </summary>
            <p className="mt-2 text-sm leading-6 text-slate-400">
              {report.healthScore.explanation}
            </p>
            <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {report.healthScore.modules.map((module) => {
                const moduleFindings = report.findings.filter(
                  (finding) => findingModuleId(finding.category) === module.module,
                );
                const highestSeverity =
                  report.moduleSeverities?.[module.module] ??
                  moduleFindings.reduce<Severity | null>(
                    (highest, finding) =>
                      highest === null || severityRank[finding.severity] < severityRank[highest]
                        ? finding.severity
                        : highest,
                    null,
                  );
                const targetPage = report.modulePages?.[module.module] ?? 1;
                const canNavigate = report.modulePages?.[module.module] !== undefined;
                const className = [
                  'relative block rounded-lg border bg-slate-900/70 p-3 text-left transition-colors',
                  canNavigate
                    ? severityOutline[highestSeverity ?? 'warning'] +
                      ' cursor-pointer hover:bg-slate-800/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400'
                    : 'border-slate-800',
                ].join(' ');
                const content = (
                  <>
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h5 className="text-sm font-medium">
                          {scoreModuleLabels[module.module] ?? module.module}
                        </h5>
                        <p className="mt-1 text-xs text-slate-500">
                          Вага {module.weight}% · перевірено {module.testedChecks}/
                          {module.totalChecks}
                        </p>
                      </div>
                      <div className="flex items-start gap-2 text-right">
                        <span className="text-lg font-semibold tabular-nums">
                          {module.score === null
                            ? 'Н/Д'
                            : Math.round(module.score) + '/' + module.weight}
                        </span>
                        {canNavigate ? (
                          <span aria-hidden="true" className="mt-1 text-sm text-slate-300">
                            ↗
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-slate-400">
                      {module.explanation}
                    </p>
                    <p className="mt-2 text-xs text-slate-500">
                      Проблемних правил: {module.failedChecks} · Сторінок із проблемами:{' '}
                      {module.affectedPages}
                    </p>
                  </>
                );
                return canNavigate ? (
                  <a
                    key={module.module}
                    href={'#finding-module-' + module.module}
                    aria-label={
                      'Перейти до детального результату: ' +
                      (scoreModuleLabels[module.module] ?? module.module)
                    }
                    className={className}
                    onClick={(event) => {
                      if (targetPage !== page) {
                        event.preventDefault();
                        pendingModuleNavigation.current = module.module;
                        setPage(targetPage);
                        setLinkPages({});
                      }
                    }}
                  >
                    {content}
                  </a>
                ) : (
                  <article key={module.module} className={className}>
                    {content}
                  </article>
                );
              })}
            </div>
          </details>

          <details className="mt-3 rounded-xl border border-slate-800 bg-slate-950/40 p-4">
            <summary className="cursor-pointer font-semibold text-slate-200">
              Технічні показники обходу
            </summary>
            <p className="mt-2 text-sm text-slate-400">
              Ці числа описують роботу перевірки, а не якість сайту самі по собі.
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <ReportMetric label="Знайдено URL" value={report.audit.discoveredUrls} />
              <ReportMetric
                label="Отримано відповідь"
                value={report.audit.completedUrls ?? report.audit.attemptedUrls ?? 0}
              />
              <ReportMetric label="HTML-сторінок" value={report.audit.crawledPages} />
              <ReportMetric label="Помилки обробки" value={report.audit.failedUrls ?? 0} />
              <ReportMetric label="HTTP 4xx/5xx" value={report.audit.httpErrorUrls ?? 0} />
              <ReportMetric label="Пропущено URL" value={report.audit.skippedUrls ?? 0} />
            </div>
          </details>

          {report.sitemapProfile ? (
            <details className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
              <summary className="cursor-pointer font-semibold text-slate-200">
                Профіль sitemap · додаткова інформація
              </summary>
              <div className="mt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-semibold">Профіль sitemap</h4>
                  <span className="text-xs text-slate-500">
                    {report.sitemapProfile.inventory === 'complete'
                      ? 'Інвентаризація повна'
                      : 'Інвентаризація часткова'}
                  </span>
                </div>
                <p className="mt-2 text-xs leading-5 text-slate-400">
                  Описові характеристики отриманого sitemap. Цей профіль не входить до Health Score
                  і сам по собі не є оцінкою якості сайту.
                </p>
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div>
                    <p className="text-xs text-slate-500">URL у вибірці</p>
                    <p className="mt-1 text-lg font-semibold tabular-nums">
                      {report.sitemapProfile.sampledUrlCount}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Документів sitemap</p>
                    <p className="mt-1 text-lg font-semibold tabular-nums">
                      {report.sitemapProfile.documentCount}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Помилки отримання</p>
                    <p className="mt-1 text-lg font-semibold tabular-nums">
                      {report.sitemapProfile.fetchFailureCount}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Валідний lastmod</p>
                    <p className="mt-1 text-lg font-semibold tabular-nums">
                      {report.sitemapProfile.lastmod.validCoveragePercent.toFixed(1)}%
                    </p>
                  </div>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border border-slate-800 p-3">
                    <p className="text-xs font-medium text-slate-300">Розподіл lastmod</p>
                    <p className="mt-2 text-xs text-slate-400">
                      Коректні: {report.sitemapProfile.lastmod.validCount}
                    </p>
                    <p className="text-xs text-slate-400">
                      Некоректні: {report.sitemapProfile.lastmod.invalidCount}
                    </p>
                    <p className="text-xs text-slate-400">
                      Відсутні: {report.sitemapProfile.lastmod.missingCount}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 p-3">
                    <p className="text-xs font-medium text-slate-300">Глибина URL у sitemap</p>
                    {report.sitemapProfile.pathDepthDistribution.length > 0 ? (
                      <ul className="mt-2 space-y-1">
                        {report.sitemapProfile.pathDepthDistribution.map((item) => (
                          <li key={item.depth} className="text-xs text-slate-400">
                            Рівень {item.depth}: {item.urlCount} URL
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-2 text-xs text-slate-500">Немає даних</p>
                    )}
                  </div>
                </div>
                {report.sitemapProfile.localePrefixHints.length > 0 ? (
                  <div className="mt-3 rounded-lg border border-slate-800 p-3">
                    <p className="text-xs font-medium text-slate-300">Можливі мовні префікси URL</p>
                    <ul className="mt-2 flex flex-wrap gap-2">
                      {report.sitemapProfile.localePrefixHints.map((item) => (
                        <li
                          key={item.prefix}
                          className="rounded-md bg-slate-800 px-2 py-1 text-xs text-slate-300"
                        >
                          /{item.prefix}/ · {item.urlCount} URL
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-xs text-slate-500">
                      Це лише евристичні підказки за структурою URL, а не визначення мови сторінок.
                    </p>
                  </div>
                ) : null}
                {report.sitemapProfile.truncated ? (
                  <p className="mt-3 text-xs text-amber-300">
                    Вибірку URL обмежено; розподіли та частки описують лише отримані дані.
                  </p>
                ) : null}
              </div>
            </details>
          ) : null}

          {report.siteDiagnostics ? (
            <details className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
              <summary className="cursor-pointer font-semibold text-slate-200">
                Загальний стан сайту · зовнішня діагностика
              </summary>
              <section aria-labelledby="site-diagnostics-heading" className="mt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 id="site-diagnostics-heading" className="font-semibold">
                    Загальний стан сайту
                  </h4>
                  <span className="text-xs text-slate-500">
                    Діагностика ·{' '}
                    {new Intl.DateTimeFormat('uk-UA', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }).format(new Date(report.siteDiagnostics.generatedAt))}
                  </span>
                </div>
                <p className="mt-2 text-xs leading-5 text-slate-400">
                  Додаткові сигнали з зовнішніх джерел. Вони не входять до технічного Health Score і
                  не змінюють результати SEO-перевірок.
                </p>
                <div className="mt-3 grid gap-3 md:grid-cols-3">
                  {report.siteDiagnostics.signals.map((signal) => {
                    const title =
                      signal.kind === 'google_presence'
                        ? 'Присутність у Google'
                        : signal.kind === 'domain_registration'
                          ? 'Реєстрація домену'
                          : 'Свіжість sitemap';
                    const status =
                      signal.status === 'available'
                        ? 'Дані отримано'
                        : signal.status === 'unavailable'
                          ? 'Джерело недоступне'
                          : 'Висновок невизначений';
                    let details = signal.note;
                    if (signal.status === 'available' && signal.kind === 'google_presence') {
                      details = `Перевірено URL: ${signal.checkedUrlCount ?? '—'} · Підтверджено в індексі: ${signal.indexedUrlCount ?? '—'}`;
                    } else if (
                      signal.status === 'available' &&
                      signal.kind === 'domain_registration'
                    ) {
                      details =
                        [
                          signal.registered === true
                            ? 'Домен зареєстрований'
                            : signal.registered === false
                              ? 'Реєстрацію не підтверджено'
                              : null,
                          signal.registrationAt
                            ? `Зареєстрований: ${new Intl.DateTimeFormat('uk-UA', { dateStyle: 'medium' }).format(new Date(signal.registrationAt))}`
                            : null,
                          signal.expirationAt
                            ? `Завершення: ${new Intl.DateTimeFormat('uk-UA', { dateStyle: 'medium' }).format(new Date(signal.expirationAt))}`
                            : null,
                          signal.registrar ? `Реєстратор: ${signal.registrar}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ') || signal.note;
                    } else if (
                      signal.status === 'available' &&
                      signal.kind === 'sitemap_freshness'
                    ) {
                      const dateFormat = new Intl.DateTimeFormat('uk-UA', { dateStyle: 'medium' });
                      details = [
                        `Стан інвентаризації: ${signal.inventoryStatus === 'complete' ? 'повна' : signal.inventoryStatus === 'partial' ? 'часткова' : 'невідомий'}`,
                        `Документів: ${signal.documentCount ?? '—'}`,
                        `URL: ${signal.totalUrlCount ?? '—'}`,
                        `Помилок отримання: ${signal.fetchFailureCount ?? '—'}`,
                        `Обрізано за лімітом: ${signal.truncated === null || signal.truncated === undefined ? 'невідомо' : signal.truncated ? 'так' : 'ні'}`,
                        `Валідний lastmod: ${signal.validLastmodCount ?? '—'}`,
                        `Останній lastmod: ${signal.newestLastmodAt ? dateFormat.format(new Date(signal.newestLastmodAt)) : 'не задано'}`,
                        `Найстаріший lastmod: ${signal.oldestLastmodAt ? dateFormat.format(new Date(signal.oldestLastmodAt)) : 'не задано'}`,
                        `Sitemap отримано: ${signal.fetchedAt ? new Intl.DateTimeFormat('uk-UA', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(signal.fetchedAt)) : 'час не зафіксовано'}`,
                      ].join(' · ');
                    }
                    return (
                      <article
                        key={signal.kind}
                        className="rounded-lg border border-slate-800 bg-slate-900/70 p-3"
                      >
                        <h5 className="text-sm font-medium">{title}</h5>
                        <p className="mt-1 text-xs text-slate-500">{status}</p>
                        {details ? (
                          <p className="mt-2 text-sm leading-5 text-slate-300">{details}</p>
                        ) : null}
                        {signal.status === 'available' && signal.note ? (
                          <p className="mt-2 text-xs leading-5 text-slate-400">{signal.note}</p>
                        ) : null}
                        <p className="mt-2 break-all text-xs text-slate-500">
                          Джерело: {signal.source}
                        </p>
                        <p className="mt-1 text-xs text-slate-600">
                          Перевірено:{' '}
                          {new Intl.DateTimeFormat('uk-UA', {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          }).format(new Date(signal.checkedAt))}
                        </p>
                        {signal.kind === 'google_presence' &&
                        signal.evidenceUrls &&
                        signal.evidenceUrls.length > 0 ? (
                          <ul className="mt-2 space-y-1">
                            {signal.evidenceUrls.slice(0, 3).map((url) => (
                              <li key={url} className="break-all text-xs text-sky-300">
                                {url}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {signal.kind === 'google_presence' &&
                        signal.inspections &&
                        signal.inspections.length > 0 ? (
                          <div className="mt-3 space-y-2 border-t border-slate-800 pt-3">
                            <p className="text-xs font-semibold text-slate-300">
                              Результати перевірки URL у Google
                            </p>
                            {signal.inspections.map((inspection) => (
                              <div
                                key={inspection.url}
                                className="rounded-md border border-slate-800 p-2"
                              >
                                <p className="break-all text-xs text-sky-300">{inspection.url}</p>
                                <p className="mt-1 text-xs text-slate-300">
                                  Вердикт: {inspection.verdict ?? 'Немає даних'}
                                  {inspection.coverageState
                                    ? ' · Стан: ' + inspection.coverageState
                                    : ''}
                                </p>
                                {inspection.lastCrawlTime ? (
                                  <p className="mt-1 text-xs text-slate-500">
                                    Останнє сканування:{' '}
                                    {new Intl.DateTimeFormat('uk-UA', {
                                      dateStyle: 'medium',
                                      timeStyle: 'short',
                                    }).format(new Date(inspection.lastCrawlTime))}
                                  </p>
                                ) : null}
                                {inspection.googleCanonical ? (
                                  <p className="mt-1 break-all text-xs text-slate-400">
                                    Canonical Google: {inspection.googleCanonical}
                                  </p>
                                ) : null}
                                {inspection.userCanonical ? (
                                  <p className="mt-1 break-all text-xs text-slate-400">
                                    Canonical сторінки: {inspection.userCanonical}
                                  </p>
                                ) : null}
                                {inspection.referringSitemaps.length > 0 ? (
                                  <ul className="mt-1 space-y-1">
                                    {inspection.referringSitemaps.map((url) => (
                                      <li key={url} className="break-all text-xs text-slate-500">
                                        Sitemap: {url}
                                      </li>
                                    ))}
                                  </ul>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
                {report.siteDiagnostics.insights.length > 0 ? (
                  <div className="mt-3 space-y-2">
                    <h5 className="text-sm font-medium">Діагностичні висновки</h5>
                    {report.siteDiagnostics.insights.map((insight) => (
                      <article
                        key={insight.code}
                        className="rounded-lg border border-slate-800 p-3"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={
                              'rounded-full border px-2 py-0.5 text-xs ' +
                              (insight.severity === 'warning'
                                ? 'border-amber-800 bg-amber-950/40 text-amber-200'
                                : 'border-sky-800 bg-sky-950/40 text-sky-200')
                            }
                          >
                            {insight.severity === 'warning' ? 'Увага' : 'Інформація'}
                          </span>
                          <span className="text-xs text-slate-500">
                            Впевненість:{' '}
                            {insight.confidence === 'high'
                              ? 'висока'
                              : insight.confidence === 'medium'
                                ? 'середня'
                                : 'низька'}
                          </span>
                        </div>
                        <p className="mt-2 text-sm leading-6 text-slate-200">{insight.message}</p>
                        {insight.evidence.length > 0 ? (
                          <ul className="mt-2 list-inside list-disc space-y-1 text-xs text-slate-400">
                            {insight.evidence.map((item, index) => (
                              <li key={index}>{item}</li>
                            ))}
                          </ul>
                        ) : null}
                      </article>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-xs text-slate-500">
                    Поки немає достатніх підтверджених комбінацій сигналів для додаткових висновків.
                  </p>
                )}
              </section>
            </details>
          ) : null}

          {report.sitemapCoverage ? (
            <details className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
              <summary className="cursor-pointer font-semibold text-slate-200">
                Покриття sitemap · деталі URL
              </summary>
              <div className="mt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-semibold">Покриття sitemap</h4>
                  <span className="text-xs text-slate-500">
                    {report.sitemapCoverage.coverageComplete ? 'Повний обхід' : 'Неповні дані'}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div>
                    <p className="text-xs text-slate-500">Виявлено URL</p>
                    <p className="mt-1 text-lg font-semibold tabular-nums">
                      {report.sitemapCoverage.discoveredUrlCount}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Є в sitemap</p>
                    <p className="mt-1 text-lg font-semibold tabular-nums">
                      {report.sitemapCoverage.inSitemapCount}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Відсутні</p>
                    <p className="mt-1 text-lg font-semibold tabular-nums">
                      {report.sitemapCoverage.missingFromSitemapCount}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-slate-500">Частка відсутніх</p>
                    <p className="mt-1 text-lg font-semibold tabular-nums">
                      {report.sitemapCoverage.missingFromSitemapPercent.toFixed(1)}%
                    </p>
                  </div>
                </div>
                {report.sitemapCoverage.missingUrls.length > 0 ? (
                  <div className="mt-3 border-t border-slate-800 pt-3">
                    <p className="mb-2 text-xs font-medium text-slate-400">
                      URL, яких немає в sitemap
                    </p>
                    <ul className="space-y-1">
                      {report.sitemapCoverage.missingUrls.slice(0, 10).map((url) => (
                        <li key={url} className="break-all text-xs text-sky-300">
                          {url}
                        </li>
                      ))}
                    </ul>
                    {report.sitemapCoverage.missingFromSitemapCount > 10 ||
                    report.sitemapCoverage.missingUrlsTruncated ? (
                      <p className="mt-2 text-xs text-slate-500">
                        Показано перші {Math.min(10, report.sitemapCoverage.missingUrls.length)} із{' '}
                        {report.sitemapCoverage.missingFromSitemapCount} URL.
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </details>
          ) : null}

          <div className="mt-7 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h4 className="text-xl font-semibold">Що потрібно виправити</h4>
              <p className="mt-1 text-sm text-slate-400">
                Почніть із критичних проблем, потім переходьте до помилок і попереджень. Відкрийте
                пункт, щоб побачити сторінки та спосіб виправлення.
              </p>
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-400">
              Критичність
              <select
                value={severity}
                onChange={(event) => changeSeverity(event.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-200"
              >
                <option value="">Усі рівні</option>
                {(Object.keys(severityLabels) as Severity[]).map((item) => (
                  <option key={item} value={item}>
                    {severityLabels[item]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="mt-4 space-y-3">
            {report.findings.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-700 p-5 text-sm text-slate-400">
                За вибраним рівнем критичності результатів немає.
              </p>
            ) : (
              report.findings.map((finding, index) => {
                const moduleId = findingModuleId(finding.category);
                const isFirstInModule =
                  moduleId !== null &&
                  report.findings.findIndex(
                    (item) => findingModuleId(item.category) === moduleId,
                  ) === index;
                return (
                  <div key={finding.check + ':' + index} className="contents">
                    {isFirstInModule ? (
                      <h5
                        id={'finding-module-' + moduleId}
                        className="scroll-mt-24 rounded-lg border-b border-slate-800 pb-2 pt-3 text-base font-semibold text-slate-100"
                      >
                        {scoreModuleLabels[moduleId] ?? moduleId}
                      </h5>
                    ) : null}
                    <article
                      id={'finding-' + encodeURIComponent(finding.check + ':' + finding.message)}
                      key={finding.check + ':' + index}
                      className="scroll-mt-24 border-b border-slate-800 pb-4 last:border-0 sm:rounded-xl sm:border sm:bg-slate-950/50 sm:p-4"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={
                            'rounded-full border px-2.5 py-1 text-xs ' +
                            severityStyles[finding.severity]
                          }
                        >
                          {severityLabels[finding.severity]}
                        </span>
                        <span className="text-xs text-slate-500">
                          Знайдено на {finding.affectedUrlCount} сторінках
                        </span>
                        {finding.templateAssessment ? (
                          <>
                            <span className="rounded-full border border-sky-800 bg-sky-950/30 px-2.5 py-1 text-xs text-sky-200">
                              {finding.templateAssessment.classification ===
                              'confirmed_template_problem'
                                ? 'Підтверджена проблема шаблону'
                                : finding.templateAssessment.classification ===
                                    'likely_systemic_problem'
                                  ? 'Ймовірно системна проблема'
                                  : 'Проблема окремої сторінки'}
                            </span>
                            <span className="text-xs text-slate-400">
                              Проблема зафіксована на{' '}
                              {finding.templateAssessment.matchedRepresentativeCount} із{' '}
                              {finding.templateAssessment.checkedRepresentativeCount} логічних
                              представників (мовні версії однієї сторінки рахуються разом) ·
                              URL-груп: {finding.templateAssessment.templateKeys.length}
                            </span>
                          </>
                        ) : null}
                      </div>
                      <h5 className="mt-3 font-medium text-slate-100">{finding.message}</h5>
                      {finding.recommendation ? (
                        <div className="mt-3 border-l-2 border-sky-800 pl-3">
                          <p className="text-xs font-semibold text-sky-300">Як виправити</p>
                          <p className="mt-1 text-sm leading-6 text-slate-300">
                            {finding.recommendation}
                          </p>
                        </div>
                      ) : null}
                      <p className="mt-3 text-xs text-slate-500">
                        {finding.occurrences} випадків · {finding.affectedUrlCount} сторінок
                      </p>
                      {finding.hreflangDetails && finding.hreflangDetails.length > 0 ? (
                        <div className="mt-3 space-y-3 border-t border-slate-800 pt-3">
                          <p className="text-xs font-semibold text-slate-300">
                            Діагностика мовних декларацій
                          </p>
                          {finding.hreflangDetails.map((detail, detailIndex) => {
                            const evidence = detail.evidence;
                            const declarations = Array.isArray(evidence.declarations)
                              ? (evidence.declarations as Array<{
                                  lang: string;
                                  href: string;
                                  resolvedUrl: string | null;
                                }>)
                              : [];
                            const candidates = Array.isArray(evidence.selfReferenceCandidates)
                              ? (evidence.selfReferenceCandidates as Array<{
                                  lang: string;
                                  href: string;
                                  resolvedUrl: string;
                                  pageUrl: string;
                                  reason: string;
                                }>)
                              : [];
                            const issues = Array.isArray(evidence.issues)
                              ? (evidence.issues as Array<{
                                  sourceUrl: string;
                                  targetUrl: string;
                                  targetLanguage: string;
                                  expectedSourceLanguage: string | null;
                                  actualReverseLanguages?: string[];
                                  sourceHtmlLang?: string | null;
                                  sourceSelfHreflangLanguage?: string | null;
                                  reason: string;
                                }>)
                              : [];
                            const invalid = Array.isArray(evidence.invalidTargets)
                              ? (evidence.invalidTargets as Array<{ lang: string; href: string }>)
                              : [];
                            const duplicates = Array.isArray(evidence.duplicateLanguages)
                              ? (evidence.duplicateLanguages as Array<{
                                  lang: string;
                                  count: number;
                                }>)
                              : [];
                            return (
                              <div
                                key={detail.url + ':' + detailIndex}
                                className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/50 p-3"
                              >
                                <p className="break-all text-xs font-medium text-sky-300">
                                  {detail.url}
                                </p>
                                {typeof evidence.htmlLang === 'string' ||
                                typeof evidence.expectedLanguage === 'string' ? (
                                  <div className="grid gap-1 text-xs sm:grid-cols-2">
                                    <p className="text-slate-300">
                                      HTML lang:{' '}
                                      <span className="font-semibold text-amber-300">
                                        {String(evidence.htmlLang ?? 'не задано')}
                                      </span>
                                    </p>
                                    <p className="text-slate-300">
                                      Очікувана мова:{' '}
                                      <span className="font-semibold text-sky-300">
                                        {String(evidence.expectedLanguage ?? 'не визначена')}
                                      </span>
                                    </p>
                                  </div>
                                ) : null}
                                {evidence.missingSelfReference === true ? (
                                  <p className="text-xs text-amber-300">
                                    На сторінці не знайдено точного self-reference.
                                  </p>
                                ) : null}
                                {declarations.length > 0 ? (
                                  <div className="space-y-1">
                                    <p className="text-xs text-slate-400">Знайдені декларації:</p>
                                    {declarations.map((item, i) => (
                                      <p
                                        key={item.lang + ':' + i}
                                        className="break-all text-xs text-slate-200"
                                      >
                                        hreflang=&quot;{item.lang}&quot; → {item.href}
                                        {item.resolvedUrl && item.resolvedUrl !== item.href
                                          ? ' · resolved: ' + item.resolvedUrl
                                          : ''}
                                      </p>
                                    ))}
                                  </div>
                                ) : null}
                                {candidates.map((item, i) => (
                                  <div
                                    key={item.lang + ':' + i}
                                    className="space-y-1 rounded-md border border-amber-900/70 bg-amber-950/20 p-2 text-xs"
                                  >
                                    <p className="text-amber-300">
                                      Self-reference не збігається з кінцевою URL ({item.reason}).
                                    </p>
                                    <p className="break-all text-slate-300">
                                      Оголошено: {item.resolvedUrl}
                                    </p>
                                    <p className="break-all text-slate-300">
                                      URL сторінки: {item.pageUrl}
                                    </p>
                                  </div>
                                ))}
                                {invalid.map((item, i) => (
                                  <p
                                    key={item.lang + ':' + i}
                                    className="break-all text-xs text-rose-300"
                                  >
                                    Некоректна ціль ({item.lang}): {item.href}
                                  </p>
                                ))}
                                {duplicates.map((item) => (
                                  <p key={item.lang} className="text-xs text-rose-300">
                                    Мітка &quot;{item.lang}&quot; оголошена {item.count} рази.
                                  </p>
                                ))}
                                {issues.map((item, i) => (
                                  <div
                                    key={item.sourceUrl + ':' + i}
                                    className="space-y-1 border-t border-slate-800 pt-2 text-xs"
                                  >
                                    <p className="break-all text-slate-300">
                                      Джерело: {item.sourceUrl}
                                    </p>
                                    <p className="break-all text-slate-300">
                                      Ціль: {item.targetUrl} · декларація &quot;
                                      {item.targetLanguage}&quot;
                                    </p>
                                    <p className="text-amber-300">
                                      Очікувана зворотна мітка: &quot;
                                      {item.expectedSourceLanguage ?? 'невідома'}&quot;; фактично:{' '}
                                      {item.actualReverseLanguages?.length
                                        ? item.actualReverseLanguages
                                            .map((language) => '"' + language + '"')
                                            .join(', ')
                                        : 'відсутня'}
                                      .
                                    </p>
                                    {item.sourceHtmlLang || item.sourceSelfHreflangLanguage ? (
                                      <p className="text-slate-400">
                                        Мова HTML джерела: {item.sourceHtmlLang ?? 'не задана'} ·
                                        мова self hreflang:{' '}
                                        {item.sourceSelfHreflangLanguage ?? 'не визначена'}
                                      </p>
                                    ) : null}
                                    <p className="text-slate-500">Причина: {item.reason}</p>
                                  </div>
                                ))}
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                      {finding.check === 'seo_relationship_hreflang_reciprocity' &&
                      finding.relationshipDetails &&
                      finding.relationshipDetails.length > 0 ? (
                        <div className="mt-3 space-y-3 border-t border-slate-800 pt-3">
                          <p className="text-xs font-semibold text-slate-300">
                            Деталі зворотного hreflang
                          </p>
                          {finding.relationshipDetails.map((detail, detailIndex) => {
                            const evidence = detail.evidence;
                            const declarations = Array.isArray(evidence.actualReverseDeclarations)
                              ? (evidence.actualReverseDeclarations as Array<{
                                  lang: string;
                                  href: string;
                                  resolvedUrl: string | null;
                                }>)
                              : [];
                            const targetDeclarations = Array.isArray(
                              evidence.targetHreflangDeclarations,
                            )
                              ? (evidence.targetHreflangDeclarations as Array<{
                                  lang: string;
                                  href: string;
                                  resolvedUrl: string | null;
                                }>)
                              : [];
                            const urlMismatch =
                              evidence.issueType === 'hreflang_reciprocity_url_mismatch';
                            return (
                              <div
                                key={detail.url + ':' + detailIndex}
                                className="space-y-2 border-t border-slate-800 pt-2 first:border-0 first:pt-0"
                              >
                                <p className="break-all text-xs text-slate-300">
                                  Вихідна сторінка: {String(evidence.sourceUrl ?? detail.url)}
                                </p>
                                <p className="break-all text-xs text-slate-300">
                                  Цільова сторінка: {String(evidence.targetUrl ?? 'невідома')}
                                </p>
                                {urlMismatch ? (
                                  <div className="space-y-1 rounded-md border border-amber-900/70 bg-amber-950/20 p-3 text-xs">
                                    <p className="font-medium text-amber-300">
                                      Мовна декларація є, але вказує на іншу адресу.
                                    </p>
                                    <p className="break-all text-slate-200">
                                      Очікується:{' '}
                                      {String(
                                        evidence.expectedSourceUrl ??
                                          evidence.sourceUrl ??
                                          detail.url,
                                      )}
                                    </p>
                                    {declarations.map((declaration, declarationIndex) => (
                                      <p
                                        key={declaration.lang + ':' + declarationIndex}
                                        className="break-all text-slate-200"
                                      >
                                        Фактично: hreflang=&quot;{declaration.lang}&quot; →{' '}
                                        {declaration.resolvedUrl ?? declaration.href}
                                      </p>
                                    ))}
                                  </div>
                                ) : (
                                  <p className="text-xs text-amber-300">
                                    На цільовій сторінці не знайдено зворотного hreflang-посилання.
                                  </p>
                                )}
                                {targetDeclarations.length > 0 ? (
                                  <div className="space-y-1">
                                    <p className="text-xs text-slate-400">
                                      Декларації цільової сторінки:
                                    </p>
                                    {targetDeclarations.map((declaration, declarationIndex) => (
                                      <p
                                        key={declaration.lang + ':' + declarationIndex}
                                        className="break-all text-xs text-slate-300"
                                      >
                                        hreflang=&quot;{declaration.lang}&quot; →{' '}
                                        {declaration.resolvedUrl ?? declaration.href}
                                      </p>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                      {finding.sitemapDetails && finding.sitemapDetails.length > 0 ? (
                        <div className="mt-3 space-y-2 border-t border-slate-800 pt-3">
                          <p className="text-xs font-semibold text-slate-300">
                            Деталі sitemap (
                            {finding.sitemapDetailsTotal ?? finding.sitemapDetails.length})
                          </p>
                          {finding.sitemapDetails.map((detail, detailIndex) => (
                            <div
                              key={detail.url + ':' + detailIndex}
                              className="space-y-1 border-t border-slate-800 pt-2 first:border-0 first:pt-0"
                            >
                              <p className="break-all text-xs text-sky-300">{detail.url}</p>
                              {detail.count !== null ? (
                                <p className="text-xs text-slate-400">
                                  Кількість повторів: {detail.count}
                                </p>
                              ) : null}
                              {detail.finalUrl && detail.finalUrl !== detail.url ? (
                                <p className="break-all text-xs text-amber-300">
                                  Кінцева адреса: {detail.finalUrl}
                                </p>
                              ) : null}
                              {detail.redirectCount !== null ? (
                                <p className="text-xs text-slate-400">
                                  Перенаправлень: {detail.redirectCount}
                                </p>
                              ) : null}
                              {detail.sourceSitemaps.map((source) => (
                                <p key={source} className="break-all text-xs text-slate-500">
                                  Sitemap: {source}
                                </p>
                              ))}
                              {detail.sources.map((source) => (
                                <p key={source} className="break-all text-xs text-slate-500">
                                  Джерело: {source}
                                </p>
                              ))}
                              {detail.relatedUrls.map((url) => (
                                <p key={url} className="break-all text-xs text-slate-400">
                                  Запитана адреса: {url}
                                </p>
                              ))}
                            </div>
                          ))}
                          {(finding.sitemapDetailsTotal ?? finding.sitemapDetails.length) >
                          finding.sitemapDetails.length ? (
                            <p className="text-xs text-slate-500">
                              Показано {finding.sitemapDetails.length} із{' '}
                              {finding.sitemapDetailsTotal} деталей.
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      {finding.check === 'sitemap_invalid_lastmod' &&
                      (finding.sitemapWarningDetailsTotal ?? 0) > 0 ? (
                        <div className="mt-3 space-y-2 border-t border-slate-800 pt-3">
                          <p className="text-xs font-semibold text-slate-300">
                            Некоректні значення lastmod
                          </p>
                          {finding.sitemapWarningDetails?.map((detail, detailIndex) => (
                            <div
                              key={detail.url + ':' + detailIndex}
                              className="space-y-1 border-t border-slate-800 pt-2 first:border-0 first:pt-0"
                            >
                              <p className="break-all text-xs text-sky-300">{detail.url}</p>
                              <p className="text-xs text-amber-300">{detail.reason}</p>
                              {detail.sourceSitemap ? (
                                <p className="break-all text-xs text-slate-500">
                                  Джерело: {detail.sourceSitemap}
                                </p>
                              ) : null}
                            </div>
                          ))}
                          {(finding.sitemapWarningDetailsTotal ?? 0) >
                          (finding.sitemapWarningDetails?.length ?? 0) ? (
                            <p className="text-xs text-slate-500">
                              Показано {finding.sitemapWarningDetails?.length ?? 0} із{' '}
                              {finding.sitemapWarningDetailsTotal} попереджень.
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      {finding.linkDetails &&
                      (finding.linkDetails.length > 0 || (finding.linkDetailsTotal ?? 0) > 0) ? (
                        <div className="mt-3 space-y-3 border-t border-slate-800 pt-3">
                          <p className="text-xs font-semibold text-slate-300">
                            Деталі внутрішніх посилань
                          </p>
                          <div
                            role="region"
                            aria-label="Список внутрішніх посилань"
                            tabIndex={0}
                            className="max-h-96 space-y-3 overflow-y-auto overscroll-contain pr-2 focus-visible:outline focus-visible:outline-1 focus-visible:outline-sky-500"
                          >
                            {finding.linkDetails.length > 0 ? (
                              finding.linkDetails.map((link, linkIndex) => (
                                <div
                                  key={link.targetUrl + ':' + linkIndex}
                                  className="space-y-1 border-t border-slate-800 pt-2 first:border-0 first:pt-0"
                                >
                                  <p className="break-all text-xs text-sky-300">
                                    Ціль: {link.targetUrl}
                                  </p>
                                  {link.sourceUrl ? (
                                    <p className="break-all text-xs text-slate-400">
                                      Джерело: {link.sourceUrl}
                                    </p>
                                  ) : null}
                                  <p className="text-xs text-slate-500">
                                    Входжень: {link.occurrences}
                                    {link.targetStatus !== null
                                      ? ' · HTTP ' + link.targetStatus
                                      : ''}
                                  </p>
                                  {link.anchorTexts.length > 0 ? (
                                    <p className="text-xs text-slate-400">
                                      Анкор: {link.anchorTexts.join(' · ')}
                                    </p>
                                  ) : (
                                    <p className="text-xs text-slate-500">Текст анкора відсутній</p>
                                  )}
                                  {link.finalUrl && link.finalUrl !== link.targetUrl ? (
                                    <p className="break-all text-xs text-amber-300">
                                      Кінцева URL: {link.finalUrl}
                                    </p>
                                  ) : null}
                                  {link.robotsMatchedRule ? (
                                    <p className="text-xs text-amber-300">
                                      Правило robots.txt: {link.robotsMatchedRule}
                                    </p>
                                  ) : null}
                                </div>
                              ))
                            ) : (
                              <p className="text-xs text-slate-500">
                                На цій сторінці немає деталей для цього типу проблем.
                              </p>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2">
                            <p className="text-xs text-slate-500">
                              Джерела{' '}
                              {finding.linkDetailsTotal === 0
                                ? 'відсутні'
                                : ((linkPages[index] ?? 1) - 1) * 20 +
                                  1 +
                                  '–' +
                                  Math.min(
                                    (linkPages[index] ?? 1) * 20,
                                    finding.linkDetailsTotal ?? finding.linkDetails.length,
                                  )}{' '}
                              із {finding.linkDetailsTotal ?? finding.linkDetails.length}
                            </p>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={(linkPages[index] ?? 1) <= 1 || loading}
                                onClick={() =>
                                  setLinkPages((current) => ({
                                    ...current,
                                    [index]: Math.max(1, (current[index] ?? 1) - 1),
                                  }))
                                }
                                className="rounded-md border border-slate-700 px-2 py-1 text-xs disabled:opacity-40"
                              >
                                Попередні 20
                              </button>
                              <button
                                type="button"
                                disabled={!finding.linkDetailsHasMore || loading}
                                onClick={() =>
                                  setLinkPages((current) => ({
                                    ...current,
                                    [index]: (current[index] ?? 1) + 1,
                                  }))
                                }
                                className="rounded-md border border-slate-700 px-2 py-1 text-xs disabled:opacity-40"
                              >
                                Наступні 20
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : null}
                      {finding.crawlFailureDetails ? (
                        <div className="mt-3 space-y-2 border-t border-slate-800 pt-3">
                          <p className="text-xs font-semibold text-slate-300">
                            Невдалі URL обходу ({finding.crawlFailureDetails.failureCount})
                          </p>
                          {finding.crawlFailureDetails.failures.map((failure, failureIndex) => (
                            <div
                              key={failure.requestedUrl + ':' + failureIndex}
                              className="space-y-1 border-t border-slate-800 pt-2 first:border-0 first:pt-0"
                            >
                              <p className="break-all text-xs text-sky-300">
                                {failure.requestedUrl}
                              </p>
                              {failure.status !== null ? (
                                <p className="text-xs text-amber-300">HTTP {failure.status}</p>
                              ) : null}
                              {failure.error ? (
                                <p className="break-words text-xs text-slate-400">
                                  {failure.error}
                                </p>
                              ) : null}
                              {failure.finalUrl && failure.finalUrl !== failure.requestedUrl ? (
                                <p className="break-all text-xs text-slate-500">
                                  Кінцева URL: {failure.finalUrl}
                                </p>
                              ) : null}
                            </div>
                          ))}
                          {finding.crawlFailureDetails.failureCount >
                          finding.crawlFailureDetails.failures.length ? (
                            <p className="text-xs text-slate-500">
                              Показано перші {finding.crawlFailureDetails.failures.length} із{' '}
                              {finding.crawlFailureDetails.failureCount} помилок.
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      {finding.sitemapWarningDetails && finding.sitemapWarningDetails.length > 0 ? (
                        <div className="mt-3 space-y-2 border-t border-slate-800 pt-3">
                          <p className="text-xs font-semibold text-slate-300">
                            Некоректні значення lastmod у sitemap (
                            {finding.sitemapWarningDetailsTotal ??
                              finding.sitemapWarningDetails.length}
                            )
                          </p>
                          {finding.sitemapWarningDetails.map((warning, warningIndex) => (
                            <div
                              key={warning.url + ':' + warningIndex}
                              className="space-y-1 border-t border-slate-800 pt-2 first:border-0 first:pt-0"
                            >
                              <p className="break-all text-xs text-sky-300">{warning.url}</p>
                              <p className="text-xs text-amber-300">{warning.reason}</p>
                              {warning.sourceSitemap ? (
                                <p className="break-all text-xs text-slate-500">
                                  Файл sitemap: {warning.sourceSitemap}
                                </p>
                              ) : null}
                            </div>
                          ))}
                          {(finding.sitemapWarningDetailsTotal ??
                            finding.sitemapWarningDetails.length) >
                          finding.sitemapWarningDetails.length ? (
                            <p className="text-xs text-slate-500">
                              Показано {finding.sitemapWarningDetails.length} із{' '}
                              {finding.sitemapWarningDetailsTotal} попереджень.
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      {finding.sitemapFetchFailureDetails ? (
                        <div className="mt-3 space-y-2 border-t border-slate-800 pt-3">
                          <p className="text-xs font-semibold text-slate-300">
                            Помилки читання sitemap (
                            {finding.sitemapFetchFailureDetails.failureCount})
                          </p>
                          {finding.sitemapFetchFailureDetails.failures.map(
                            (failure, failureIndex) => (
                              <div
                                key={failure.url + ':' + failureIndex}
                                className="space-y-1 border-t border-slate-800 pt-2 first:border-0 first:pt-0"
                              >
                                <p className="break-all text-xs text-sky-300">{failure.url}</p>
                                <p className="text-xs text-amber-300">
                                  {failure.code}: {failure.reason}
                                </p>
                                {failure.sourceSitemap ? (
                                  <p className="break-all text-xs text-slate-500">
                                    Батьківська sitemap: {failure.sourceSitemap}
                                  </p>
                                ) : null}
                              </div>
                            ),
                          )}
                          {finding.sitemapFetchFailureDetails.failureCount >
                          finding.sitemapFetchFailureDetails.failures.length ? (
                            <p className="text-xs text-slate-500">
                              Показано перші {finding.sitemapFetchFailureDetails.failures.length} із{' '}
                              {finding.sitemapFetchFailureDetails.failureCount} помилок.
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                      {finding.crawlDetails ? (
                        <div className="mt-3 space-y-3 border-t border-slate-800 pt-3">
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div>
                              <p className="text-xs text-slate-500">Пропущені URL у черзі</p>
                              <p className="mt-1 font-semibold tabular-nums">
                                {finding.crawlDetails.skippedCount}
                              </p>
                            </div>
                            <div>
                              <p className="text-xs text-slate-500">
                                Відхилені спроби додавання URL
                              </p>
                              <p className="mt-1 font-semibold tabular-nums">
                                {finding.crawlDetails.overflowInternalLinkCount}
                              </p>
                              <p className="mt-1 text-xs text-slate-500">
                                Це кількість спроб, а не унікальних URL. Повторні спроби для того
                                самого URL можуть враховуватися окремо.
                              </p>
                            </div>
                          </div>
                          {finding.crawlDetails.skippedUrls.length > 0 ? (
                            <div>
                              <p className="mb-1 text-xs font-medium text-slate-400">
                                Приклади пропущених URL
                              </p>
                              <ul className="space-y-1">
                                {finding.crawlDetails.skippedUrls.map((item, itemIndex) => (
                                  <li key={item.url + ':' + itemIndex} className="text-xs">
                                    <p className="break-all text-sky-300">{item.url}</p>
                                    <p className="text-slate-500">{item.reason}</p>
                                  </li>
                                ))}
                              </ul>
                              {finding.crawlDetails.skippedCount >
                              finding.crawlDetails.skippedUrls.length ? (
                                <p className="mt-2 text-xs text-slate-500">
                                  Показано {finding.crawlDetails.skippedUrls.length} із{' '}
                                  {finding.crawlDetails.skippedCount} пропущених URL.
                                </p>
                              ) : null}
                            </div>
                          ) : null}
                          {finding.crawlDetails.overflowInternalLinkSamples.length > 0 ? (
                            <div>
                              <p className="mb-1 text-xs font-medium text-slate-400">
                                Приклади URL з відхиленими спробами додавання
                              </p>
                              <ul className="space-y-1">
                                {finding.crawlDetails.overflowInternalLinkSamples.map(
                                  (item, itemIndex) => (
                                    <li key={item.url + ':' + itemIndex} className="text-xs">
                                      <p className="break-all text-sky-300">{item.url}</p>
                                      <p className="text-slate-500">{item.reason}</p>
                                    </li>
                                  ),
                                )}
                              </ul>
                              {finding.crawlDetails.overflowInternalLinkCount >
                              finding.crawlDetails.overflowInternalLinkSamples.length ? (
                                <p className="mt-2 text-xs text-slate-500">
                                  Показано {finding.crawlDetails.overflowInternalLinkSamples.length}{' '}
                                  прикладів URL; кількість відхилених спроб:{' '}
                                  {finding.crawlDetails.overflowInternalLinkCount}.
                                </p>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                      {finding.affectedUrls.length > 0 ? (
                        <details className="mt-2">
                          <summary className="cursor-pointer text-xs font-medium text-slate-300">
                            Показати сторінки з проблемою ({finding.affectedUrlCount})
                          </summary>
                          <ul className="mt-2 max-h-96 space-y-1 overflow-y-auto overscroll-contain pr-2">
                            {finding.affectedUrls.map((url) => (
                              <li key={url} className="break-all text-xs text-sky-300" title={url}>
                                {url}
                              </li>
                            ))}
                          </ul>
                          {finding.affectedUrlCount > 20 ? (
                            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2">
                              <p className="text-xs text-slate-500">
                                URL {(affectedPages[index] ?? 1) * 20 - 19}–
                                {Math.min(
                                  (affectedPages[index] ?? 1) * 20,
                                  finding.affectedUrlCount,
                                )}{' '}
                                із {finding.affectedUrlCount}
                              </p>
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  disabled={(affectedPages[index] ?? 1) <= 1 || loading}
                                  onClick={() =>
                                    setAffectedPages((current) => ({
                                      ...current,
                                      [index]: Math.max(1, (current[index] ?? 1) - 1),
                                    }))
                                  }
                                  className="rounded-md border border-slate-700 px-2 py-1 text-xs disabled:opacity-40"
                                >
                                  Попередні 20
                                </button>
                                <button
                                  type="button"
                                  disabled={!finding.affectedUrlsHasMore || loading}
                                  onClick={() =>
                                    setAffectedPages((current) => ({
                                      ...current,
                                      [index]: (current[index] ?? 1) + 1,
                                    }))
                                  }
                                  className="rounded-md border border-slate-700 px-2 py-1 text-xs disabled:opacity-40"
                                >
                                  Наступні 20
                                </button>
                              </div>
                            </div>
                          ) : null}
                        </details>
                      ) : null}
                    </article>
                  </div>
                );
              })
            )}
          </div>

          <div className="mt-5 flex items-center justify-between border-t border-slate-800 pt-4">
            <p className="text-xs text-slate-500">
              {report.pagination.total === 0
                ? 'Немає результатів'
                : 'Показано ' +
                  ((page - 1) * 100 + 1) +
                  '–' +
                  Math.min(page * 100, report.pagination.total) +
                  ' із ' +
                  report.pagination.total}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1 || loading}
                onClick={() => {
                  setLinkPages({});
                  setAffectedPages({});
                  setPage((current) => current - 1);
                }}
                className="rounded-lg border border-slate-700 px-3 py-2 text-sm disabled:opacity-40"
              >
                Назад
              </button>
              <button
                type="button"
                disabled={page >= report.pagination.totalPages || loading}
                onClick={() => {
                  setLinkPages({});
                  setAffectedPages({});
                  setPage((current) => current + 1);
                }}
                className="rounded-lg border border-slate-700 px-3 py-2 text-sm disabled:opacity-40"
              >
                Далі
              </button>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
