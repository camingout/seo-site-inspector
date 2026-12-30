import type { CheckResult, CheckRunOptions } from './types.js';

export interface SitemapCheckContext {
  siteUrl: string;
  sitemap: {
    entries: Array<{ loc: string; sourceSitemap: string }>;
    duplicateEntries: Array<{
      normalizedUrl: string;
      occurrenceCount: number;
      sourceSitemaps: string[];
    }>;
    duplicateSitemaps?: Array<{
      normalizedUrl: string;
      occurrenceCount: number;
      sourceSitemaps: string[];
    }>;
    duplicateReferences?: Array<{
      normalizedUrl: string;
      occurrenceCount: number;
      sources: string[];
      sourceSitemaps: string[];
    }>;
    duplicateDocumentAliases?: Array<{ normalizedFinalUrl: string; requestedUrls: string[] }>;
    truncated?: boolean;
    failures: Array<{ url: string; reason: string; code: string }>;
    references?: Array<{
      url: string;
      source: 'default' | 'configured' | 'robots_txt' | 'sitemap_index';
    }>;
    warnings?: Array<{ url: string; reason: string; code: string }>;
    documents?: Array<{ url: string; finalUrl: string; redirectCount: number }>;
  } | null;
  pages: Array<{
    requestedUrl: string;
    finalUrl: string | null;
    status: number | null;
    redirectCount: number;
    error: string | null;
    canonical: string | null;
    metaRobots: string | null;
    xRobotsTag?: string | null;
    metadataAvailable?: boolean;
  }>;
  skippedUrls: Array<{ url: string; reason: string }>;
}

function normalized(value: string): string | null {
  try {
    const url = new URL(value);
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

function duplicateStatus(count: number, inventoryIncomplete: boolean): CheckResult['status'] {
  if (count > 0) return 'failed';
  return inventoryIncomplete ? 'insufficient_data' : 'passed';
}

function hasNoIndexDirective(value: string | null | undefined): boolean {
  return (value ?? '').split(/[,\s:;]+/).some((directive) => {
    const normalizedDirective = directive.toLowerCase();
    return normalizedDirective === 'noindex' || normalizedDirective === 'none';
  });
}

function makeResult(
  check: string,
  scope: CheckResult['scope'],
  url: string,
  severity: CheckResult['severity'],
  status: CheckResult['status'],
  message: string,
  recommendation: string | null,
  evidence: Record<string, unknown>,
): CheckResult {
  return {
    check,
    category: 'sitemap',
    scope,
    severity,
    status,
    url,
    message,
    recommendation,
    evidence,
    ruleVersion: '1.0',
  };
}

/** Evaluates sitemap facts already collected by the crawler; it performs no network requests. */
export function runSitemapChecks(
  context: SitemapCheckContext,
  options: CheckRunOptions = {},
): CheckResult[] {
  const checks: CheckResult[] = [];
  const enabled = options.enabledChecks ? new Set(options.enabledChecks) : null;
  const disabled = new Set(options.disabledChecks ?? []);
  const add = (result: CheckResult) => {
    if (enabled !== null && !enabled.has(result.check)) return;
    if (!disabled.has(result.check)) checks.push(result);
  };
  const sitemap = context.sitemap;
  if (!sitemap) return checks;
  // A failed child sitemap means the collected inventory is only a partial
  // sample. Positive duplicate findings remain valid, but an empty result
  // cannot prove the whole sitemap tree is duplicate-free.
  const defaultSitemapUrls = new Set(
    (sitemap.references ?? [])
      .filter((reference) => reference.source === 'default')
      .map((reference) => normalized(reference.url))
      .filter((url): url is string => url !== null),
  );
  const declaredSitemapUrls = new Set(
    (sitemap.references ?? [])
      .filter((reference) => reference.source !== 'default')
      .map((reference) => normalized(reference.url))
      .filter((url): url is string => url !== null),
  );
  const defaultNotFoundFailures = sitemap.failures.filter((failure) => {
    const url = normalized(failure.url);
    return (
      failure.code === 'http_error' &&
      failure.reason === 'HTTP status 404' &&
      url !== null &&
      defaultSitemapUrls.has(url) &&
      !declaredSitemapUrls.has(url)
    );
  });
  const relevantFailures = sitemap.failures.filter(
    (failure) => failure.code !== 'outside_scope' && !defaultNotFoundFailures.includes(failure),
  );
  const noSitemapFound =
    sitemap.documents?.length === 0 &&
    defaultNotFoundFailures.length > 0 &&
    relevantFailures.length === 0;
  const inventoryIncomplete =
    sitemap.truncated === true || relevantFailures.length > 0 || noSitemapFound;

  if (sitemap.truncated === true) {
    add(
      makeResult(
        'sitemap_truncated',
        'site',
        context.siteUrl,
        'warning',
        'failed',
        'Sitemap оброблено частково через досягнення ліміту аудиту',
        'Скоротіть sitemap до 500 або менше сторінок, залишивши лише URL, які потрібно перевірити, і запустіть аудит повторно.',
        { truncated: true },
      ),
    );
  }

  add(
    makeResult(
      'sitemap_duplicate_urls',
      'site',
      context.siteUrl,
      'warning',
      duplicateStatus(sitemap.duplicateEntries.length, inventoryIncomplete),
      sitemap.duplicateEntries.length > 0
        ? 'У sitemap знайдено дублікати URL після нормалізації'
        : 'Дублікатів URL у sitemap не знайдено',
      sitemap.duplicateEntries.length > 0
        ? 'Залиште в sitemap по одному запису для кожної URL-адреси.'
        : null,
      { duplicateGroups: sitemap.duplicateEntries.length, duplicates: sitemap.duplicateEntries },
    ),
  );

  const duplicateSitemaps = sitemap.duplicateSitemaps ?? [];
  add(
    makeResult(
      'sitemap_duplicate_documents',
      'site',
      context.siteUrl,
      'warning',
      duplicateStatus(duplicateSitemaps.length, inventoryIncomplete),
      duplicateSitemaps.length > 0
        ? 'У sitemap index знайдено повторні посилання на дочірні sitemap'
        : 'Повторних посилань на дочірні sitemap не знайдено',
      duplicateSitemaps.length > 0
        ? 'Залиште в sitemap index лише одне посилання на кожен дочірній sitemap.'
        : null,
      { duplicateGroups: duplicateSitemaps.length, duplicates: duplicateSitemaps },
    ),
  );

  const duplicateReferences = sitemap.duplicateReferences ?? [];
  add(
    makeResult(
      'sitemap_duplicate_references',
      'site',
      context.siteUrl,
      'warning',
      duplicateStatus(duplicateReferences.length, inventoryIncomplete),
      duplicateReferences.length > 0
        ? 'Однакова sitemap-адреса виявлена в кількох джерелах'
        : 'Повторних sitemap-посилань між джерелами не виявлено',
      duplicateReferences.length > 0
        ? 'Перевірте джерела повторних посилань і залиште одну узгоджену декларацію sitemap.'
        : null,
      { duplicateGroups: duplicateReferences.length, duplicates: duplicateReferences },
    ),
  );

  const duplicateDocumentAliases = sitemap.duplicateDocumentAliases ?? [];
  add(
    makeResult(
      'sitemap_document_aliases',
      'site',
      context.siteUrl,
      'warning',
      duplicateStatus(duplicateDocumentAliases.length, inventoryIncomplete),
      duplicateDocumentAliases.length > 0
        ? 'Різні sitemap-адреси ведуть до одного кінцевого документа'
        : 'Альтернативних адрес одного sitemap-документа не виявлено',
      duplicateDocumentAliases.length > 0
        ? 'Оновіть посилання на sitemap, щоб усі джерела використовували кінцеву адресу без перенаправлення.'
        : null,
      { aliasGroups: duplicateDocumentAliases.length, aliases: duplicateDocumentAliases },
    ),
  );

  // URLs deliberately excluded by the configured crawl scope are not failed
  // sitemap fetches and must not make an otherwise complete inventory look broken.
  const ignoredOutOfScopeCount = sitemap.failures.filter(
    (failure) => failure.code === 'outside_scope',
  ).length;
  const seriousFailures = relevantFailures.some((failure) =>
    [
      'http_error',
      'invalid_xml',
      'fetch_failed',
      'unsupported_content',
      'decompression_failed',
      'decompressed_too_large',
    ].includes(failure.code),
  );
  add(
    makeResult(
      'sitemap_fetch_errors',
      'site',
      context.siteUrl,
      seriousFailures ? 'error' : relevantFailures.length > 0 ? 'warning' : 'notice',
      relevantFailures.length > 0 ? 'failed' : inventoryIncomplete ? 'insufficient_data' : 'passed',
      relevantFailures.length > 0
        ? 'Під час читання sitemap виявлено помилки'
        : noSitemapFound
          ? 'Sitemap не знайдено у стандартних місцях; перевірки його структури недоступні'
          : 'Помилок читання sitemap у межах дозволеної області не виявлено',
      relevantFailures.length > 0
        ? 'Виправте недоступні або некоректні sitemap-документи та перевірте URL у деталях.'
        : null,
      {
        failureCount: relevantFailures.length,
        failures: relevantFailures,
        ignoredOutOfScopeCount,
        ignoredDefaultNotFoundCount: defaultNotFoundFailures.length,
        noSitemapFound,
      },
    ),
  );

  if (noSitemapFound) {
    add(
      makeResult(
        'sitemap_missing_recommendation',
        'site',
        context.siteUrl,
        'recommendation',
        'failed',
        'Sitemap не знайдено у стандартних місцях',
        'Для сайту корисно опублікувати sitemap.xml, додати його URL до robots.txt та підтримувати список актуальних canonical URL. Відсутність sitemap сама по собі не забороняє індексацію.',
        { probedDefaultUrls: defaultNotFoundFailures.map((failure) => failure.url) },
      ),
    );
  }

  const invalidLastmod = (sitemap.warnings ?? []).filter(
    (warning) => warning.code === 'invalid_lastmod',
  );
  add(
    makeResult(
      'sitemap_invalid_lastmod',
      'site',
      context.siteUrl,
      'warning',
      invalidLastmod.length > 0 ? 'failed' : inventoryIncomplete ? 'insufficient_data' : 'passed',
      invalidLastmod.length > 0
        ? 'У sitemap знайдено некоректні значення lastmod'
        : 'Некоректних значень lastmod у sitemap не знайдено',
      invalidLastmod.length > 0
        ? 'Виправте дати lastmod відповідно до формату W3C Datetime або вилучіть їх, якщо достовірну дату зміни визначити неможливо.'
        : null,
      { warningCount: invalidLastmod.length, warnings: invalidLastmod },
    ),
  );

  for (const document of sitemap.documents ?? []) {
    const requestedUrl = normalized(document.url);
    const finalUrl = normalized(document.finalUrl);
    const redirected =
      document.redirectCount > 0 || (finalUrl !== null && requestedUrl !== finalUrl);
    add(
      makeResult(
        'sitemap_document_redirect',
        'site',
        document.url,
        'warning',
        redirected ? 'failed' : 'passed',
        redirected
          ? 'Sitemap-документ перенаправляє на іншу адресу'
          : 'Sitemap-документ не перенаправляє',
        redirected
          ? 'Оновіть посилання на sitemap у robots.txt або sitemap index, щоб воно одразу вказувало на кінцеву адресу.'
          : null,
        { finalUrl: document.finalUrl, redirectCount: document.redirectCount },
      ),
    );
  }

  const pageByUrl = new Map(context.pages.map((page) => [normalized(page.requestedUrl), page]));
  const skippedByUrl = new Map(context.skippedUrls.map((item) => [normalized(item.url), item]));
  const uniqueEntries = new Map<string, { loc: string; sourceSitemap: string }>();
  for (const entry of sitemap.entries) {
    const url = normalized(entry.loc);
    if (url && !uniqueEntries.has(url)) uniqueEntries.set(url, entry);
  }

  for (const [url, entry] of uniqueEntries) {
    const page = pageByUrl.get(url);
    const skipped = skippedByUrl.get(url);
    if (!page) {
      const skipReason = skipped?.reason ?? '';
      const blockedByRule = skipReason.startsWith('Blocked by robots.txt rule:');
      const robotsForbidden = skipReason.startsWith('robots.txt returned HTTP 401/403');
      const robotsUnreachable = skipReason.startsWith('robots.txt could not be verified');
      const status: CheckResult['status'] =
        blockedByRule || robotsForbidden ? 'failed' : 'insufficient_data';
      const message = blockedByRule
        ? 'URL із sitemap не проскановано через правило robots.txt'
        : robotsForbidden
          ? 'Не вдалося перевірити URL із sitemap: robots.txt повернув HTTP 401/403'
          : robotsUnreachable
            ? 'Не вдалося перевірити URL із sitemap: robots.txt недоступний'
            : skipped
              ? 'URL із sitemap не перевірено через обмеження аудиту'
              : 'Немає результату обходу для URL із sitemap';
      const pageLimitReached = skipReason === 'Maximum page count reached';
      const recommendation = blockedByRule
        ? 'Перевірте правило robots.txt та вирішіть, чи має ця сторінка бути доступною для сканування.'
        : robotsForbidden
          ? 'Перевірте доступ до robots.txt та налаштування авторизації. Аудит не обходив сторінку, оскільки політику доступу не вдалося прочитати.'
          : robotsUnreachable
            ? 'Відновіть доступність robots.txt (мережа, DNS, TLS або серверна помилка) і повторіть аудит. Заборону обходу не можна ні підтвердити, ні спростувати.'
            : pageLimitReached
              ? 'Скоротіть sitemap до 500 сторінок або менше, залишивши найважливіші URL для цього аудиту, і запустіть перевірку повторно.'
              : skipped
                ? 'Перевірте причину пропуску та за потреби зменште кількість URL у sitemap або змініть параметри аудиту.'
                : null;
      add(
        makeResult(
          'sitemap_url_fetchability',
          'page',
          entry.loc,
          'warning',
          status,
          message,
          recommendation,
          {
            sourceSitemap: entry.sourceSitemap,
            skipReason: skipped?.reason ?? null,
            skipClassification: blockedByRule
              ? 'robots_disallow'
              : robotsForbidden
                ? 'robots_forbidden'
                : robotsUnreachable
                  ? 'robots_unreachable'
                  : skipped
                    ? 'audit_limit_or_policy'
                    : 'not_observed',
          },
        ),
      );
      continue;
    }

    const validStatus =
      page.status !== null &&
      page.status >= 200 &&
      page.status < 300 &&
      ![204, 205, 206, 304].includes(page.status);
    const httpStatus: CheckResult['status'] =
      page.status === null ? 'insufficient_data' : validStatus ? 'passed' : 'failed';
    add(
      makeResult(
        'sitemap_url_http_status',
        'page',
        entry.loc,
        page.status === null ? 'warning' : 'error',
        httpStatus,
        page.status === null
          ? 'Не вдалося визначити HTTP-статус URL із sitemap'
          : validStatus
            ? 'URL із sitemap повертає успішний HTTP-статус'
            : 'URL із sitemap не повертає успішний HTTP-статус',
        page.status === null
          ? 'Повторіть перевірку URL після усунення помилки обходу.'
          : validStatus
            ? null
            : 'Вилучіть із sitemap недоступний URL або відновіть сторінку з відповіддю HTTP 200.',
        {
          status: page.status,
          error: page.error,
          sourceSitemap: entry.sourceSitemap,
          rootCauseId:
            page.status !== null && page.status >= 400
              ? `http-target:${(page.finalUrl ? normalized(page.finalUrl) : null) ?? url}`
              : null,
        },
      ),
    );

    const redirected =
      page.redirectCount > 0 || (page.finalUrl !== null && normalized(page.finalUrl) !== url);
    const redirectStatus: CheckResult['status'] = redirected
      ? 'failed'
      : page.status === null
        ? 'insufficient_data'
        : 'passed';
    add(
      makeResult(
        'sitemap_url_redirect',
        'page',
        entry.loc,
        'warning',
        redirectStatus,
        redirected
          ? 'URL із sitemap перенаправляє на іншу адресу'
          : page.status === null
            ? 'Не вдалося перевірити перенаправлення URL із sitemap'
            : 'URL із sitemap не перенаправляє',
        redirected
          ? 'Замініть URL у sitemap на кінцеву адресу, яка повертає HTTP 200.'
          : page.status === null
            ? 'Повторіть перевірку URL після усунення помилки обходу.'
            : null,
        {
          finalUrl: page.finalUrl,
          redirectCount: page.redirectCount,
          error: page.error,
          sourceSitemap: entry.sourceSitemap,
        },
      ),
    );

    const metadataAvailable = page.metadataAvailable !== false;
    const canonicalUrl = page.canonical ? normalized(page.canonical) : null;
    const canonicalMismatch = canonicalUrl !== null && canonicalUrl !== url;
    const canonicalStatus: CheckResult['status'] = !metadataAvailable
      ? 'insufficient_data'
      : canonicalMismatch
        ? 'failed'
        : 'passed';
    add(
      makeResult(
        'sitemap_url_canonical_mismatch',
        'page',
        entry.loc,
        'warning',
        canonicalStatus,
        !metadataAvailable
          ? 'Не вдалося перевірити canonical: HTML сторінки недоступний для аналізу'
          : canonicalMismatch
            ? 'URL із sitemap відрізняється від canonical сторінки'
            : 'Canonical сторінки узгоджується із sitemap або не заданий',
        canonicalMismatch
          ? 'Додайте до sitemap canonical URL або перегляньте canonical, якщо поточна адреса має індексуватися.'
          : null,
        {
          sitemapUrl: url,
          canonical: page.canonical,
          metadataAvailable,
          sourceSitemap: entry.sourceSitemap,
        },
      ),
    );

    const metaNoindex = hasNoIndexDirective(page.metaRobots);
    const headerNoindex = hasNoIndexDirective(page.xRobotsTag);
    const noindex = metaNoindex || headerNoindex;
    const noindexStatus: CheckResult['status'] = noindex
      ? 'failed'
      : !metadataAvailable
        ? 'insufficient_data'
        : 'passed';
    add(
      makeResult(
        'sitemap_url_noindex',
        'page',
        entry.loc,
        'error',
        noindexStatus,
        noindex
          ? 'URL із sitemap має директиву noindex або none'
          : !metadataAvailable
            ? 'Не вдалося перевірити meta robots: HTML сторінки недоступний для аналізу'
            : 'Директив noindex або none у meta robots та X-Robots-Tag не знайдено',
        noindex
          ? 'Вилучіть URL із sitemap або приберіть noindex/none, якщо сторінка має індексуватися.'
          : null,
        {
          metaRobots: page.metaRobots,
          xRobotsTag: page.xRobotsTag ?? null,
          metadataAvailable,
          detectedIn: [
            ...(metaNoindex ? ['meta_robots'] : []),
            ...(headerNoindex ? ['x_robots_tag'] : []),
          ],
          sourceSitemap: entry.sourceSitemap,
          rootCauseId: noindex
            ? `indexability:noindex:${(page.finalUrl ? normalized(page.finalUrl) : null) ?? url}`
            : null,
        },
      ),
    );
  }

  return checks;
}
