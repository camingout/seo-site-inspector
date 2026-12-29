import { evaluateRobotsAccess, normalizeUrl, type CrawlRunnerResult } from '@seo-inspector/crawler';
import {
  classifyCheckResult,
  runSitemapChecks,
  type CheckResult,
  type CheckRunOptions,
} from '@seo-inspector/checks-engine';
import { generateSeoAuditReport, type ReportAuditMetadata } from '@seo-inspector/report-engine';
import {
  calculateHealthScore,
  type CalculateHealthScoreInput,
  type ScoreModuleId,
} from '@seo-inspector/scoring-engine';
import { analyzeCrawledPages } from './analyze.js';
import { buildSitemapProfile } from './sitemap-profile.js';
import { toCheckContext } from './crawler-adapter.js';
import {
  analyzeSeoRelationshipDependencies,
  analyzeUrlRelationships,
} from './relationship-analyzer.js';
import type { AuditAnalysisResult, IeaShadowCrawlEvaluation } from './types.js';
import { extractIeaPageSnapshot } from './intelligent-express/snapshot-extractor.js';
import { assessIeaPageRoleSnapshot } from './intelligent-express/page-role-runtime.js';
import { IEA_PAGE_ROLE_SCORING_POLICY_VERSION } from './intelligent-express/page-role-scoring-policy.js';

export function resolveRelationshipScoringOwner(result: CheckResult): ScoreModuleId | null {
  if (result.check === 'seo_relationship_redirected_url') {
    const rawSignalTypes = result.evidence.signalTypes;
    const signalTypes = Array.isArray(rawSignalTypes)
      ? rawSignalTypes.filter((value): value is string => typeof value === 'string')
      : [];
    if (signalTypes.includes('canonical')) return 'canonical';
    if (signalTypes.includes('hreflang')) return 'international_seo';
    if (signalTypes.includes('sitemap')) return 'sitemap';
    if (signalTypes.includes('internal-link')) return 'internal_links';
    return null;
  }

  if (result.check === 'seo_relationship_canonical_target_missing_from_sitemap') {
    return 'sitemap';
  }
  if (result.check === 'seo_relationship_sitemap_noindex') {
    return 'crawlability_indexability';
  }
  if (result.check.startsWith('seo_relationship_canonical_')) return 'canonical';
  if (
    result.check.startsWith('seo_relationship_hreflang_') ||
    result.check === 'seo_relationship_language_conflict' ||
    result.check.startsWith('seo_relationship_sitemap_hreflang_')
  ) {
    return 'international_seo';
  }
  if (result.check.startsWith('seo_relationship_internal_link_')) return 'internal_links';
  if (result.check.startsWith('seo_relationship_sitemap_')) return 'sitemap';
  return null;
}

export function extractAffectedSourceUrls(result: CheckResult): string[] | undefined {
  const explicitUrls = result.evidence.affectedUrls;
  if (Array.isArray(explicitUrls)) {
    const urls = explicitUrls.filter((value): value is string => typeof value === 'string');
    if (urls.length > 0) return [...new Set(urls)];
  }

  const sourceUrls = result.evidence.sourceUrls;
  if (Array.isArray(sourceUrls)) {
    const urls = sourceUrls.filter((value): value is string => typeof value === 'string');
    if (urls.length > 0) return [...new Set(urls)];
  }

  const sourceUrl = result.evidence.sourceUrl;
  const relationshipTargetUrl = result.evidence.targetUrl;
  if (
    result.check === 'seo_relationship_hreflang_reciprocity' &&
    typeof sourceUrl === 'string' &&
    typeof relationshipTargetUrl === 'string'
  ) {
    return [...new Set([sourceUrl, relationshipTargetUrl])];
  }
  if (typeof sourceUrl === 'string' && sourceUrl.trim()) return [sourceUrl];

  const references = result.evidence.references;
  const referenceUrls = Array.isArray(references)
    ? references.flatMap((reference) => {
        if (!reference || typeof reference !== 'object' || Array.isArray(reference)) {
          return [];
        }
        const referenceSourceUrl = (reference as Record<string, unknown>).sourceUrl;
        return typeof referenceSourceUrl === 'string' ? [referenceSourceUrl] : [];
      })
    : [];
  if (referenceUrls.length > 0) return [...new Set(referenceUrls)];

  if (typeof result.evidence.rootCauseId === 'string' && result.url) {
    return [result.url];
  }

  if (result.check.startsWith('seo_relationship_')) {
    const relationshipSourceUrl = result.evidence.sourceUrl;
    const targetUrl = result.evidence.targetUrl;
    if (
      result.check === 'seo_relationship_hreflang_reciprocity' &&
      typeof relationshipSourceUrl === 'string' &&
      typeof targetUrl === 'string'
    ) {
      return [...new Set([relationshipSourceUrl, targetUrl])];
    }
    if (typeof relationshipSourceUrl === 'string') return [relationshipSourceUrl];
    return result.url ? [result.url] : undefined;
  }

  return undefined;
}
function hasNoIndexDirective(value: string | null | undefined): boolean {
  return (value ?? '').split(/[,\s:;]+/).some((directive) => {
    const normalized = directive.toLowerCase();
    return normalized === 'noindex' || normalized === 'none';
  });
}

const NON_HTML_RESOURCE_EXTENSIONS = new Set([
  'apng',
  'avif',
  'bmp',
  'gif',
  'ico',
  'jpeg',
  'jpg',
  'png',
  'svg',
  'tif',
  'tiff',
  'webp',
  'csv',
  'doc',
  'docx',
  'odp',
  'ods',
  'odt',
  'pdf',
  'ppt',
  'pptx',
  'rtf',
  'tsv',
  'xls',
  'xlsx',
  '7z',
  'aac',
  'avi',
  'bz2',
  'flac',
  'gz',
  'm4a',
  'm4v',
  'mkv',
  'mov',
  'mp3',
  'mp4',
  'mpeg',
  'mpg',
  'ogg',
  'rar',
  'tar',
  'wav',
  'webm',
  'wma',
  'wmv',
  'zip',
  'css',
  'eot',
  'js',
  'map',
  'mjs',
  'otf',
  'ttf',
  'wasm',
  'woff',
  'woff2',
]);

/**
 * Determines whether a URL is a page candidate. A real response media type
 * always wins over its filename; extensions are only a fallback for URLs
 * that have not produced a usable Content-Type observation.
 */
function isPageCandidate(value: string, contentType?: string | null): boolean {
  let pathname: string;
  try {
    pathname = new URL(value).pathname;
  } catch {
    return false;
  }

  // The origin root and directory-style routes are page endpoints even when
  // their response is malformed (for example, a homepage returning a PDF).
  const routeLike = pathname === '/' || pathname.endsWith('/');
  const mediaType = (contentType ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (mediaType === 'text/html' || mediaType === 'application/xhtml+xml' || routeLike) return true;
  if (mediaType !== '') return false;

  const filename = pathname.slice(pathname.lastIndexOf('/') + 1);
  const extension = filename.includes('.')
    ? filename.slice(filename.lastIndexOf('.') + 1).toLowerCase()
    : '';
  return !NON_HTML_RESOURCE_EXTENSIONS.has(extension);
}

function buildTemplateRepresentativeGroups(
  selectedUrls: readonly string[],
  candidateGroups: readonly string[][],
  hreflangGroups: readonly string[][],
): string[][] {
  const selected = new Set(selectedUrls);
  const groups: string[][] = [];
  for (const rawGroup of [...candidateGroups, ...hreflangGroups]) {
    const incoming = new Set(rawGroup.filter((url) => selected.has(url)));
    if (incoming.size === 0) continue;
    const overlapping = groups.filter((group) => group.some((url) => incoming.has(url)));
    const merged = new Set([...incoming, ...overlapping.flat()]);
    for (const group of overlapping) groups.splice(groups.indexOf(group), 1);
    groups.push([...merged]);
  }
  const covered = new Set(groups.flat());
  for (const url of selectedUrls) {
    if (!covered.has(url)) groups.push([url]);
  }
  return groups.map((group) => selectedUrls.filter((url) => group.includes(url)));
}

export interface AnalyzeCrawlResultInput {
  audit: ReportAuditMetadata;
  generatedAt: string;
  crawl: CrawlRunnerResult;
  checkOptions?: CheckRunOptions;
  notApplicableModules?: ScoreModuleId[];
  scoringConfig?: CalculateHealthScoreInput['config'];
}

/**
 * Runs page-role scoring against the already-crawled snapshot only.
 * The IEA hard ceiling is enforced before evaluation: never take an arbitrary
 * first-N sample from a larger crawl. Template Deep Audit may use its explicit
 * bounded representative plan; ordinary crawls are evaluated only when the
 * complete parsed inventory fits the 25-URL budget.
 *
 * The result stays in memory on AuditAnalysisResult and is never copied into
 * the SEO report, check results, persistence rows, or Health Score.
 */
function evaluateIeaShadow(crawl: CrawlRunnerResult): IeaShadowCrawlEvaluation {
  const templateUrls =
    crawl.templateAudit?.plan.templates.flatMap((template) => template.selectedUrls) ?? null;
  if (templateUrls && templateUrls.length > 25) {
    return {
      mode: 'shadow',
      policyVersion: IEA_PAGE_ROLE_SCORING_POLICY_VERSION,
      maxUrlBudget: 25,
      status: 'skipped',
      evaluatedPageCount: 0,
      evaluations: [],
      skippedReason: 'template_selection_exceeds_budget',
    };
  }

  const selected = templateUrls
    ? new Set(
        templateUrls.map((url) => {
          try {
            return normalizeUrl(url);
          } catch {
            return url;
          }
        }),
      )
    : null;
  const byUrl = new Map<string, CrawlRunnerResult['pages'][number]['parsed']>();
  for (const result of crawl.pages) {
    if (!result.parsed) continue;
    const url = result.parsed.sourceUrl;
    let normalized: string;
    try {
      normalized = normalizeUrl(url);
    } catch {
      continue;
    }
    if (selected && !selected.has(normalized)) {
      const requested = (() => {
        try {
          return normalizeUrl(result.requestedUrl);
        } catch {
          return result.requestedUrl;
        }
      })();
      if (!selected.has(requested)) continue;
    }
    if (!byUrl.has(normalized)) byUrl.set(normalized, result.parsed);
  }

  const pages = [...byUrl.entries()].sort(([left], [right]) => left.localeCompare(right));
  if (!templateUrls && pages.length > 25) {
    return {
      mode: 'shadow',
      policyVersion: IEA_PAGE_ROLE_SCORING_POLICY_VERSION,
      maxUrlBudget: 25,
      status: 'skipped',
      evaluatedPageCount: 0,
      evaluations: [],
      skippedReason: 'inventory_exceeds_budget',
    };
  }
  if (pages.length === 0) {
    return {
      mode: 'shadow',
      policyVersion: IEA_PAGE_ROLE_SCORING_POLICY_VERSION,
      maxUrlBudget: 25,
      status: 'skipped',
      evaluatedPageCount: 0,
      evaluations: [],
      skippedReason: 'no_parsed_pages',
    };
  }

  const evaluations: IeaShadowCrawlEvaluation['evaluations'] = pages.map(([url, page]) => {
    const observationId = `iea-shadow:${url}`;
    try {
      const snapshot = extractIeaPageSnapshot({ observationId, page: page! });
      const result = assessIeaPageRoleSnapshot({
        observationId,
        htmlLang: page!.htmlLang,
        snapshot,
      });
      return {
        url,
        observationId,
        selectedRole: result.assessment.selectedRole,
        confidence: result.assessment.confidence,
        normalizedScore: result.assessment.normalizedScore,
        abstentionReason: result.assessment.abstentionReason,
        hardGatesPassed: result.assessment.hardGatesPassed,
      };
    } catch (error) {
      return {
        url,
        observationId,
        selectedRole: 'unknown',
        confidence: 'unsupported',
        normalizedScore: 0,
        abstentionReason: 'runtime_evaluation_failed',
        hardGatesPassed: false,
        error: (error instanceof Error
          ? error.message
          : 'Unknown IEA shadow evaluation error'
        ).slice(0, 500),
      };
    }
  });

  return {
    mode: 'shadow',
    policyVersion: IEA_PAGE_ROLE_SCORING_POLICY_VERSION,
    maxUrlBudget: 25,
    status: evaluations.some((item) => item.error) ? 'partial' : 'completed',
    evaluatedPageCount: evaluations.length,
    evaluations,
  };
}

/** Connects crawler facts to page/site checks, scoring and reporting without network requests. */
export function analyzeCrawlResult(input: AnalyzeCrawlResultInput): AuditAnalysisResult {
  const parsedByFinalUrl = new Map(
    input.crawl.pages.flatMap((result) =>
      result.parsed && result.finalUrl ? [[result.finalUrl, result.parsed] as const] : [],
    ),
  );
  const pages = input.crawl.pages.flatMap((result) =>
    result.parsed ? [toCheckContext(result.parsed)] : [],
  );
  const sitemapUrlSet = new Set(
    (input.crawl.sitemap?.entries ?? []).flatMap((entry) => {
      try {
        return [normalizeUrl(entry.loc)];
      } catch {
        return [];
      }
    }),
  );
  const audit = {
    ...input.audit,
    totalPages: input.crawl.queue.length,
    discoveredUrls: input.crawl.queue.length,
    crawledPages: pages.length,
    attemptedUrls: input.crawl.counts.completed + input.crawl.counts.failed,
    completedUrls: input.crawl.counts.completed,
    failedUrls: input.crawl.counts.failed,
    skippedUrls: input.crawl.counts.skipped,
    httpErrorUrls: input.crawl.pages.filter((page) => page.status !== null && page.status >= 400)
      .length,
    ...(input.crawl.pages.some((page) => page.retryDiagnostics?.length)
      ? {
          crawlRetryDiagnostics: input.crawl.pages.flatMap((page) =>
            page.retryDiagnostics?.length
              ? [{ url: page.requestedUrl, attempts: page.retryDiagnostics }]
              : [],
          ),
        }
      : {}),
    ...(input.crawl.auditScope ? { auditScope: input.crawl.auditScope } : {}),
    ...(input.crawl.templateAudit
      ? {
          auditType: 'template_deep' as const,
          templateAudit: {
            inventoryUrlCount: input.crawl.templateAudit.plan.inventoryUrlCount,
            selectedUrlCount: input.crawl.templateAudit.plan.selectedUrlCount,
            checkedUrlCount: input.crawl.pages.filter(
              (page) =>
                page.parsed !== null &&
                input.crawl.templateAudit!.plan.templates.some((template) =>
                  template.selectedUrls.includes(page.requestedUrl),
                ),
            ).length,
            templates: input.crawl.templateAudit.plan.templates.map((template) => {
              const checkedUrls = template.selectedUrls.filter((url) =>
                input.crawl.pages.some((page) => page.requestedUrl === url && page.parsed !== null),
              );
              return {
                key: template.key,
                label: template.label,
                urlCount: template.urlCount,
                selectedUrls: template.selectedUrls,
                checkedUrls,
                checkedUrlCount: checkedUrls.length,
                representativeGroups: buildTemplateRepresentativeGroups(
                  template.selectedUrls,
                  template.candidateGroups ?? [],
                  template.hreflangGroups ?? [],
                ),
                representativeResults: template.selectedUrls.map((url) => {
                  const page = input.crawl.pages.find((item) => item.requestedUrl === url);
                  const queueItem = input.crawl.queue.find((item) => item.url === url);
                  const mediaType =
                    (page?.contentType ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
                  const isHtml = mediaType === 'text/html' || mediaType === 'application/xhtml+xml';
                  const outcome = page?.parsed
                    ? ('checked' as const)
                    : page?.status !== null && page?.status !== undefined && page.status >= 400
                      ? ('http_error' as const)
                      : page?.status !== null &&
                          page?.status !== undefined &&
                          page.status >= 300 &&
                          page.status < 400
                        ? ('redirect' as const)
                        : page?.status !== null &&
                            page?.status !== undefined &&
                            [204, 205, 304].includes(page.status)
                          ? ('no_content' as const)
                          : page?.status === 206
                            ? ('partial_content' as const)
                            : page?.status !== null &&
                                page?.status !== undefined &&
                                page.status >= 200 &&
                                page.status < 300 &&
                                mediaType !== '' &&
                                !isHtml
                              ? ('non_html' as const)
                              : page?.error
                                ? ('fetch_failed' as const)
                                : page?.skipReason
                                  ? ('not_parsed' as const)
                                  : queueItem?.status === 'skipped'
                                    ? ('skipped' as const)
                                    : page
                                      ? ('not_parsed' as const)
                                      : ('not_attempted' as const);
                  const outcomeReason =
                    outcome === 'http_error'
                      ? `HTTP ${page?.status}`
                      : outcome === 'redirect'
                        ? `HTTP ${page?.status}: redirect response was not followed`
                        : outcome === 'no_content'
                          ? `HTTP ${page?.status}: response has no usable document body`
                          : outcome === 'partial_content'
                            ? 'HTTP 206: partial content is not treated as a complete HTML document'
                            : outcome === 'non_html'
                              ? `Unsupported document content type: ${page?.contentType}`
                              : null;
                  const reason =
                    page?.error ??
                    outcomeReason ??
                    page?.skipReason ??
                    queueItem?.skipReason ??
                    null;
                  return {
                    url,
                    outcome,
                    httpStatus: page?.status ?? null,
                    contentType: page?.contentType ?? null,
                    reason,
                  };
                }),
                selectionReason: template.selectionReason,
                hreflangGroups: template.hreflangGroups ?? [],
                hreflangOnlyUrls: (template.hreflangGroups ?? [])
                  .flat()
                  .filter((url) => !sitemapUrlSet.has(url)),
                detectedSignals: (template.detectedSignals ?? []).map((signal) => ({
                  key: signal.key,
                  type: signal.type,
                  confidence: signal.confidence,
                  evidence: signal.evidence,
                  representativeUrls: signal.representativeUrls,
                })),
              };
            }),
          },
        }
      : {}),
  };
  const ieaShadow = evaluateIeaShadow(input.crawl);
  const base = analyzeCrawledPages({
    audit,
    generatedAt: input.generatedAt,
    pages,
    ...(input.checkOptions === undefined ? {} : { checkOptions: input.checkOptions }),
    ...(input.notApplicableModules === undefined
      ? {}
      : { notApplicableModules: input.notApplicableModules }),
    ...(input.scoringConfig === undefined ? {} : { scoringConfig: input.scoringConfig }),
  });

  const partialContentResponses = input.crawl.pages.filter((page) => page.status === 206);
  const nonDocumentResponses = input.crawl.pages.filter(
    (page) => page.status !== null && [204, 205, 304].includes(page.status),
  );
  // A completed HTTP exchange is not necessarily a usable page document.
  // Redirect statuses without a followed Location and successful non-HTML
  // responses cannot contribute page-level SEO evidence.
  const unusableDocumentResponses = input.crawl.pages.filter((page) => {
    if (!isPageCandidate(page.requestedUrl, page.contentType)) return false;
    if (page.status === null || [204, 205, 206, 304].includes(page.status)) return false;
    const isUnfollowedRedirect = page.status >= 300 && page.status < 400;
    const mediaType = (page.contentType ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
    const isHtml = mediaType === 'text/html' || mediaType === 'application/xhtml+xml';
    const isSuccessfulNonHtml = page.status >= 200 && page.status < 300 && !isHtml;
    return isUnfollowedRedirect || isSuccessfulNonHtml;
  });
  const crawlFailures = input.crawl.pages.flatMap((page) =>
    page.error !== null || (page.status !== null && page.status >= 400)
      ? [
          {
            requestedUrl: page.requestedUrl,
            finalUrl: page.finalUrl,
            status: page.status,
            error: page.error,
          },
        ]
      : [],
  );
  const skippedUrls = input.crawl.queue
    .filter((item) => item.status === 'skipped')
    .map((item) => ({
      url: item.url,
      depth: item.depth,
      sources: item.sources,
      reason: item.skipReason ?? 'Skipped during crawl',
    }));
  const crawlChecks: CheckResult[] = [];
  const enabledChecks = input.checkOptions?.enabledChecks
    ? new Set(input.checkOptions.enabledChecks)
    : null;
  const disabledChecks = new Set(input.checkOptions?.disabledChecks ?? []);
  const addCrawlCheck = (check: CheckResult) => {
    if (enabledChecks !== null && !enabledChecks.has(check.check)) return;
    if (!disabledChecks.has(check.check)) crawlChecks.push(check);
  };

  // Every attempted URL contributes an explicit HTTP availability result.
  // This keeps a healthy crawl from leaving the 15% module as N/A / 0 of 0.
  const attemptedUrlCount = input.crawl.pages.length;
  const isHttpAvailabilityFailure = (page: (typeof input.crawl.pages)[number]) =>
    page.error !== null ||
    (page.status !== null &&
      (page.status < 200 ||
        page.status >= 400 ||
        (page.status >= 300 && page.status < 400) ||
        [204, 205, 206, 304].includes(page.status)));
  const httpAvailabilityFailureCount = input.crawl.pages.filter(isHttpAvailabilityFailure).length;
  const httpAvailabilityFailureRatio =
    attemptedUrlCount > 0 ? httpAvailabilityFailureCount / attemptedUrlCount : 0;

  for (const page of input.crawl.pages) {
    const status = page.status;
    const failed = isHttpAvailabilityFailure(page);
    const checkStatus: CheckResult['status'] = failed
      ? 'failed'
      : status === null
        ? 'insufficient_data'
        : 'passed';
    const isServerOrRequestFailure = page.error !== null || (status !== null && status >= 400);
    const isIncompleteResponse =
      status !== null &&
      (status < 200 || (status >= 300 && status < 400) || [204, 205, 206, 304].includes(status));

    addCrawlCheck({
      check: 'crawl_http_status_availability',
      category: 'http & status codes',
      scope: 'page',
      severity: isServerOrRequestFailure ? 'error' : isIncompleteResponse ? 'warning' : 'notice',
      status: checkStatus,
      url: page.requestedUrl,
      message: page.error
        ? 'Не вдалося отримати HTTP-відповідь сторінки'
        : status === null
          ? 'HTTP-статус сторінки не вдалося визначити'
          : status >= 400
            ? `Сторінка повертає HTTP ${status}`
            : isIncompleteResponse
              ? `HTTP ${status}: відповідь не є повним успішним документом сторінки`
              : `HTTP ${status}: сервер успішно відповів`,
      recommendation: failed
        ? page.error
          ? 'Перевірте DNS, TLS, мережеву доступність і стабільність сервера для цього URL.'
          : status !== null && status >= 400
            ? 'Відновіть сторінку або налаштуйте коректну постійну переадресацію, якщо URL змінився.'
            : 'Переконайтеся, що URL повертає повну відповідь сторінки; усуньте некоректний 3xx без переходу або статус без повного представлення.'
        : null,
      evidence: {
        status,
        finalUrl: page.finalUrl,
        redirectCount: page.redirectChain.length,
        contentType: page.contentType,
        error: page.error,
        skipReason: page.skipReason,
        attemptedUrlCount,
        failureCount: httpAvailabilityFailureCount,
        failureRatio: httpAvailabilityFailureRatio,
        rootCauseId:
          status !== null && status >= 400
            ? `http-target:${normalizeUrl(page.finalUrl ?? page.requestedUrl)}`
            : page.error !== null
              ? `fetch-target:${normalizeUrl(page.finalUrl ?? page.requestedUrl)}`
              : null,
      },
      ruleVersion: '1.0',
    });
  }

  if (partialContentResponses.length > 0) {
    addCrawlCheck({
      check: 'crawl_partial_content_responses',
      category: 'crawl',
      scope: 'site',
      severity: 'warning',
      status: 'failed',
      url: input.crawl.startUrl,
      message: 'Частина URL повертає HTTP 206 Partial Content замість повної відповіді',
      recommendation:
        'Перевірте серверну конфігурацію: звичайний GET без Range має повертати повне представлення сторінки. Часткові відповіді не аналізуються як повноцінні HTML-сторінки.',
      evidence: {
        responseCount: partialContentResponses.length,
        urls: partialContentResponses.map((page) => ({
          requestedUrl: page.requestedUrl,
          finalUrl: page.finalUrl,
        })),
      },
      ruleVersion: '1.0',
    });
  }

  if (nonDocumentResponses.length > 0) {
    addCrawlCheck({
      check: 'crawl_non_document_responses',
      category: 'crawl',
      scope: 'site',
      severity: 'warning',
      status: 'failed',
      url: input.crawl.startUrl,
      message: 'Частина URL не повертає повний документ для аналізу',
      recommendation:
        'Переконайтеся, що сторінки повертають повне HTML-представлення. HTTP 204/205 не містять вмісту, а HTTP 304 без умовного кеш-запиту не надає документ для аналізу.',
      evidence: {
        responseCount: nonDocumentResponses.length,
        urls: nonDocumentResponses.map((page) => ({
          requestedUrl: page.requestedUrl,
          finalUrl: page.finalUrl,
          status: page.status,
        })),
      },
      ruleVersion: '1.0',
    });
  }

  if (unusableDocumentResponses.length > 0) {
    addCrawlCheck({
      check: 'crawl_unusable_document_responses',
      category: 'crawl',
      scope: 'site',
      severity: 'warning',
      status: 'failed',
      url: input.crawl.startUrl,
      message: 'Частина успішних HTTP-відповідей не містить документа, придатного для SEO-аналізу',
      recommendation:
        'Перевірте 3xx-відповіді без коректного Location та переконайтеся, що URL сторінок повертають HTML, а не файли чи інші типи ресурсів.',
      evidence: {
        responseCount: unusableDocumentResponses.length,
        urls: unusableDocumentResponses.map((page) => ({
          requestedUrl: page.requestedUrl,
          finalUrl: page.finalUrl,
          status: page.status,
          contentType: page.contentType,
        })),
      },
      ruleVersion: '1.0',
    });
  }

  if (crawlFailures.length > 0) {
    addCrawlCheck({
      check: 'crawl_page_errors',
      category: 'crawl',
      scope: 'site',
      severity: 'error',
      status: 'failed',
      url: input.crawl.startUrl,
      message: 'Під час обходу не вдалося отримати успішну відповідь для частини сторінок',
      recommendation:
        'Перевірте HTTP-статуси та помилки завантаження в деталях; виправте недоступні сторінки або вилучіть неактуальні URL.',
      evidence: { failureCount: crawlFailures.length, failures: crawlFailures },
      ruleVersion: '1.0',
    });
  }

  if (input.crawl.crawlBlockedReason) {
    addCrawlCheck({
      check: 'crawl_blocked',
      category: 'crawl',
      scope: 'site',
      severity: 'error',
      status: 'failed',
      url: input.crawl.startUrl,
      message: 'Обхід сайту повністю або частково заблоковано',
      recommendation:
        'Перевірте доступність robots.txt і правила обходу; переконайтеся, що аудит має дозвіл сканувати потрібні сторінки.',
      evidence: { reason: input.crawl.crawlBlockedReason },
      ruleVersion: '1.0',
    });
  }

  const startOrigin = new URL(input.crawl.startUrl).origin;
  const robotsPolicies = new Map(Object.entries(input.crawl.robotsByOrigin ?? {}));
  if (!robotsPolicies.has(startOrigin)) robotsPolicies.set(startOrigin, input.crawl.robots);

  // robots.txt is an access policy, not an indexation directive. A missing
  // file means no declared restrictions; an unreachable/forbidden policy does
  // not prove that pages are indexable.
  for (const [origin, policy] of robotsPolicies) {
    const affectedUrlCount = input.crawl.queue.filter(
      (item) => new URL(item.url).origin === origin,
    ).length;
    const affectedRatio =
      input.crawl.queue.length > 0
        ? affectedUrlCount / input.crawl.queue.length
        : origin === startOrigin
          ? 1
          : 0;
    const policyStatus: CheckResult['status'] =
      policy.status === 'available' || policy.status === 'not_found'
        ? 'passed'
        : policy.status === 'unavailable' || policy.status === 'forbidden'
          ? 'failed'
          : 'insufficient_data';
    addCrawlCheck({
      check: 'robots_txt_access',
      category: 'crawlability',
      scope: 'site',
      severity:
        policy.status === 'forbidden'
          ? 'error'
          : policy.status === 'unavailable'
            ? 'warning'
            : 'notice',
      status: policyStatus,
      url: policy.url,
      message:
        policy.status === 'available'
          ? 'robots.txt доступний, правила обходу можна перевірити'
          : policy.status === 'not_found'
            ? 'robots.txt не знайдено; відсутність файла сама по собі не забороняє обхід'
            : policy.status === 'forbidden'
              ? 'Доступ до robots.txt заборонено HTTP 401/403'
              : policy.status === 'unavailable'
                ? `robots.txt повернув HTTP ${policy.httpStatus ?? 'невідомий статус'}; правила не вдалося прочитати`
                : 'Не вдалося перевірити robots.txt через мережеву або серверну помилку',
      recommendation:
        policy.status === 'forbidden'
          ? 'Відкрийте robots.txt для читання пошуковими роботами або перевірте, чи захист авторизацією встановлено навмисно.'
          : policy.status === 'unavailable'
            ? 'Налаштуйте robots.txt так, щоб він повертав коректну відповідь 200 або 404 без помилок доступу.'
            : policy.status === 'unreachable'
              ? 'Відновіть доступність robots.txt і повторіть аудит; правила обходу поки неможливо підтвердити.'
              : null,
      evidence: {
        status: policy.status,
        httpStatus: policy.httpStatus,
        finalUrl: policy.finalUrl,
        failureReason: policy.failureReason,
        affectedUrlCount,
        affectedRatio,
      },
      ruleVersion: '1.0',
    });

    if (policy.status === 'not_found') {
      addCrawlCheck({
        check: 'robots_txt_missing_recommendation',
        category: 'crawlability',
        scope: 'site',
        severity: 'recommendation',
        status: 'failed',
        url: policy.url ?? `${origin}/robots.txt`,
        message: 'robots.txt не знайдено',
        recommendation:
          'За потреби опублікуйте robots.txt із правилами обходу та посиланням на sitemap.xml. Відсутність файла сама по собі не блокує індексацію.',
        evidence: { status: policy.status, affectedUrlCount },
        ruleVersion: '1.0',
      });
    }
  }

  // Evaluate every discovered URL, including robots-blocked queue entries that
  // were intentionally never fetched and therefore have no CrawledPageResult.
  for (const item of input.crawl.queue) {
    const origin = new URL(item.url).origin;
    const policy = robotsPolicies.get(origin);
    const decision =
      policy?.status === 'available' && policy.parsed
        ? evaluateRobotsAccess(policy.parsed, item.url, input.crawl.userAgent)
        : null;
    const accessStatus: CheckResult['status'] = decision
      ? decision.allowed
        ? 'passed'
        : 'failed'
      : policy?.status === 'not_found'
        ? 'passed'
        : 'insufficient_data';
    addCrawlCheck({
      check: 'robots_page_access',
      category: 'crawlability',
      scope: 'page',
      severity: decision && !decision.allowed ? 'warning' : 'notice',
      status: accessStatus,
      url: item.url,
      message: decision
        ? decision.allowed
          ? 'robots.txt дозволяє обхід URL'
          : 'URL заборонено правилом robots.txt'
        : policy?.status === 'not_found'
          ? 'robots.txt відсутній: обмеження обходу не задані'
          : 'Не вдалося підтвердити правило robots.txt для URL',
      recommendation:
        decision && !decision.allowed
          ? 'Перевірте правило robots.txt. Якщо URL має бути доступним для обходу, змініть відповідне правило.'
          : accessStatus === 'insufficient_data'
            ? 'Повторіть перевірку після відновлення доступності robots.txt для цього origin.'
            : null,
      evidence: {
        robotsUrl: policy?.url ?? null,
        robotsStatus: policy?.status ?? 'unknown',
        allowed: decision?.allowed ?? null,
        matchedRule: decision?.matchedRule ?? null,
        matchedAgent: decision?.matchedAgent ?? null,
        queueStatus: item.status,
        skipReason: item.skipReason ?? null,
      },
      ruleVersion: '1.0',
    });
  }

  for (const page of input.crawl.pages) {
    const mediaType = (page.contentType ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
    const isHtml = mediaType === 'text/html' || mediaType === 'application/xhtml+xml';
    const hasHeaderDirective = page.xRobotsTag !== null && page.xRobotsTag !== undefined;
    if (!isHtml && !hasHeaderDirective) continue;

    const metaNoindex = hasNoIndexDirective(page.parsed?.metaRobots);
    const headerNoindex = hasNoIndexDirective(page.xRobotsTag);
    const noindex = metaNoindex || headerNoindex;
    const metadataAvailable =
      page.parsed !== null && !page.parsed.semanticStructure.metadataTraversalTruncated;
    const directiveStatus: CheckResult['status'] = noindex
      ? 'failed'
      : isHtml
        ? metadataAvailable
          ? 'passed'
          : 'insufficient_data'
        : 'passed';
    addCrawlCheck({
      check: 'page_indexability_directives',
      category: 'crawlability',
      scope: 'page',
      severity: 'warning',
      status: directiveStatus,
      url: page.requestedUrl,
      message: noindex
        ? 'Сторінка містить директиву noindex або none'
        : directiveStatus === 'insufficient_data'
          ? 'Не вдалося повністю перевірити meta robots сторінки'
          : 'Директиву noindex або none не виявлено',
      recommendation: noindex
        ? 'Переконайтеся, що сторінка справді має бути виключена з індексу. Якщо ні — приберіть noindex/none з meta robots або X-Robots-Tag.'
        : directiveStatus === 'insufficient_data'
          ? 'Повторіть перевірку після усунення обмежень витягування HTML.'
          : null,
      evidence: {
        metaRobots: page.parsed?.metaRobots ?? null,
        xRobotsTag: page.xRobotsTag ?? null,
        noindexInMeta: metaNoindex,
        noindexInHeader: headerNoindex,
        metadataAvailable,
      },
      ruleVersion: '1.0',
    });
  }

  const overflowInternalLinkCount = input.crawl.queueSnapshot.overflowInternalLinkCount ?? 0;
  const overflowInternalLinkSamples = input.crawl.queueSnapshot.overflowInternalLinkSamples ?? [];
  // Analysis can be called independently of the durable finalizer. Treat any
  // non-terminal queue item as incomplete so partial snapshots never produce
  // a misleading "complete" sitemap coverage or cross-page comparison result.
  const pendingQueueCount = input.crawl.queue.filter(
    (item) =>
      item.status === 'discovered' || item.status === 'queued' || item.status === 'processing',
  ).length;
  const crawlIncomplete =
    pendingQueueCount > 0 ||
    crawlFailures.length > 0 ||
    partialContentResponses.length > 0 ||
    nonDocumentResponses.length > 0 ||
    unusableDocumentResponses.length > 0 ||
    skippedUrls.length > 0 ||
    overflowInternalLinkCount > 0 ||
    input.crawl.crawlBlockedReason !== null ||
    Boolean(input.crawl.sitemap?.truncated) ||
    Boolean(input.crawl.sitemap?.failures.some((failure) => failure.code !== 'outside_scope')) ||
    Boolean(input.crawl.auditScope) ||
    pages.some((page) => page.page.diagnostics.metadataTraversalTruncated);

  const addCrossPageDuplicateCheck = (
    check: 'duplicate_title_across_pages' | 'duplicate_meta_description_across_pages',
    field: 'title' | 'metaDescription',
    label: string,
  ) => {
    const groups = new Map<string, string[]>();
    for (const page of pages) {
      const value = page.page[field]?.trim().replace(/\s+/g, ' ') ?? '';
      if (!value) continue;
      const key = value.toLocaleLowerCase();
      const urls = groups.get(key) ?? [];
      urls.push(page.url);
      groups.set(key, urls);
    }
    const duplicates = [...groups.entries()]
      .filter(([, urls]) => urls.length > 1)
      .map(([normalizedValue, urls]) => ({ normalizedValue, urls }));
    const status =
      duplicates.length > 0 ? 'failed' : crawlIncomplete ? 'insufficient_data' : 'passed';
    addCrawlCheck({
      check,
      category: 'metadata',
      scope: 'site',
      severity: 'warning',
      status,
      url: input.crawl.startUrl,
      message:
        duplicates.length > 0
          ? `Виявлено повтори ${label} на різних сторінках`
          : status === 'insufficient_data'
            ? `Недостатньо даних для повної перевірки повторів ${label}`
            : `Повторів ${label} між перевіреними сторінками не виявлено`,
      recommendation:
        duplicates.length > 0
          ? `Зробіть ${label} унікальним для кожної сторінки, зберігаючи точну відповідність її вмісту та пошуковому наміру.`
          : status === 'insufficient_data'
            ? 'Повторіть аудит після перевірки пропущених URL, помилок обходу та обмежень витягування метаданих.'
            : null,
      evidence: {
        duplicateGroups: duplicates.length,
        affectedPageCount: new Set(duplicates.flatMap((group) => group.urls)).size,
        groups: duplicates,
        analyzedPageCount: pages.length,
        crawlComplete: !crawlIncomplete,
      },
      ruleVersion: '1.0',
    });
  };
  addCrossPageDuplicateCheck('duplicate_title_across_pages', 'title', 'Title');
  addCrossPageDuplicateCheck(
    'duplicate_meta_description_across_pages',
    'metaDescription',
    'meta description',
  );

  // Verify hreflang reciprocity only against pages already fetched in this crawl.
  // Missing/unfetched targets are unknown evidence, never assumed to be broken.
  const normalizeHreflangUrl = (value: string): string | null => {
    try {
      return normalizeUrl(value);
    } catch {
      return null;
    }
  };
  const crawledHreflangPages = input.crawl.pages.flatMap((page) =>
    page.parsed
      ? [
          {
            requestedUrl: page.requestedUrl,
            finalUrl: page.finalUrl,
            parsed: page.parsed,
            aliases: new Set(
              [
                normalizeHreflangUrl(page.requestedUrl),
                normalizeHreflangUrl(page.finalUrl ?? page.requestedUrl),
                normalizeHreflangUrl(page.parsed.sourceUrl),
              ].filter((value): value is string => value !== null),
            ),
          },
        ]
      : [],
  );
  const hreflangPageByUrl = new Map<string, (typeof crawledHreflangPages)[number]>();
  for (const page of crawledHreflangPages) {
    for (const alias of page.aliases) hreflangPageByUrl.set(alias, page);
  }
  // x-default is a special destination label, not a language code. When a
  // page is itself declared as an x-default destination, its reverse link may
  // therefore use x-default instead of the document's language code.
  const xDefaultTargetUrls = new Set(
    crawledHreflangPages.flatMap((page) =>
      page.parsed.hreflang.flatMap((entry) => {
        if (entry.lang.trim().toLowerCase() !== 'x-default' || !entry.resolvedUrl) return [];
        const normalized = normalizeHreflangUrl(entry.resolvedUrl);
        return normalized ? [normalized] : [];
      }),
    ),
  );
  const hreflangReciprocityIssues: Array<{
    sourceUrl: string;
    targetUrl: string;
    targetLanguage: string;
    expectedSourceLanguage: string | null;
    actualReverseLanguages?: string[];
    sourceHtmlLang?: string | null;
    sourceSelfHreflangLanguage?: string | null;
    reason: 'missing_reverse_reference' | 'reverse_language_mismatch';
  }> = [];
  const hreflangReciprocityUnknown: Array<{
    sourceUrl: string;
    targetUrl: string;
    targetLanguage: string;
    reason: 'target_not_crawled' | 'target_not_parsed' | 'source_language_unavailable';
  }> = [];
  let hreflangPairCount = 0;

  for (const source of crawledHreflangPages) {
    const sourceUrl =
      normalizeHreflangUrl(source.requestedUrl) ?? normalizeHreflangUrl(source.parsed.sourceUrl);
    if (!sourceUrl) continue;
    const selfLanguageCandidates = source.parsed.hreflang
      .flatMap((entry) => {
        if (!entry.resolvedUrl || entry.lang.trim().toLowerCase() === 'x-default') return [];
        const targetUrl = normalizeHreflangUrl(entry.resolvedUrl);
        return targetUrl && source.aliases.has(targetUrl)
          ? [entry.lang.trim().toLowerCase().split('-')[0] ?? '']
          : [];
      })
      .filter(Boolean);
    const uniqueSelfLanguages = [...new Set(selfLanguageCandidates)];
    const sourceSelfHreflangLanguage =
      uniqueSelfLanguages.length === 1 ? uniqueSelfLanguages[0]! : null;
    const sourceHtmlLang = source.parsed.htmlLang?.trim().toLowerCase().split('-')[0] ?? null;
    const sourceLanguage = sourceSelfHreflangLanguage ?? sourceHtmlLang;
    for (const declaration of source.parsed.hreflang) {
      const targetUrl = declaration.resolvedUrl
        ? normalizeHreflangUrl(declaration.resolvedUrl)
        : null;
      if (!targetUrl || source.aliases.has(targetUrl)) continue;
      hreflangPairCount += 1;
      const target = hreflangPageByUrl.get(targetUrl);
      if (!target) {
        const attemptedTarget = input.crawl.pages.find(
          (page) =>
            normalizeHreflangUrl(page.requestedUrl) === targetUrl ||
            normalizeHreflangUrl(page.finalUrl ?? '') === targetUrl,
        );
        hreflangReciprocityUnknown.push({
          sourceUrl,
          targetUrl,
          targetLanguage: declaration.lang,
          reason: attemptedTarget ? 'target_not_parsed' : 'target_not_crawled',
        });
        continue;
      }

      const reverseReferences = target.parsed.hreflang.filter(
        (entry) =>
          entry.resolvedUrl !== null &&
          [...source.aliases].includes(normalizeHreflangUrl(entry.resolvedUrl) ?? ''),
      );
      if (reverseReferences.length === 0) {
        hreflangReciprocityIssues.push({
          sourceUrl,
          targetUrl,
          targetLanguage: declaration.lang,
          expectedSourceLanguage: sourceLanguage,
          actualReverseLanguages: [],
          sourceHtmlLang,
          sourceSelfHreflangLanguage,
          reason: 'missing_reverse_reference',
        });
        continue;
      }
      if (sourceLanguage) {
        const expected = reverseReferences.some((entry) => {
          const reverseLanguage = entry.lang.trim().toLowerCase();
          if (reverseLanguage.split('-')[0] === sourceLanguage) return true;
          if (reverseLanguage !== 'x-default' || !entry.resolvedUrl) return false;
          const reverseUrl = normalizeHreflangUrl(entry.resolvedUrl);
          return (
            reverseUrl !== null &&
            xDefaultTargetUrls.has(reverseUrl) &&
            source.aliases.has(reverseUrl)
          );
        });
        if (!expected) {
          hreflangReciprocityIssues.push({
            sourceUrl,
            targetUrl,
            targetLanguage: declaration.lang,
            expectedSourceLanguage: sourceLanguage,
            actualReverseLanguages: reverseReferences.map((entry) =>
              entry.lang.trim().toLowerCase(),
            ),
            sourceHtmlLang,
            sourceSelfHreflangLanguage,
            reason: 'reverse_language_mismatch',
          });
        }
      } else {
        hreflangReciprocityUnknown.push({
          sourceUrl,
          targetUrl,
          targetLanguage: declaration.lang,
          reason: 'source_language_unavailable',
        });
      }
    }
  }

  if (hreflangPairCount > 0) {
    const reciprocityStatus: CheckResult['status'] =
      hreflangReciprocityIssues.length > 0
        ? 'failed'
        : hreflangReciprocityUnknown.length > 0
          ? 'insufficient_data'
          : 'passed';
    addCrawlCheck({
      check: 'hreflang_reciprocity',
      category: 'internationalization',
      scope: 'site',
      severity: 'warning',
      status: reciprocityStatus,
      url: input.crawl.startUrl,
      message:
        hreflangReciprocityIssues.length > 0
          ? (() => {
              const issue = hreflangReciprocityIssues[0]!;
              const actual = issue.actualReverseLanguages?.length
                ? issue.actualReverseLanguages.map((language) => `"${language}"`).join(', ')
                : 'зворотну декларацію не знайдено';
              return `Некоректна взаємність hreflang: ${issue.sourceUrl} → ${issue.targetUrl}; очікується "${issue.expectedSourceLanguage ?? 'невідома'}", фактично: ${actual}`;
            })()
          : reciprocityStatus === 'insufficient_data'
            ? 'Недостатньо завантажених сторінок для повної перевірки взаємності hreflang'
            : 'Взаємні hreflang-посилання між перевіреними сторінками узгоджені',
      recommendation:
        hreflangReciprocityIssues.length > 0
          ? 'Додайте на кожну цільову мовну сторінку зворотне hreflang-посилання на вихідну сторінку з мовним кодом, що відповідає мові вихідного документа.'
          : reciprocityStatus === 'insufficient_data'
            ? 'Перевірте незавантажені або недоступні URL окремо. Висновок про відсутність зворотного посилання можна робити лише після отримання HTML цільової сторінки.'
            : null,
      evidence: {
        declaredAlternateCount: hreflangPairCount,
        checkedPageCount: crawledHreflangPages.length,
        issueCount: hreflangReciprocityIssues.length,
        issues: hreflangReciprocityIssues,
        unknownCount: hreflangReciprocityUnknown.length,
        unknownTargets: hreflangReciprocityUnknown,
        languageComparison: 'primary-language-subtag',
        additionalFetches: 0,
      },
      ruleVersion: '1.0',
    });
  }
  if (skippedUrls.length > 0 || overflowInternalLinkCount > 0) {
    addCrawlCheck({
      check: 'crawl_skipped_urls',
      category: 'crawl',
      scope: 'site',
      severity: 'warning',
      status: 'failed',
      url: input.crawl.startUrl,
      message: 'Обмеження обходу або правила доступу вплинули на повноту перевірки URL',
      recommendation:
        'Перегляньте окремо пропущені URL у черзі та приклади спроб додавання внутрішніх посилань, відхилених обмеженнями обходу. За потреби перевірте robots.txt або налаштуйте ліміти глибини й кількості сторінок. Лічильник входжень посилань не є кількістю унікальних URL.',
      evidence: {
        skippedCount: skippedUrls.length,
        skippedUrls,
        overflowInternalLinkCount,
        overflowInternalLinkSamples,
      },
      ruleVersion: '1.0',
    });
  }

  // Analyze observed internal links against crawl facts. Never refetch a target here:
  // the crawler has already checked robots before queue admission and retained the
  // source page's link observations even when the target was not queued.
  const queueByUrl = new Map(input.crawl.queue.map((item) => [item.url, item]));
  const pageByRequestedUrl = new Map(input.crawl.pages.map((page) => [page.requestedUrl, page]));
  const linkObservations = new Map<
    string,
    {
      sourceUrl: string;
      targetUrl: string;
      anchorTexts: string[];
      occurrences: number;
      nofollowOnly: boolean;
    }
  >();
  const hasNofollow = (value: string | null | undefined) =>
    (value ?? '')
      .split(/[,\s:;]+/)
      .some((part) => ['nofollow', 'none'].includes(part.toLowerCase()));
  for (const source of input.crawl.pages) {
    if (!source.parsed) continue;
    for (const link of source.parsed.links) {
      if (
        !link.isInternal ||
        !link.resolvedUrl ||
        (link.linkKind !== 'anchor' && link.linkKind !== 'area')
      )
        continue;
      let targetUrl: string;
      try {
        targetUrl = normalizeUrl(link.resolvedUrl);
      } catch {
        continue;
      }
      const key = JSON.stringify([source.requestedUrl, targetUrl]);
      const existing = linkObservations.get(key);
      const anchor = link.text.trim().replace(/\s+/g, ' ').slice(0, 300);
      const linkIsNofollow = link.rel.includes('nofollow');
      if (existing) {
        existing.occurrences += 1;
        existing.nofollowOnly &&= linkIsNofollow;
        if (anchor && !existing.anchorTexts.includes(anchor) && existing.anchorTexts.length < 5)
          existing.anchorTexts.push(anchor);
      } else {
        linkObservations.set(key, {
          sourceUrl: source.requestedUrl,
          targetUrl,
          anchorTexts: anchor ? [anchor] : [],
          occurrences: 1,
          nofollowOnly: linkIsNofollow,
        });
      }
    }
  }
  for (const observation of linkObservations.values()) {
    const target = pageByRequestedUrl.get(observation.targetUrl);
    const queueItem = queueByUrl.get(observation.targetUrl);
    const targetOrigin = new URL(observation.targetUrl).origin;
    const targetRobots =
      input.crawl.robotsByOrigin?.[targetOrigin] ??
      (targetOrigin === new URL(input.crawl.startUrl).origin ? input.crawl.robots : undefined);
    const robotsDecision =
      targetRobots?.status === 'available' && targetRobots.parsed
        ? evaluateRobotsAccess(targetRobots.parsed, observation.targetUrl, input.crawl.userAgent)
        : null;
    const evidence = {
      ...observation,
      targetStatus: target?.status ?? null,
      targetError: target?.error ?? null,
      finalUrl: target?.finalUrl ?? null,
      redirectChain: target?.redirectChain ?? [],
      queueStatus: queueItem?.status ?? null,
      skipReason: queueItem?.skipReason ?? null,
      robotsStatus: targetRobots?.status ?? 'unknown',
      robotsAllowed: robotsDecision?.allowed ?? null,
      robotsMatchedRule: robotsDecision?.matchedRule ?? null,
      rootCauseId:
        target?.error !== null && target?.error !== undefined
          ? `fetch-target:${normalizeUrl(target.finalUrl ?? observation.targetUrl)}`
          : target && target.status !== null && target.status >= 400
            ? `http-target:${normalizeUrl(target.finalUrl ?? observation.targetUrl)}`
            : null,
    };
    const push = (
      check: string,
      severity: CheckResult['severity'],
      status: CheckResult['status'],
      message: string,
      recommendation: string,
    ) =>
      addCrawlCheck({
        check,
        category: 'internal links',
        scope: 'link',
        severity,
        status,
        url: observation.targetUrl,
        message,
        recommendation,
        evidence,
        ruleVersion: '1.0',
      });

    if (
      targetRobots?.status === 'forbidden' ||
      (robotsDecision !== null && !robotsDecision.allowed)
    ) {
      push(
        'internal_link_target_blocked',
        'warning',
        'failed',
        'Внутрішнє посилання веде на URL, заблокований політикою доступу robots.txt',
        'Перевірте правило robots.txt. Не відкривайте URL для обходу всупереч політиці сайту.',
      );
    } else if (targetRobots?.status === 'unreachable') {
      push(
        'internal_link_target_unverified',
        'notice',
        'insufficient_data',
        'Не вдалося перевірити дозвіл robots.txt для цільового URL',
        'Політика robots.txt недоступна або не відповідає. Ціль не завантажувалася; повторіть перевірку, коли файл стане доступним.',
      );
    } else if (
      target &&
      (target.error !== null || (target.status !== null && target.status >= 400))
    ) {
      push(
        'internal_link_broken',
        'error',
        'failed',
        'Внутрішнє посилання веде на сторінку з HTTP-помилкою або помилкою завантаження',
        'Виправте цільове посилання, відновіть сторінку або налаштуйте коректне перенаправлення.',
      );
    } else if (target && target.status !== null && [204, 205, 304].includes(target.status)) {
      push(
        'internal_link_target_status',
        'warning',
        'failed',
        `Внутрішнє посилання повертає HTTP ${target.status} без повного документа сторінки`,
        'Переконайтеся, що URL сторінки повертає повний HTML-документ. HTTP 204/205 не містять представлення, а HTTP 304 без умовного запиту не надає вмісту для аналізу.',
      );
    } else if (
      target &&
      target.status !== null &&
      (target.redirectChain.length > 0 ||
        (target.finalUrl !== null && target.finalUrl !== observation.targetUrl))
    ) {
      push(
        'internal_link_redirect',
        'warning',
        'failed',
        'Внутрішнє посилання веде через перенаправлення',
        'Оновіть внутрішнє посилання на кінцеву URL-адресу, щоб уникнути зайвого переходу.',
      );
    } else if (target && target.status !== null && target.status >= 300 && target.status < 400) {
      push(
        'internal_link_redirect',
        'warning',
        'failed',
        'Внутрішнє посилання повертає HTTP 3xx, але кінцеву адресу перенаправлення не вдалося підтвердити',
        'Перевірте конфігурацію перенаправлення: додайте коректний Location або замініть посилання на кінцеву URL-адресу.',
      );
    } else if (target?.status === 206) {
      push(
        'internal_link_target_status',
        'warning',
        'failed',
        'Внутрішнє посилання повертає HTTP 206 Partial Content замість повної сторінки',
        'Перевірте конфігурацію сервера та переконайтеся, що URL без заголовка Range повертає повну сторінку зі статусом HTTP 200.',
      );
    } else if (target && target.status !== null && target.status >= 200 && target.status < 300) {
      push(
        'internal_link_target_status',
        'notice',
        'passed',
        'Внутрішнє посилання веде на доступну сторінку без перенаправлення',
        'Посилання не потребує виправлення.',
      );
    } else {
      const sourcePage = pageByRequestedUrl.get(observation.sourceUrl);
      const sourceNofollow =
        hasNofollow(sourcePage?.parsed?.metaRobots) || hasNofollow(sourcePage?.xRobotsTag);
      const reason = observation.nofollowOnly
        ? 'Посилання має rel="nofollow": ціль збережено в аналізі посилань, але не додано до черги обходу.'
        : sourceNofollow
          ? 'Посилання розміщене на сторінці з nofollow: її вихідні посилання не розширюють обхід.'
          : (queueItem?.skipReason ??
            (queueItem?.status === 'processing'
              ? 'Ціль ще обробляється.'
              : 'Ціль не була перевірена в межах цього обходу.'));
      push(
        'internal_link_not_crawled',
        'notice',
        'insufficient_data',
        'Не вдалося перевірити ціль внутрішнього посилання',
        reason,
      );
    }
  }

  if (input.crawl.sitemap && !input.crawl.templateAudit) {
    // Template Deep Audit deliberately does not expand internal links, so its
    // bounded representative queue cannot support a site-wide sitemap coverage
    // claim. The sitemap inventory is reported separately in template metadata.
    const normalizeCoverageUrl = (value: string): string | null => {
      try {
        return normalizeUrl(value);
      } catch {
        return null;
      }
    };
    const observedContentTypes = new Map<string, string>();
    for (const page of input.crawl.pages) {
      if (!page.contentType) continue;
      const requestedUrl = normalizeCoverageUrl(page.requestedUrl);
      if (requestedUrl) observedContentTypes.set(requestedUrl, page.contentType);
      const finalUrl = page.finalUrl ? normalizeCoverageUrl(page.finalUrl) : null;
      if (finalUrl) observedContentTypes.set(finalUrl, page.contentType);
    }
    const isPageUrl = (url: string): boolean => {
      const normalized = normalizeCoverageUrl(url);
      return normalized !== null && isPageCandidate(url, observedContentTypes.get(normalized));
    };
    // Sitemap coverage is a page-level metric: use observed Content-Type
    // whenever a URL was fetched, and only fall back to extensions for
    // inventory URLs without a response observation.
    const sitemapUrls = new Set(
      input.crawl.sitemap.entries
        .filter((entry) => isPageUrl(entry.loc))
        .map((entry) => normalizeCoverageUrl(entry.loc))
        .filter((url): url is string => url !== null),
    );
    const discoveredUrls = new Set(
      input.crawl.queue
        .filter((item) => isPageUrl(item.url))
        .map((item) => normalizeCoverageUrl(item.url))
        .filter((url): url is string => url !== null),
    );
    const missingUrls = [...discoveredUrls].filter((url) => !sitemapUrls.has(url)).sort();
    const missingRatio = discoveredUrls.size > 0 ? missingUrls.length / discoveredUrls.size : 0;
    const coverageComplete = !crawlIncomplete;
    const coverageStatus: CheckResult['status'] =
      missingUrls.length > 0
        ? 'failed'
        : coverageComplete && discoveredUrls.size > 0
          ? 'passed'
          : 'insufficient_data';
    addCrawlCheck({
      check: 'sitemap_discovered_url_coverage',
      category: 'sitemap',
      scope: 'site',
      severity: 'notice',
      status: coverageStatus,
      url: input.crawl.startUrl,
      message:
        missingUrls.length > 0
          ? `${missingUrls.length} із ${discoveredUrls.size} виявлених URL (${(missingRatio * 100).toFixed(1)}%) відсутні в sitemap`
          : coverageStatus === 'insufficient_data'
            ? 'Недостатньо даних для повної оцінки покриття sitemap'
            : 'Усі виявлені URL присутні в sitemap',
      recommendation:
        missingUrls.length > 0
          ? 'Додайте до sitemap важливі canonical URL, які мають індексуватися. Не додавайте URL із noindex, редиректами або забороною обходу.'
          : coverageStatus === 'insufficient_data'
            ? 'Повторіть аудит після усунення помилок обходу та обмежень збору URL.'
            : null,
      evidence: {
        discoveredUrlCount: discoveredUrls.size,
        inSitemapCount: discoveredUrls.size - missingUrls.length,
        missingFromSitemapCount: missingUrls.length,
        missingFromSitemapRatio: missingRatio,
        missingFromSitemapPercent: Number((missingRatio * 100).toFixed(1)),
        missingUrls: missingUrls.slice(0, 100),
        missingUrlsTruncated: missingUrls.length > 100,
        coverageComplete,
      },
      ruleVersion: '1.0',
    });
  }

  const sitemapChecks = input.crawl.sitemap
    ? runSitemapChecks(
        {
          siteUrl: input.crawl.startUrl,
          sitemap: {
            ...input.crawl.sitemap,
            documents: input.crawl.sitemap.documents.map((document) => ({
              url: document.url,
              finalUrl: document.finalUrl,
              redirectCount: document.redirectChain.length,
            })),
          },
          pages: input.crawl.pages.map((page) => {
            const parsed =
              page.parsed ?? (page.finalUrl ? (parsedByFinalUrl.get(page.finalUrl) ?? null) : null);
            return {
              requestedUrl: page.requestedUrl,
              finalUrl: page.finalUrl,
              status: page.status,
              redirectCount: page.redirectChain.length,
              error: page.error,
              canonical: parsed?.canonical ?? null,
              metaRobots: parsed?.metaRobots ?? null,
              xRobotsTag: page.xRobotsTag ?? null,
              metadataAvailable:
                parsed !== null && !parsed.semanticStructure.metadataTraversalTruncated,
            };
          }),
          skippedUrls: input.crawl.queue
            .filter((item) => item.status === 'skipped' && item.sources.includes('sitemap'))
            .map((item) => ({ url: item.url, reason: item.skipReason ?? 'Skipped during crawl' })),
        },
        input.checkOptions,
      )
    : [];

  const sitemapProfile = input.crawl.sitemap ? buildSitemapProfile(input.crawl.sitemap) : undefined;
  const relationshipChecks = analyzeUrlRelationships({
    startUrl: input.crawl.startUrl,
    pages: input.crawl.pages,
    sitemapEntries: input.crawl.sitemap?.entries ?? [],
  });
  relationshipChecks.forEach(addCrawlCheck);
  analyzeSeoRelationshipDependencies({
    startUrl: input.crawl.startUrl,
    pages: input.crawl.pages,
    sitemapEntries: input.crawl.sitemap?.entries ?? [],
    ...(input.crawl.sitemap
      ? {
          sitemapInventoryComplete:
            !input.crawl.sitemap.truncated && input.crawl.sitemap.failures.length === 0,
        }
      : {}),
    ...(input.crawl.robotsByOrigin ? { robotsByOrigin: input.crawl.robotsByOrigin } : {}),
    ...(input.crawl.userAgent ? { userAgent: input.crawl.userAgent } : {}),
  }).forEach(addCrawlCheck);
  if (sitemapChecks.length === 0 && crawlChecks.length === 0) {
    return sitemapProfile
      ? { ...base, report: { ...base.report, sitemapProfile }, ieaShadow }
      : { ...base, ieaShadow };
  }
  const checkResults = [...base.checkResults, ...crawlChecks, ...sitemapChecks];
  const queuedUrlsForScoring = new Set(
    input.crawl.queue.flatMap((item) => {
      try {
        return [normalizeUrl(item.url)];
      } catch {
        return [];
      }
    }),
  );
  const sitemapUrlsForScoring = new Set(
    (input.crawl.sitemap?.entries ?? []).flatMap((entry) => {
      try {
        return [normalizeUrl(entry.loc)];
      } catch {
        return [];
      }
    }),
  );
  const relationshipRootCauseIds = new Set(
    checkResults.flatMap((result) =>
      result.check.startsWith('seo_relationship_') &&
      typeof result.evidence.rootCauseId === 'string'
        ? [result.evidence.rootCauseId]
        : [],
    ),
  );
  const httpStatusScoringPages = input.crawl.pages.filter((page) => {
    if (page.status === null) return false;
    try {
      const normalizedUrl = normalizeUrl(page.requestedUrl);
      const rootCauseId = `http-target:${normalizeUrl(page.finalUrl ?? page.requestedUrl)}`;
      const status = page.status;
      const scoreEligibleStatus =
        (status >= 200 && status < 300 && ![204, 205, 206, 304].includes(status)) || status >= 400;
      return (
        scoreEligibleStatus &&
        !sitemapUrlsForScoring.has(normalizedUrl) &&
        !relationshipRootCauseIds.has(rootCauseId)
      );
    } catch {
      return false;
    }
  });
  const httpStatusFailureRatio =
    httpStatusScoringPages.length > 0
      ? httpStatusScoringPages.filter((page) => {
          const status = page.status;
          return (
            status !== null &&
            (status < 200 || status >= 300 || [204, 205, 206, 304].includes(status))
          );
        }).length / httpStatusScoringPages.length
      : 0;
  const healthScore = calculateHealthScore({
    totalPages: pages.length,
    ...(input.notApplicableModules === undefined
      ? {}
      : { notApplicableModules: input.notApplicableModules }),
    ...(input.scoringConfig === undefined ? {} : { config: input.scoringConfig }),
    results: checkResults.map((result) => {
      const classification = classifyCheckResult(result);
      const affectedUrls = extractAffectedSourceUrls(result);
      return {
        check: result.check,
        category: result.category,
        scope: result.scope,
        severity: result.severity,
        status: result.status,
        url: result.url,
        resultClass: classification.resultClass,
        scoringEligibility: classification.scoringEligibility,
        ...(typeof result.evidence.rootCauseId === 'string'
          ? { scoringGroupId: result.evidence.rootCauseId }
          : {}),
        ...(affectedUrls ? { affectedUrls } : {}),
        ...(result.check === 'sitemap_truncated' ||
        result.check === 'crawl_blocked' ||
        result.check === 'crawl_page_errors' ||
        result.check === 'sitemap_url_http_status' ||
        result.check === 'sitemap_url_fetchability'
          ? { scoringOwner: null }
          : {}),
        ...(result.check === 'crawl_http_status_availability' &&
        (sitemapUrlsForScoring.has(normalizeUrl(result.url)) ||
          (typeof result.evidence.rootCauseId === 'string' &&
            relationshipRootCauseIds.has(result.evidence.rootCauseId)))
          ? { scoringOwner: null }
          : {}),
        ...(result.check === 'sitemap_url_http_status' ? { scoringOwner: 'sitemap' as const } : {}),
        ...(result.check === 'sitemap_url_noindex'
          ? { scoringOwner: 'crawlability_indexability' as const }
          : {}),
        ...(result.check === 'internal_link_broken'
          ? { scoringOwner: 'internal_links' as const }
          : {}),
        ...(result.check === 'sitemap_url_fetchability' &&
        (result.evidence.skipClassification === 'robots_disallow' ||
          result.evidence.skipClassification === 'robots_forbidden')
          ? { scoringOwner: 'crawlability_indexability' as const }
          : {}),
        ...(result.check.startsWith('seo_relationship_')
          ? { scoringOwner: resolveRelationshipScoringOwner(result) }
          : {}),
        ...(result.check === 'sitemap_url_canonical_mismatch'
          ? { scoringOwner: 'canonical' as const }
          : {}),
        ...(result.check === 'internal_link_redirect' &&
        sitemapUrlsForScoring.has(normalizeUrl(result.url))
          ? { scoringOwner: null }
          : {}),
        ...(result.check === 'internal_link_target_blocked' ||
        result.check === 'internal_link_target_unverified'
          ? {
              scoringOwner: queuedUrlsForScoring.has(normalizeUrl(result.url))
                ? null
                : ('crawlability_indexability' as const),
            }
          : {}),
        ...(result.check === 'robots_txt_access' && result.status === 'failed'
          ? { affectedRatio: Number(result.evidence.affectedRatio ?? 1) }
          : {}),
        ...(result.check === 'crawl_http_status_availability' && result.status === 'failed'
          ? { affectedRatio: httpStatusFailureRatio }
          : {}),
        ...(result.check === 'sitemap_discovered_url_coverage'
          ? {
              // A partial crawl is a biased sample: retain observed missing URLs as
              // diagnostics, but do not turn the partial ratio into a Health Score penalty.
              affectedRatio:
                result.evidence.coverageComplete === true
                  ? Number(result.evidence.missingFromSitemapRatio ?? 0)
                  : 0,
            }
          : {}),
      };
    }),
  });
  const report = generateSeoAuditReport({
    audit: base.report.audit,
    generatedAt: input.generatedAt,
    checkResults,
    healthScore,
    ...(sitemapProfile ? { sitemapProfile } : {}),
  });
  return { report, checkResults, ieaShadow };
}
