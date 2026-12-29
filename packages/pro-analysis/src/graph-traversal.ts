import { buildProRouteModel } from './route-model.js';
import type { ProPageFacts, ProRouteEvidenceSource, ProRouteVerification } from './types.js';

export interface ProPreflightSuccess {
  ok: true;
  primaryOrigin: string;
  normalizedTerminalUrl: string;
  terminalStatus: 200;
}

export interface ProPreflightFailure {
  ok: false;
  stopReason: string;
  submittedUrl: string;
}

export type ProPreflightResult = ProPreflightSuccess | ProPreflightFailure;

export interface ProFetchedRoutePage {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  contentType: string | null;
  pageFacts: ProPageFacts | null;
  internalLinks: readonly string[];
  indexable: boolean | null;
  robotsAllowed?: boolean | null;
  robotsStatus?: string | null;
  robotsHttpStatus?: number | null;
  robotsMatchedRule?: string | null;
  canonicalUrl: string | null;
  redirectChain: readonly { from: string; to: string; status: number }[];
  failureReason?: string | null;
}

export type ProGraphNodeKind = 'terminal' | 'parent' | 'language_alternate' | 'canonical_target';

export interface ProGraphNode {
  url: string;
  kind: ProGraphNodeKind;
  requestedUrl: string;
  finalUrl: string | null;
  status: number | null;
  contentType: string | null;
  title: string | null;
  htmlLang: string | null;
  indexable: boolean | null;
  robotsAllowed: boolean | null;
  robotsStatus: string | null;
  robotsHttpStatus: number | null;
  robotsMatchedRule: string | null;
  canonicalUrl: string | null;
  fetchState: 'verified' | 'unavailable' | 'not_fetched';
  failureReason: string | null;
  redirectChain: readonly { from: string; to: string; status: number }[];
}

export interface ProGraphEdge {
  from: string;
  to: string;
  relation: 'breadcrumb_parent' | 'url_parent_candidate' | 'internal_parent_child' | 'canonical' | 'hreflang';
  source: ProRouteEvidenceSource | 'http';
  verification: ProRouteVerification;
  language?: string;
  details?: string;
}

export interface ProGraphFinding {
  code: string;
  severity: 'warning' | 'error';
  from: string;
  to?: string;
  message: string;
}

export interface ProRouteGraph {
  primaryOrigin: string;
  requestedTerminalUrl: string;
  terminalUrl: string;
  nodes: ProGraphNode[];
  edges: ProGraphEdge[];
  findings: ProGraphFinding[];
  limits: { maxPages: number; maxLanguagePages: number; maxDurationMs: number };
  stats: { fetchedPages: number; failedPages: number; skippedDuplicates: number; truncated: boolean };
  stopReasons: string[];
}

export interface ProRouteGraphOptions {
  preflight: ProPreflightResult;
  /** Must be the successful terminal response fetched during preflight; it is not fetched twice. */
  terminalPage: ProFetchedRoutePage;
  fetchPage: (url: string, signal?: AbortSignal) => Promise<ProFetchedRoutePage>;
  maxPages?: number;
  maxLanguagePages?: number;
  /** Overall execution budget; defaults below the Vercel 300-second function ceiling. */
  maxDurationMs?: number;
  signal?: AbortSignal;
}

interface QueueItem {
  url: string;
  kind: ProGraphNodeKind;
  from: string | null;
  relation: ProGraphEdge['relation'] | null;
  source: ProGraphEdge['source'];
  language?: string;
  depth: number;
}

function normalizeHttpUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

function isHtml(contentType: string | null): boolean {
  return contentType !== null && /(?:text\/html|application\/xhtml\+xml)/i.test(contentType);
}

function isSameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === new URL(origin).origin;
  } catch {
    return false;
  }
}

function isWithinSiteScope(value: string, primaryOrigin: string): boolean {
  try {
    const target = new URL(value);
    const primary = new URL(primaryOrigin);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) return false;
    const rootHost = primary.hostname.toLowerCase().replace(/^www\./u, '');
    const targetRootHost = target.hostname.toLowerCase().replace(/^www\./u, '');
    const standardPort = target.port === '' ||
      (target.protocol === 'https:' && target.port === '443') ||
      (target.protocol === 'http:' && target.port === '80');
    return targetRootHost === rootHost && standardPort;
  } catch {
    return false;
  }
}

function languageTagsCompatible(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) return false;
  try {
    const a = new Intl.Locale(left.trim()).toString().toLowerCase().split('-');
    const b = new Intl.Locale(right.trim()).toString().toLowerCase().split('-');
    if (a.join('-') === b.join('-')) return true;
    // A base language tag is compatible with its more specific locale form
    // (for example, "uk" and "uk-UA"), but distinct explicit regions differ.
    return a[0] === b[0] && (a.length === 1 || b.length === 1);
  } catch {
    return false;
  }
}

function pageNode(page: ProFetchedRoutePage, kind: ProGraphNodeKind): ProGraphNode {
  const successful = page.status === 200 && page.pageFacts !== null && isHtml(page.contentType);
  return {
    url: normalizeHttpUrl(page.finalUrl) ?? normalizeHttpUrl(page.requestedUrl) ?? page.requestedUrl,
    kind,
    requestedUrl: page.requestedUrl,
    finalUrl: page.finalUrl || null,
    status: page.status,
    contentType: page.contentType,
    title: page.pageFacts?.title ?? null,
    htmlLang: page.pageFacts?.htmlLang ?? null,
    indexable: page.indexable,
    robotsAllowed: page.robotsAllowed ?? null,
    robotsStatus: page.robotsStatus ?? null,
    robotsHttpStatus: page.robotsHttpStatus ?? null,
    robotsMatchedRule: page.robotsMatchedRule ?? null,
    canonicalUrl: page.canonicalUrl,
    fetchState: successful ? 'verified' : 'unavailable',
    failureReason: successful ? null : page.failureReason ?? (
      page.status !== 200 ? 'HTTP status ' + page.status : 'Response is not a parsed HTML page'
    ),
    redirectChain: page.redirectChain,
  };
}

/**
 * Traverses the reverse route graph from a preflight-verified terminal page.
 * Parent candidates stay distinct from confirmed breadcrumb relationships;
 * hreflang URLs form parallel branches and are never treated as ancestors.
 */
export async function buildProRouteGraph(options: ProRouteGraphOptions): Promise<ProRouteGraph> {
  if (!options.preflight.ok) {
    throw new Error('Pro preflight failed: ' + options.preflight.stopReason);
  }

  const primaryOrigin = new URL(options.preflight.primaryOrigin).origin;
  const requestedTerminalUrl = normalizeHttpUrl(options.preflight.normalizedTerminalUrl);
  const terminalUrl = normalizeHttpUrl(options.terminalPage.finalUrl);
  if (!requestedTerminalUrl || !isSameOrigin(requestedTerminalUrl, primaryOrigin)) {
    throw new TypeError('Preflight terminal URL must belong to the resolved primary origin');
  }
  if (!terminalUrl || !isSameOrigin(terminalUrl, primaryOrigin)) {
    throw new TypeError('Final terminal URL must remain on the resolved primary origin');
  }
  if (normalizeHttpUrl(options.terminalPage.requestedUrl) !== requestedTerminalUrl ||
      options.preflight.terminalStatus !== 200 || options.terminalPage.status !== 200 ||
      !isHtml(options.terminalPage.contentType) || !options.terminalPage.pageFacts) {
    throw new Error('Pro route graph requires a successful HTML terminal response from preflight');
  }

  const maxPages = Math.max(1, Math.min(500, Math.floor(options.maxPages ?? 100)));
  const maxLanguagePages = Math.max(0, Math.min(maxPages, Math.floor(options.maxLanguagePages ?? 30)));
  const maxDurationMs = Math.max(1_000, Math.min(270_000, Math.floor(options.maxDurationMs ?? 240_000)));
  const deadlineAt = Date.now() + maxDurationMs;
  const nodes = new Map<string, ProGraphNode>();
  const edges: ProGraphEdge[] = [];
  const findings: ProGraphFinding[] = [];
  const addFinding = (finding: ProGraphFinding): void => {
    if (!findings.some((item) => item.code === finding.code && item.from === finding.from && item.to === finding.to)) {
      findings.push(finding);
    }
  };
  const queued = new Set<string>();
  const fetched = new Set<string>();
  const queue: QueueItem[] = [];
  const stopReasons: string[] = [];
  let failedPages = 0;
  let skippedDuplicates = 0;
  const languagePageUrls = new Set<string>();
  let truncated = false;

  const terminal = pageNode(options.terminalPage, 'terminal');
  terminal.kind = 'terminal';
  nodes.set(terminal.url, terminal);
  fetched.add(terminal.url);

  const enqueue = (item: QueueItem): void => {
    const normalized = normalizeHttpUrl(item.url);
    if (!normalized) {
      if (item.from) edges.push({
        from: item.from, to: item.url, relation: item.relation ?? 'url_parent_candidate',
        source: item.source, verification: 'unavailable', details: 'Invalid or credential-bearing URL',
      });
      return;
    }
    if (queued.has(normalized) || fetched.has(normalized)) {
      skippedDuplicates += 1;
      return;
    }
    queued.add(normalized);
    queue.push({ ...item, url: normalized });
  };

  const addEdge = (edge: ProGraphEdge): void => {
    const existing = edges.find((item) => item.from === edge.from && item.to === edge.to &&
      item.relation === edge.relation && item.source === edge.source &&
      item.language === edge.language);
    if (!existing) {
      edges.push(edge);
      return;
    }
    if (edge.verification === 'verified' || edge.verification === 'unavailable' ||
        (existing.verification === 'candidate' && edge.verification === 'declared')) {
      existing.verification = edge.verification;
    }
    if (edge.details) existing.details = edge.details;
  };

  const inspectPage = (page: ProFetchedRoutePage, kind: ProGraphNodeKind, depth: number): void => {
    const node = pageNode(page, kind);
    const nodeUrl = node.url;
    nodes.set(nodeUrl, node);
    if (node.fetchState !== 'verified' || !page.pageFacts) {
      failedPages += 1;
      addFinding({
        code: 'route_page_unavailable',
        severity: 'warning',
        from: page.requestedUrl,
        message: node.failureReason ?? 'Route page could not be verified',
      });
      return;
    }
    if (node.robotsAllowed === false) {
      addFinding({
        code: node.robotsStatus === 'disallowed' ? 'robots_disallowed' : 'robots_policy_unavailable',
        severity: 'warning',
        from: nodeUrl,
        message: node.robotsMatchedRule
          ? 'Robots policy blocks this URL: ' + node.robotsMatchedRule
          : 'Robots policy could not be verified; the page was not fetched',
      });
    }
    if (node.indexable === false) {
      addFinding({
        code: 'route_page_noindex',
        severity: 'warning',
        from: nodeUrl,
        message: 'The discovered route page is marked noindex',
      });
    }

    if ((page.pageFacts.hreflang ?? []).some((alternate) => alternate.resolvedUrl !== null)) {
      languagePageUrls.add(nodeUrl);
    }

    const model = buildProRouteModel({ terminalUrl: nodeUrl, terminalPage: page.pageFacts });
    for (const breadcrumb of model.declaredRoute) {
      addEdge({
        from: nodeUrl, to: breadcrumb.url, relation: 'breadcrumb_parent',
        source: 'breadcrumb', verification: 'declared',
        ...(breadcrumb.label ? { details: breadcrumb.label } : {}),
      });
      enqueue({
        url: breadcrumb.url, kind: 'parent', from: nodeUrl,
        relation: 'breadcrumb_parent', source: 'breadcrumb', depth: depth + 1,
      });
    }

    for (const candidate of model.urlHierarchyCandidates) {
      if (!isWithinSiteScope(candidate, primaryOrigin)) continue;
      addEdge({
        from: nodeUrl, to: candidate, relation: 'url_parent_candidate',
        source: 'url_path', verification: 'candidate',
      });
      enqueue({
        url: candidate, kind: 'parent', from: nodeUrl,
        relation: 'url_parent_candidate', source: 'url_path', depth: depth + 1,
      });
    }

    for (const alternate of model.terminalLanguageAlternates) {
      addEdge({
        from: nodeUrl, to: alternate.url, relation: 'hreflang',
        source: 'hreflang', verification: 'declared', language: alternate.lang,
      });
      const alternateUrl = normalizeHttpUrl(alternate.url);
      if (!alternateUrl || !isWithinSiteScope(alternateUrl, primaryOrigin)) {
        // Keep an external declaration visible as evidence, but never fetch it:
        // Pro is constrained to the root host and its www equivalent.
        const edge = edges.find((item) => item.from === nodeUrl && item.to === alternate.url &&
          item.relation === 'hreflang');
        if (edge) edge.details = 'Declared hreflang target is outside the root/www host scope; it was not fetched';
        if (alternateUrl && !nodes.has(alternateUrl)) {
          nodes.set(alternateUrl, {
            url: alternateUrl, kind: 'language_alternate', requestedUrl: alternateUrl, finalUrl: null,
            status: null, contentType: null, title: null, htmlLang: null, indexable: null,
            robotsAllowed: null, robotsStatus: null, robotsHttpStatus: null, robotsMatchedRule: null,
            canonicalUrl: null, fetchState: 'not_fetched',
            failureReason: 'Not fetched because the target is outside the root/www host scope',
            redirectChain: [],
          });
        }
        continue;
      }
      if (languagePageUrls.has(alternateUrl)) continue;
      if (fetched.has(alternateUrl)) {
        languagePageUrls.add(alternateUrl);
        continue;
      }
      if (queued.has(alternateUrl)) {
        if (languagePageUrls.size < maxLanguagePages) {
          languagePageUrls.add(alternateUrl);
        } else {
          const queuedIndex = queue.findIndex((item) => item.url === alternateUrl);
          if (queuedIndex >= 0) queue.splice(queuedIndex, 1);
          queued.delete(alternateUrl);
          nodes.set(alternateUrl, {
            url: alternateUrl, kind: 'language_alternate', requestedUrl: alternateUrl, finalUrl: null,
            status: null, contentType: null, title: null, htmlLang: null, indexable: null,
            robotsAllowed: null, robotsStatus: null, robotsHttpStatus: null, robotsMatchedRule: null,
            canonicalUrl: null, fetchState: 'not_fetched',
            failureReason: 'Not fetched because the language-page budget was reached',
            redirectChain: [],
          });
          truncated = true;
          stopReasons.push('Language-branch page limit reached');
        }
        continue;
      }
      if (languagePageUrls.size < maxLanguagePages) {
        languagePageUrls.add(alternateUrl);
        enqueue({
          url: alternateUrl, kind: 'language_alternate', from: nodeUrl,
          relation: 'hreflang', source: 'hreflang', language: alternate.lang, depth: depth + 1,
        });
      } else {
        const edge = edges.find((item) => item.from === nodeUrl && item.to === alternate.url &&
          item.relation === 'hreflang');
        if (edge) edge.details = 'Not fetched because the language-page budget was reached';
        truncated = true;
        stopReasons.push('Language-branch page limit reached');
      }
    }

    const canonical = normalizeHttpUrl(page.canonicalUrl ?? page.pageFacts.canonical ?? '');
    if (canonical && canonical !== nodeUrl) {
      addEdge({
        from: nodeUrl, to: canonical, relation: 'canonical',
        source: 'canonical', verification: 'declared',
      });
      if (isWithinSiteScope(canonical, primaryOrigin)) {
        enqueue({
          url: canonical, kind: 'canonical_target', from: nodeUrl,
          relation: 'canonical', source: 'canonical', depth: depth + 1,
        });
      }
    }

    // Parent-to-child links are verified only after both endpoints are fetched.
    for (const parentNode of nodes.values()) {
      if (parentNode.kind !== 'parent' || parentNode.fetchState !== 'verified') continue;
      const parentPage = fetchedPages.get(parentNode.url);
      if (parentPage?.internalLinks.some((link) => normalizeHttpUrl(link) === nodeUrl)) {
        addEdge({
          from: parentNode.url, to: nodeUrl, relation: 'internal_parent_child',
          source: 'internal_link', verification: 'verified',
        });
      }
    }
  };

  const fetchedPages = new Map<string, ProFetchedRoutePage>();
  inspectPage(options.terminalPage, 'terminal', 0);

  while (queue.length > 0) {
    options.signal?.throwIfAborted();
    const item = queue.shift();
    if (!item) continue;
    queued.delete(item.url);
    if (fetched.has(item.url)) continue;
    if (fetched.size >= maxPages) {
      truncated = true;
      stopReasons.push('Maximum fetched-page limit reached');
      queue.unshift(item);
      break;
    }
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      truncated = true;
      stopReasons.push('Execution time budget reached');
      queue.unshift(item);
      break;
    }

    fetched.add(item.url);
    let page: ProFetchedRoutePage;
    const fetchController = new AbortController();
    const timeout = setTimeout(() => fetchController.abort(new Error('Pro route execution time budget reached')), remainingMs);
    const forwardAbort = () => fetchController.abort(options.signal?.reason);
    options.signal?.addEventListener('abort', forwardAbort, { once: true });
    try {
      page = await options.fetchPage(item.url, fetchController.signal);
      if (fetchController.signal.aborted) {
        throw fetchController.signal.reason ?? new Error('Pro route execution time budget reached');
      }
    } catch (error) {
      if (options.signal?.aborted) throw options.signal.reason ?? error;
      if (Date.now() >= deadlineAt) {
        truncated = true;
        stopReasons.push('Execution time budget reached');
        nodes.set(item.url, {
          url: item.url, kind: item.kind, requestedUrl: item.url, finalUrl: null,
          status: null, contentType: null, title: null, htmlLang: null, indexable: null,
          robotsAllowed: null, robotsStatus: null, robotsHttpStatus: null, robotsMatchedRule: null,
          canonicalUrl: null, fetchState: 'not_fetched', failureReason: 'Not fetched because the execution time budget was reached',
          redirectChain: [],
        });
        break;
      }
      const reason = error instanceof Error ? error.message : 'Unknown fetch error';
      nodes.set(item.url, {
        url: item.url, kind: item.kind, requestedUrl: item.url, finalUrl: null,
        status: null, contentType: null, title: null, htmlLang: null, indexable: null,
        robotsAllowed: null, robotsStatus: null, robotsHttpStatus: null, robotsMatchedRule: null,
        canonicalUrl: null, fetchState: 'unavailable', failureReason: reason, redirectChain: [],
      });
      failedPages += 1;
      if (item.from && item.relation) addEdge({
        from: item.from, to: item.url, relation: item.relation,
        source: item.source, verification: 'unavailable', details: reason,
        ...(item.language ? { language: item.language } : {}),
      });
      continue;
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener('abort', forwardAbort);
    }

    fetchedPages.set(normalizeHttpUrl(page.finalUrl) ?? item.url, page);
    inspectPage(page, item.kind, item.depth);

    if (item.from && item.relation) {
      const target = normalizeHttpUrl(page.finalUrl) ?? item.url;
      const success = page.status === 200 && isHtml(page.contentType) && page.pageFacts !== null;
      let verification: ProRouteVerification = success ? 'verified' : 'unavailable';
      let details = page.failureReason ?? undefined;
      if (success && item.relation === 'canonical') {
        if (normalizeHttpUrl(page.finalUrl) !== item.url) {
          verification = 'conflict';
          details = 'Canonical target redirects to ' + page.finalUrl + ' instead of returning 200 at the declared URL';
          addFinding({
            code: 'canonical_target_redirects',
            severity: 'error',
            from: item.from,
            to: target,
            message: details,
          });
        } else if (page.indexable === false) {
          verification = 'conflict';
          details = 'Canonical target returns 200 but is marked noindex';
          addFinding({
            code: 'canonical_target_noindex',
            severity: 'error',
            from: item.from,
            to: target,
            message: details,
          });
        } else if (page.canonicalUrl && normalizeHttpUrl(page.canonicalUrl) !== normalizeHttpUrl(page.finalUrl)) {
          verification = 'conflict';
          details = 'Canonical target declares a different canonical URL';
          addFinding({
            code: 'canonical_target_not_self_canonical',
            severity: 'warning',
            from: item.from,
            to: target,
            message: details,
          });
        }
      }
      if (!success && item.relation === 'canonical') {
        addFinding({
          code: 'canonical_target_unavailable',
          severity: 'error',
          from: item.from,
          to: item.url,
          message: page.failureReason ?? 'Canonical target did not return a parsed HTML 200 response',
        });
      }
      addEdge({
        from: item.from, to: target, relation: item.relation,
        source: item.source, verification,
        ...(item.language ? { language: item.language } : {}),
        ...(details ? { details } : {}),
      });
    }
  }

  // Reconcile parent-to-child links after the complete bounded fetch pass.
  for (const parent of nodes.values()) {
    if (parent.kind !== 'parent' || parent.fetchState !== 'verified') continue;
    const page = fetchedPages.get(parent.url);
    if (!page) continue;
    for (const child of nodes.values()) {
      if (child.url === parent.url || child.fetchState !== 'verified') continue;
      if (page.internalLinks.some((link) => normalizeHttpUrl(link) === child.url)) {
        addEdge({
          from: parent.url, to: child.url, relation: 'internal_parent_child',
          source: 'internal_link', verification: 'verified',
        });
      }
    }
  }

  // A language alternate is only reciprocal when the target explicitly links back
  // using the source page's declared language. Missing return declarations remain
  // unconfirmed rather than being silently treated as valid.
  for (const edge of edges) {
    if (edge.relation !== 'hreflang') continue;
    const sourceNode = nodes.get(edge.from);
    const targetNode = nodes.get(edge.to);
    const targetPage = fetchedPages.get(edge.to);
    if (!targetNode || targetNode.fetchState !== 'verified' || !targetPage?.pageFacts) {
      if (targetNode?.fetchState === 'unavailable') edge.verification = 'unavailable';
      continue;
    }
    const sourceLanguage = sourceNode?.htmlLang?.trim().toLowerCase();
    const reciprocal = (targetPage.pageFacts.hreflang ?? []).some((alternate) =>
      alternate.resolvedUrl !== null &&
      normalizeHttpUrl(alternate.resolvedUrl) === edge.from &&
      languageTagsCompatible(alternate.lang, sourceLanguage),
    );
    edge.verification = reciprocal ? 'verified' : 'not_observed';
    if (!reciprocal) {
      edge.details = 'Target page does not declare a reciprocal hreflang link to the source language';
      addFinding({
        code: 'hreflang_not_reciprocal',
        severity: 'warning',
        from: edge.from,
        to: edge.to,
        message: edge.details,
      });
    }
  }

  // Keep candidates that were not fetched visible in the graph when a budget
  // or cancellation boundary leaves work in the queue.
  for (const item of queue) {
    if (nodes.has(item.url)) continue;
    nodes.set(item.url, {
      url: item.url, kind: item.kind, requestedUrl: item.url, finalUrl: null,
      status: null, contentType: null, title: null, htmlLang: null, indexable: null,
      robotsAllowed: null, robotsStatus: null, robotsHttpStatus: null, robotsMatchedRule: null,
      canonicalUrl: null, fetchState: 'not_fetched', failureReason: 'Not fetched because the traversal budget was reached',
      redirectChain: [],
    });
  }

  return {
    primaryOrigin,
    requestedTerminalUrl,
    terminalUrl,
    nodes: [...nodes.values()],
    edges,
    findings,
    limits: { maxPages, maxLanguagePages, maxDurationMs },
    stats: { fetchedPages: fetched.size, failedPages, skippedDuplicates, truncated },
    stopReasons: [...new Set(stopReasons)],
  };
}
