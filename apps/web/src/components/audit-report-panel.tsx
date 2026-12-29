'use client';

import { useEffect, useRef, useState } from 'react';
import { findingModuleId } from '@/lib/audit-report';

type Severity = 'critical' | 'error' | 'warning' | 'notice' | 'recommendation';
type ResultClass =
  | 'critical_problem'
  | 'serious_problem'
  | 'recommendation'
  | 'heuristic_signal'
  | 'information'
  | 'coverage_note';
type ResultConfidence = 'high' | 'medium' | 'low';
type ResultVisibility = 'main' | 'details' | 'hidden';
type TemplateFindingClass =
  'confirmed_template_problem' | 'likely_systemic_problem' | 'individual_url_issue';
type TemplateRepresentativeOutcome =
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
type TemplateAuditScopeReason =
  | 'robots_missing_and_sitemap_missing'
  | 'sitemap_inventory_incomplete'
  | 'site_exceeds_express_threshold';
type TemplateRepresentativeResult = {
  url: string;
  outcome: TemplateRepresentativeOutcome;
  httpStatus: number | null;
  contentType: string | null;
  reason: string | null;
};
type TemplateDetectedSignal = {
  type: string;
  confidence: number;
  evidence: string[];
  representativeUrls: string[];
};
type CrawlFailureDetail = {
  requestedUrl: string;
  finalUrl: string | null;
  status: number | null;
  error: string | null;
};

interface ActionableIssueView {
  id: string;
  checks: string[];
  title: string;
  explanation: string;
  recommendedAction: string | null;
  severity: Severity;
  disposition: 'problem' | 'recommendation' | 'heuristic_signal' | 'coverage_note';
  resultClass?: ResultClass;
  confidence?: ResultConfidence;
  visibility?: ResultVisibility;
  observationConfidence: 'confirmed' | 'insufficient_data';
  causeConfidence: 'confirmed' | 'probable' | 'hypothesis' | 'unknown';
  representativeUrl: string;
  similarUrls: string[];
  affectedUrlCount: number;
  evidence: Array<{ url: string; evidence: Record<string, unknown> }>;
  causeN...[truncated]                  {(template.hreflangGroups?.length ?? 0) > 0 && (
                            <div className="mt-3 border-t border-slate-800 pt-2">
                              <p className="font-medium text-slate-200">Мовні версії</p>
                              {(template.hreflangGroups ?? []).map((group, index) => (
                                <ul key={index} className="mt-1 space-y-1">
                                  {group.map((url) => (
                                    <li key={url} className="break-all">
                                      <a href={url} target="_blank" rel="noreferrer" className="text-sky-300 underline decoration-sky-800 underline-offset-2 hover:text-sky-200">{url}</a>
                                      {template.hreflangOnlyUrls?.includes(url) && <span className="ml-1 text-amber-300">поза sitemap</span>}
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
                            {(template.representativeResults ?? template.selectedUrls.map((url) => ({ url, outcome: template.checkedUrls.includes(url) ? 'checked' as const : 'not_attempted' as const, httpStatus: null, contentType: null, reason: null }))).map((item) => {
                              const status = {
                                checked: { label: 'HTML перевірено', className: 'text-emerald-300' },
                                http_error: { label: 'HTTP-помилка', className: 'text-rose-300' },
                                redirect: { label: 'Редирект не завершено', className: 'text-amber-300' },
                                non_html: { label: 'Не-HTML відповідь', className:...[truncated]�илок і попереджень. Відкрийте пункт, щоб побачити сторінки та спосіб виправлення.</p>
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
                  <option key={item} value={item}>{severityLabels[item]}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="mt-4 space-y-3">
            {report.findings.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-700 p-5 text-sm text-slate-400">
                За вибраним рівнем критичності результатів немає.
              </p>
            ) : report.findings.map((finding, index) => {
              const moduleId = findingModuleId(finding.category);
              const isFirstInModule = moduleId !== null && report.findings.findIndex((item) => findingModuleId(item.category) === moduleId) === index;
              return (
                <div key={finding.check + ':' + index} className="contents">
                  {isFirstInModule ? (
                    <h5 id={'finding-module-' + moduleId} className="scroll-mt-24 rounded-lg border-b border-slate-800 pb-2 pt-3 text-base font-semibold text-slate-100">
                      {scoreModuleLabels[moduleId] ?? moduleId}
                    </h5>
                  ) : null}
                  <article
                    id={'finding-' + encodeURIComponent(finding.check + ':' + finding.message)}
                    key={finding.check + ':' + index}
                    className="scroll-mt-24 border-b border-slate-800 pb-4 last:border-0 sm...[truncated]