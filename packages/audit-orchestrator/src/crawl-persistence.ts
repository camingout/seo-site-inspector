import { MAX_AUDIT_PAGES, normalizeUrl, UrlQueue, type CrawlBatchResult, type CrawlRunnerResult, type CrawlSessionState, type RobotsFetchResult, type UrlQueueItem, type UrlQueueOverflowSample, type TemplateAuditSession } from '@seo-inspector/crawler';

/**
 * Initialization facts committed with the first queued job. The queue snapshot
 * contains the seed URLs and their complete initial discovery-source set.
 */
export interface CrawlInitializationPersistenceOutput {
  kind: 'initialization';
  state: CrawlSessionState;
}

/**
 * Only the durable delta from one processCrawlBatch invocation. Link observations
 * remain nested in processedPages[].parsed.links and are persisted with the page.
 */
export interface CrawlBatchPersistenceOutput {
  kind: 'batch';
  processedPages: CrawlBatchResult['processedPages'];
  changedQueueItems: CrawlBatchResult['changedQueueItems'];
  newDiscoverySources: CrawlBatchResult['newDiscoverySources'];
  robots: CrawlSessionState['robots'];
  robotsByOrigin?: Record<string, RobotsFetchResult>;
  originCooldowns?: Record<string, number>;
  userAgent: string;
  overflowInternalLinkCount?: number;
  overflowInternalLinkSamples?: UrlQueueOverflowSample[];
  templateAudit?: TemplateAuditSession;
}

export type CrawlPersistenceOutput =
  | CrawlInitializationPersistenceOutput
  | CrawlBatchPersistenceOutput;

export function toCrawlInitializationPersistenceOutput(
  state: CrawlSessionState,
): CrawlInitializationPersistenceOutput {
  return { kind: 'initialization', state };
}

export function toCrawlBatchPersistenceOutput(
  batch: CrawlBatchResult,
): CrawlBatchPersistenceOutput {
  return {
    kind: 'batch',
    processedPages: batch.processedPages,
    changedQueueItems: batch.changedQueueItems,
    newDiscoverySources: batch.newDiscoverySources,
    robots: batch.state.robots,
    ...(batch.state.robotsByOrigin ? { robotsByOrigin: batch.state.robotsByOrigin } : {}),
    ...(batch.state.originCooldowns ? { originCooldowns: batch.state.originCooldowns } : {}),
    userAgent: batch.state.options.userAgent,
    ...(batch.state.templateAudit ? { templateAudit: batch.state.templateAudit } : {}),
    ...((batch.state.queueSnapshot?.overflowInternalLinkCount ?? 0) > 0 ? {
      overflowInternalLinkCount: batch.state.queueSnapshot.overflowInternalLinkCount,
      overflowInternalLinkSamples: batch.state.queueSnapshot.overflowInternalLinkSamples ?? [],
    } : {}),
  };
}

/**
 * Replays the append-only persistence envelopes into the canonical resumable
 * crawler state. The initial envelope is mandatory; batch deltas are idempotent
 * by requested URL and normalized queue URL, so recovery can safely replay a
 * batch whose transaction outcome was uncertain to the caller.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isExpressAuditScope(value: unknown): boolean {
  return isRecord(value) &&
    value.kind === 'express' &&
    (value.reason === 'robots_missing_and_sitemap_missing' || value.reason === 'sitemap_inventory_incomplete' || value.reason === 'site_exceeds_express_threshold') &&
    value.maxPages === 25 &&
    value.maxDepth === 1 &&
    value.selectionStrategy === 'homepage_then_first_unique_in_scope_links_in_document_order' &&
    typeof value.message === 'string' &&
    value.message.length <= 1_000;
}

function isTemplateAuditDiagnostic(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const allowedTypes = new Set([
    'initial_plan', 'page_analyzed', 'candidate_promoted',
    'hreflang_group_admitted', 'budget_snapshot', 'discovery_completed',
  ]);
  return Number.isInteger(value.sequence) && Number(value.sequence) > 0 &&
    typeof value.at === 'string' && Number.isFinite(Date.parse(value.at)) &&
    typeof value.type === 'string' && allowedTypes.has(value.type) &&
    typeof value.summary === 'string' && value.summary.length <= 500 &&
    Array.isArray(value.urls) && value.urls.length <= 25 &&
    value.urls.every((url) => typeof url === 'string' && url.length <= 2_048) &&
    isRecord(value.details) &&
    Object.keys(value.details).length <= 20 &&
    Object.values(value.details).every((item) =>
      typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean',
    );
}

function isTemplateAuditSession(value: unknown): value is TemplateAuditSession {
  if (!isRecord(value) ||
      (value.diagnostics !== undefined && (!Array.isArray(value.diagnostics) ||
        value.diagnostics.length > 200 || !value.diagnostics.every(isTemplateAuditDiagnostic))) ||
      (value.phase !== 'discovery' && value.phase !== 'full_audit' && value.phase !== 'completed') ||
      !Number.isInteger(value.discoveryMaxPages) || Number(value.discoveryMaxPages) < 1 ||
      Number(value.discoveryMaxPages) > 25 || !Number.isInteger(value.fullAuditMaxPages) ||
      Number(value.fullAuditMaxPages) < 1 || Number(value.fullAuditMaxPages) > MAX_AUDIT_PAGES ||
      !isRecord(value.plan) || value.plan.version !== 1 ||
      !Number.isInteger(value.plan.inventoryUrlCount) || Number(value.plan.inventoryUrlCount) < 1 ||
      !Number.isInteger(value.plan.selectedUrlCount) || Number(value.plan.selectedUrlCount) < 1 ||
      Number(value.plan.selectedUrlCount) > Number(value.discoveryMaxPages) || !Array.isArray(value.plan.templates) ||
      value.plan.templates.length > 50_000) return false;

  let inventoryCount = 0;
  let selectedCount = 0;
  const selectedUrls = new Set<string>();
  for (const template of value.plan.templates) {
    if (!isRecord(template) || typeof template.key !== 'string' || typeof template.label !== 'string' ||
        !Number.isInteger(template.urlCount) || Number(template.urlCount) < 1 ||
        typeof template.selectionReason !== 'string' ||
        !Array.isArray(template.candidateUrls) || !Array.isArray(template.selectedUrls) ||
        template.candidateUrls.length !== template.urlCount ||
        (template.hreflangGroups !== undefined && (!Array.isArray(template.hreflangGroups) ||
          !template.hreflangGroups.every((group) => Array.isArray(group) && group.length > 0 &&
            group.every((url) => typeof url === 'string'))))) return false;
    inventoryCount += Number(template.urlCount);
    const candidates = new Set<string>();
    for (const url of template.candidateUrls) {
      if (typeof url !== 'string') return false;
      try { if (normalizeUrl(url) !== url) return false; } catch { return false; }
      if (candidates.has(url)) return false;
      candidates.add(url);
    }
    const hreflangUrls = new Set<string>();
    for (const group of template.hreflangGroups ?? []) {
      for (const url of group) {
        if (typeof url !== 'string') return false;
        try { if (normalizeUrl(url) !== url) return false; } catch { return false; }
        hreflangUrls.add(url);
      }
    }
    for (const url of template.selectedUrls) {
      if (typeof url !== 'string' || (!candidates.has(url) && !hreflangUrls.has(url))) return false;
      try { if (normalizeUrl(url) !== url) return false; } catch { return false; }
      if (!selectedUrls.has(url)) {
        selectedUrls.add(url);
        selectedCount += 1;
      }
    }
  }
  return inventoryCount === value.plan.inventoryUrlCount &&
    selectedCount === value.plan.selectedUrlCount;
}

function invalidResolvedCrawlOptionsFields(value: unknown): string[] {
  if (!isRecord(value)) return ['options'];
  const invalid: string[] = [];
  if (typeof value.startUrl !== 'string') invalid.push('options.startUrl');
  if (value.mode !== 'combined' && value.mode !== 'sitemap' && value.mode !== 'crawl') invalid.push('options.mode');
  if (typeof value.includeSubdomains !== 'boolean') invalid.push('options.includeSubdomains');
  if (!Number.isInteger(value.maxPages) || Number(value.maxPages) < 1 || Number(value.maxPages) > MAX_AUDIT_PAGES) invalid.push('options.maxPages');
  if (!Number.isInteger(value.concurrency) || Number(value.concurrency) < 1 || Number(value.concurrency) > 10) invalid.push('options.concurrency');
  if (!Number.isInteger(value.timeoutMs) || Number(value.timeoutMs) < 1_000 || Number(value.timeoutMs) > 60_000) invalid.push('options.timeoutMs');
  if (!Number.isInteger(value.maxHtmlBytes) || Number(value.maxHtmlBytes) < 1_024 || Number(value.maxHtmlBytes) > 20 * 1024 * 1024) invalid.push('options.maxHtmlBytes');
  if (!Number.isInteger(value.maxDepth) || Number(value.maxDepth) < 0 || Number(value.maxDepth) > 100) invalid.push('options.maxDepth');
  if (!Number.isInteger(value.maxRedirects) || Number(value.maxRedirects) < 0 || Number(value.maxRedirects) > 10) invalid.push('options.maxRedirects');
  if (typeof value.userAgent !== 'string' || !value.userAgent.trim()) invalid.push('options.userAgent');
  if (value.followRelationshipTargets !== undefined && typeof value.followRelationshipTargets !== 'boolean') invalid.push('options.followRelationshipTargets');
  return invalid;
}
function isQueueItem(value: unknown): value is UrlQueueItem {
  if (!isRecord(value)) return false;
  try {
    new UrlQueue(
      { maxPages: 100_000, maxDepth: 100 },
      { version: 1, items: [value as unknown as UrlQueueItem] },
    );
    return true;
  } catch {
    return false;
  }
}

function validatePageQueueConsistency(
  pages: readonly CrawlSessionState['pages'][number][],
  queueItems: readonly UrlQueueItem[],
): void {
  const queueByUrl = new Map(queueItems.map((item) => [item.url, item]));
  const seen = new Set<string>();
  for (const page of pages) {
    let requestedUrl: string;
    try {
      requestedUrl = normalizeUrl(page.requestedUrl);
    } catch {
      throw new Error('Persisted page has an invalid requested URL');
    }
    if (requestedUrl !== page.requestedUrl || seen.has(requestedUrl)) {
      throw new Error('Persisted pages contain a non-normalized or duplicate requested URL');
    }
    seen.add(requestedUrl);
    const queueItem = queueByUrl.get(requestedUrl);
    if (!queueItem || !['completed', 'failed'].includes(queueItem.status) || queueItem.depth !== page.depth) {
      throw new Error('Persisted page result does not match a completed or failed queue item');
    }
  }
}

function validateTerminalQueueResults(
  pages: readonly CrawlSessionState['pages'][number][],
  queueItems: readonly UrlQueueItem[],
): void {
  const pageUrls = new Set(pages.map((page) => page.requestedUrl));
  for (const item of queueItems) {
    if (['completed', 'failed'].includes(item.status) && !pageUrls.has(item.url)) {
      throw new Error('Completed or failed queue item is missing its persisted page result');
    }
  }
}

function isCrawledPage(value: unknown): value is CrawlSessionState['pages'][number] {
  return isRecord(value) &&
    typeof value.requestedUrl === 'string' &&
    (typeof value.finalUrl === 'string' || value.finalUrl === null) &&
    Number.isInteger(value.depth) && Number(value.depth) >= 0 &&
    (Number.isInteger(value.status) || value.status === null) &&
    (typeof value.contentType === 'string' || value.contentType === null) &&
    Array.isArray(value.redirectChain) &&
    (isRecord(value.parsed) || value.parsed === null) &&
    (typeof value.error === 'string' || value.error === null) &&
    (typeof value.skipReason === 'string' || value.skipReason === null) &&
    (value.retryDiagnostics === undefined || (Array.isArray(value.retryDiagnostics) && value.retryDiagnostics.length <= 3 && value.retryDiagnostics.every((entry) => isRecord(entry) && [429, 503].includes(Number(entry.status)) && Number.isInteger(entry.attempt) && Number(entry.attempt) >= 1 && Number(entry.attempt) <= 3 && (entry.retryAfter === null || typeof entry.retryAfter === 'string') && Number.isFinite(entry.cooldownMs) && Number(entry.cooldownMs) >= 0 && Number(entry.cooldownMs) <= 60_000 && ['retry_after', 'fallback_backoff', 'retry_budget_exhausted'].includes(String(entry.reason)) && typeof entry.exhausted === 'boolean'))) &&
    (value.xRobotsTag === undefined || typeof value.xRobotsTag === 'string' || value.xRobotsTag === null) &&
    (value.observationCacheKey === undefined || typeof value.observationCacheKey === 'string');
}

/**
 * Replays append-only persistence envelopes into the canonical resumable state.
 * JSONB is runtime data, so validate its envelope before applying any deltas.
 */
export function restoreCrawlSessionState(
  outputs: readonly CrawlPersistenceOutput[],
): CrawlSessionState {
  const initial: unknown = outputs[0];
  if (!isRecord(initial) || initial.kind !== 'initialization' || !isRecord(initial.state)) {
    throw new Error('Crawl persistence history must begin with initialization');
  }

  const initialState = initial.state;
  const invalidFields = [
    ...(initialState.version !== 1 ? ['version'] : []),
    ...invalidResolvedCrawlOptionsFields(initialState.options),
    ...(!isRecord(initialState.robots) ? ['robots'] : []),
    ...(initialState.sitemap !== null && !isRecord(initialState.sitemap) ? ['sitemap'] : []),
    ...(initialState.crawlBlockedReason !== null && typeof initialState.crawlBlockedReason !== 'string' ? ['crawlBlockedReason'] : []),
    ...(initialState.auditScope !== undefined && !isExpressAuditScope(initialState.auditScope) ? ['auditScope'] : []),
    ...(initialState.templateAudit !== undefined && !isTemplateAuditSession(initialState.templateAudit) ? ['templateAudit'] : []),
    ...(!isRecord(initialState.queueSnapshot) ? ['queueSnapshot'] : []),
    ...(isRecord(initialState.queueSnapshot) && initialState.queueSnapshot.version !== 1 ? ['queueSnapshot.version'] : []),
    ...(!Array.isArray(initialState.pages) || !initialState.pages.every(isCrawledPage) ? ['pages'] : []),
    ...(!isRecord(initialState.queueSnapshot) || !Array.isArray(initialState.queueSnapshot.items) ? ['queueSnapshot.items'] : []),
  ];
  if (invalidFields.length > 0) {
    throw new Error('Invalid or unsupported crawl initialization state: ' + invalidFields.join(', '));
  }
  // The field-by-field validation above establishes this runtime shape.
  const validatedOptions = initialState.options as CrawlSessionState['options'];

  let validatedQueueSnapshot: CrawlSessionState['queueSnapshot'];
  try {
    validatedQueueSnapshot = new UrlQueue(
      { maxPages: validatedOptions.maxPages, maxDepth: validatedOptions.maxDepth },
      initialState.queueSnapshot as unknown as CrawlSessionState['queueSnapshot'],
    ).snapshot();
  } catch {
    throw new Error('Invalid crawl initialization queue snapshot');
  }

  const initialPages = initialState.pages as CrawlSessionState['pages'];
  validatePageQueueConsistency(initialPages, validatedQueueSnapshot.items);
  const initialTemplateAudit = initialState.templateAudit as CrawlSessionState['templateAudit'];
  if (initialTemplateAudit?.phase === 'discovery') {
    const acceptedDiscoveryPages = validatedQueueSnapshot.items.filter((item) =>
      ['queued', 'processing', 'completed', 'failed'].includes(item.status),
    ).length;
    if (acceptedDiscoveryPages > initialTemplateAudit.discoveryMaxPages) {
      throw new Error('Template discovery initialization exceeds its configured page budget');
    }
  }
  let state: CrawlSessionState = {
    ...(initialState as unknown as CrawlSessionState),
    pages: initialPages.map((page) => ({ ...page })),
    queueSnapshot: validatedQueueSnapshot,
  };

  for (const rawOutput of outputs.slice(1) as readonly unknown[]) {
    if (!isRecord(rawOutput) || rawOutput.kind !== 'batch') {
      throw new Error('Crawl persistence initialization may appear only once');
    }
    if (
      !Array.isArray(rawOutput.processedPages) ||
      !rawOutput.processedPages.every(isCrawledPage) ||
      !Array.isArray(rawOutput.changedQueueItems) ||
      !rawOutput.changedQueueItems.every(isQueueItem) ||
      !Array.isArray(rawOutput.newDiscoverySources) ||
      (rawOutput.templateAudit !== undefined && !isTemplateAuditSession(rawOutput.templateAudit)) ||
      !isRecord(rawOutput.robots) ||
      (rawOutput.robotsByOrigin !== undefined && !isRecord(rawOutput.robotsByOrigin)) ||
      (rawOutput.originCooldowns !== undefined && (!isRecord(rawOutput.originCooldowns) || Object.entries(rawOutput.originCooldowns).length > 100 || Object.entries(rawOutput.originCooldowns).some(([origin, deadline]) => {
        try { return new URL(origin).origin !== origin || !Number.isFinite(deadline) || Number(deadline) < 0; } catch { return true; }
      }))) ||
      typeof rawOutput.userAgent !== 'string' || rawOutput.userAgent.trim().length === 0 ||
      (rawOutput.overflowInternalLinkCount !== undefined && (!Number.isInteger(rawOutput.overflowInternalLinkCount) || Number(rawOutput.overflowInternalLinkCount) < 0)) ||
      (rawOutput.overflowInternalLinkSamples !== undefined && (!Array.isArray(rawOutput.overflowInternalLinkSamples) || rawOutput.overflowInternalLinkSamples.length > 100)) ||
      !rawOutput.newDiscoverySources.every((discovery) =>
        isRecord(discovery) &&
        typeof discovery.url === 'string' &&
        (discovery.source === 'start_url' ||
          discovery.source === 'sitemap' ||
          discovery.source === 'internal_link' ||
          discovery.source === 'structured_data_relationship'),
      )
    ) {
      throw new Error('Invalid crawl batch persistence envelope');
    }
    const output = rawOutput as unknown as CrawlBatchPersistenceOutput;

    const batchQueueUrls = new Set<string>();
    for (const item of output.changedQueueItems) {
      if (batchQueueUrls.has(item.url)) {
        throw new Error('Crawl batch contains duplicate queue item updates');
      }
      batchQueueUrls.add(item.url);
    }

    const batchPageUrls = new Set<string>();
    for (const page of output.processedPages) {
      if (batchPageUrls.has(page.requestedUrl)) {
        throw new Error('Crawl batch contains duplicate page results');
      }
      batchPageUrls.add(page.requestedUrl);
    }

    const pages = new Map(state.pages.map((page) => [page.requestedUrl, page]));
    for (const page of output.processedPages) {
      pages.set(page.requestedUrl, { ...page });
    }

    const queueItems = new Map(state.queueSnapshot.items.map((item) => [
      item.url,
      { ...item, sources: [...item.sources] },
    ]));
    for (const item of output.changedQueueItems) {
      queueItems.set(item.url, { ...item, sources: [...item.sources] });
    }
    for (const discovery of output.newDiscoverySources) {
      const item = queueItems.get(discovery.url);
      if (!item) {
        throw new Error('Discovery source references a URL missing from the persisted queue delta');
      }
      if (!item.sources.includes(discovery.source)) item.sources.push(discovery.source);
    }

    const nextPages = [...pages.values()].sort((a, b) =>
      a.depth - b.depth || a.requestedUrl.localeCompare(b.requestedUrl),
    );
    const nextQueueItems = [...queueItems.values()];
    validatePageQueueConsistency(nextPages, nextQueueItems);
    validateTerminalQueueResults(nextPages, nextQueueItems);
    const nextTemplateAudit = output.templateAudit ?? state.templateAudit;
    if (nextTemplateAudit?.phase === 'discovery' && nextQueueItems.filter((item) =>
      ['queued', 'processing', 'completed', 'failed'].includes(item.status),
    ).length > nextTemplateAudit.discoveryMaxPages) {
      throw new Error('Persisted template discovery batch exceeds its configured page budget');
    }
    const nextOverflowCount = output.overflowInternalLinkCount ?? state.queueSnapshot.overflowInternalLinkCount ?? 0;
    const nextOverflowSamples = output.overflowInternalLinkSamples ?? state.queueSnapshot.overflowInternalLinkSamples ?? [];
    let validatedNextSnapshot: CrawlSessionState['queueSnapshot'];
    try {
      validatedNextSnapshot = new UrlQueue(
        { maxPages: state.options.maxPages, maxDepth: state.options.maxDepth },
        { version: 1, items: nextQueueItems, overflowInternalLinkCount: nextOverflowCount,
          overflowInternalLinkSamples: nextOverflowSamples },
      ).snapshot();
    } catch {
      throw new Error('Persisted crawl batch produces an invalid or over-limit queue snapshot');
    }

    state = {
      ...state,
      ...(output.robotsByOrigin ? {
        robotsByOrigin: { ...(state.robotsByOrigin ?? {}), ...output.robotsByOrigin },
      } : {}),
      ...(output.originCooldowns ? { originCooldowns: output.originCooldowns } : {}),
      ...(output.templateAudit ? { templateAudit: output.templateAudit } : {}),
      pages: nextPages,
      queueSnapshot: validatedNextSnapshot,
    };
  }

  return state;
}


/**
 * Converts a recovered session into the completed crawler result consumed by
 * analysis. Finalization is rejected while any URL remains undiscovered,
 * queued, or processing, so a partial crawl cannot be reported as complete.
 */
export function toCrawlRunnerResult(state: CrawlSessionState): CrawlRunnerResult {
  const queue = new UrlQueue(
    { maxPages: state.options.maxPages, maxDepth: state.options.maxDepth },
    state.queueSnapshot,
  );
  const counts = queue.counts();
  if (counts.discovered > 0 || counts.queued > 0 || counts.processing > 0) {
    throw new Error('Cannot finalize a crawl session while URLs remain unprocessed');
  }
  if (state.templateAudit && state.templateAudit.phase !== 'completed') {
    throw new Error('Cannot finalize Template Deep Audit before template discovery is completed');
  }
  return {
    startUrl: state.options.startUrl,
    mode: state.options.mode,
    robots: state.robots,
    ...(state.robotsByOrigin ? { robotsByOrigin: state.robotsByOrigin } : {}),
    ...(state.originCooldowns ? { originCooldowns: state.originCooldowns } : {}),
    sitemap: state.sitemap,
    pages: state.pages.map((page) => ({ ...page })),
    queue: queue.list(),
    queueSnapshot: queue.snapshot(),
    counts,
    crawlBlockedReason: state.crawlBlockedReason,
    ...(state.auditScope ? { auditScope: state.auditScope } : {}),
    ...(state.templateAudit ? { templateAudit: state.templateAudit } : {}),
  };
}
