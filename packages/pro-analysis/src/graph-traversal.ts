import type { AnalyzedPageSnapshot } from '@seo-inspector/analysis-engine';
import {
  isWithinCrawlScope,
  type PageTemplateSignal,
  type RobotsFetchResult,
} from '@seo-inspector/crawler';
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
  xRobotsTag?: string | null;
  /** Shared standard page checks plus the compact context required to resume/report them. */
  pageAnalysis?: AnalyzedPageSnapshot | null;
  internalLinks: readonly string[];
  indexable: boolean | null;
  robotsAllowed?: boolean | null;
  robotsStatus?: string | null;
  robotsHttpStatus?: number | null;
  robotsMatchedRule?: string | null;
  canonicalUrl: string | null;
  redirectChain: readonly { from: string; to: string; status: number }[];
  failureReason?: string | null;
  /** Shared crawler classification evidence; unknown remains explicit. */
  templateSignal?: PageTemplateSignal | null;
}

export type ProGraphNodeKind =
  'terminal' | 'parent' | 'language_alternate' | 'canonical_target' | 'discovered_page';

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
  templateType?: PageTemplateSignal['type'] | null;
  templateConfidence?: number | null;
  templateEvidence?: readonly string[];
  /** Structural fingerprint is retained separately from human-readable evidence. */
  templateFingerprint?: readonly string[];
}

export interface ProGraphEdge {
  from: string;
  to: string;
  relation:
    | 'breadcrumb_parent'
    | 'url_parent_candidate'
    | 'internal_parent_child'
    | 'internal_link'
    | 'sitemap_entry'
    | 'canonical'
    | 'hreflang';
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

export interface ProCrossPageContext {
  sitemapEntries: Array<{
    loc: string;
    sourceSitemap: string;
    alternates?: Array<{ lang: string; href: string }>;
  }>;
  sitemapInventoryComplete: boolean;
  robotsByOrigin: Record<string, RobotsFetchResult>;
  userAgent?: string;
}

export interface ProRouteGraphCheckpoint {
  version: 2;
  primaryOrigin: string;
  requestedTerminalUrl: string;
  terminalUrl: string;
  nodes: ProGraphNode[];
  edges: ProGraphEdge[];
  findings: ProGraphFinding[];
  queue: ProRouteQueueItem[];
  fetchedUrls: string[];
  fetchedPages: ProFetchedRoutePage[];
  failedPages: number;
  skippedDuplicates: number;
  /** Unique in-scope URLs known to belong to a language group. */
  languagePageUrls?: string[];
  /** Remaining URLs reserved by an atomic language group across a worker resume. */
  activeLanguageGroupUrls?: string[];
  /** Number of unique language URLs whose fetch has been attempted. */
  languagePages: number;
  stopReasons: string[];
  resumable: boolean;
  crossPageContext?: ProCrossPageContext;
}

export interface ProRouteGraph {
  primaryOrigin: string;
  requestedTerminalUrl: string;
  terminalUrl: string;
  nodes: ProGraphNode[];
  edges: ProGraphEdge[];
  findings: ProGraphFinding[];
  limits: { maxPages: number; maxLanguagePages: number; maxDurationMs: number };
  stats: {
    fetchedPages: number;
    failedPages: number;
    skippedDuplicates: number;
    truncated: boolean;
  };
  stopReasons: string[];
  checkpoint?: ProRouteGraphCheckpoint;
  crossPageContext?: ProCrossPageContext;
}

export interface ProDiscoverySeed {
  url: string;
  from: string;
  relation: 'sitemap_entry' | 'hreflang';
  source: 'sitemap' | 'hreflang';
  language?: string;
  languageGroupUrls?: readonly string[];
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
  /** Absolute deadline established before Preflight; never reset between stages. */
  deadlineAt?: number;
  signal?: AbortSignal;
  checkpoint?: ProRouteGraphCheckpoint | null;
  discoverySeeds?: readonly ProDiscoverySeed[];
  crossPageContext?: ProCrossPageContext;
}

export interface ProRouteQueueItem {
  url: string;
  kind: ProGraphNodeKind;
  from: string | null;
  relation: ProGraphEdge['relation'] | null;
  source: ProGraphEdge['source'];
  language?: string;
  /** All in-scope URLs in this language group; selection is atomic. */
  languageGroupUrls?: readonly string[];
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
  return isWithinCrawlScope(url, origin);
}

function normalizeLanguageTag(value: string | null | undefined): string | null {
  const language = value?.trim().replace(/_/gu, '-').split('-')[0]?.toLowerCase();
  return language || null;
}

function pageNode(page: ProFetchedRoutePage, kind: ProGraphNodeKind): ProGraphNode {
  const successful =
    page.status === 200 &&
    page.pageFacts !== null &&
    isHtml(page.contentType) &&
    page.pageAnalysis != null;
  return {
    url:
      normalizeHttpUrl(page.finalUrl) ?? normalizeHttpUrl(page.requestedUrl) ?? page.requestedUrl,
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
    failureReason: successful
      ? null
      : (page.failureReason ??
        (page.status !== 200
          ? 'HTTP status ' + page.status
          : !isHtml(page.contentType)
            ? 'Response is not a parsed HTML page'
            : page.pageFacts === null
              ? 'Response could not be parsed into page facts'
              : 'Standard page analysis did not complete')),
    redirectChain: page.redirectChain,
    templateType: page.templateSignal?.type ?? null,
    templateConfidence: page.templateSignal?.confidence ?? null,
    templateEvidence: page.templateSignal?.evidence ?? [],
    templateFingerprint: page.templateSignal?.structuralFingerprint ?? [],
  };
}

/**
 * Returns whether a checkpoint belongs to this exact Pro run and contains the
 * shared standard page-analysis snapshots required for a safe resume.
 */
export function isCompatibleProRouteGraphCheckpoint(
  checkpoint: ProRouteGraphCheckpoint | null | undefined,
  expected: {
    primaryOrigin: string;
    requestedTerminalUrl: string;
    terminalUrl: string;
  },
): checkpoint is ProRouteGraphCheckpoint {
  const requestedTerminalUrl = normalizeHttpUrl(expected.requestedTerminalUrl);
  const terminalUrl = normalizeHttpUrl(expected.terminalUrl);
  if (!checkpoint || !requestedTerminalUrl || !terminalUrl) return false;

  const checkpointHasPageAnalysis = checkpoint.fetchedPages.every(
    (page) => page.pageFacts === null || page.pageAnalysis != null,
  );

  return (
    checkpoint.version === 2 &&
    checkpoint.crossPageContext !== undefined &&
    checkpointHasPageAnalysis &&
    checkpoint.primaryOrigin === new URL(expected.primaryOrigin).origin &&
    checkpoint.requestedTerminalUrl === requestedTerminalUrl &&
    checkpoint.terminalUrl === terminalUrl
  );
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
  if (
    normalizeHttpUrl(options.terminalPage.requestedUrl) !== requestedTerminalUrl ||
    options.preflight.terminalStatus !== 200 ||
    options.terminalPage.status !== 200 ||
    !isHtml(options.terminalPage.contentType) ||
    !options.terminalPage.pageFacts ||
    !options.terminalPage.pageAnalysis
  ) {
    throw new Error(
      'Pro route graph requires a successful HTML terminal response from preflight with standard page analysis',
    );
  }

  const maxPages = Math.max(1, Math.min(500, Math.floor(options.maxPages ?? 100)));
  const maxLanguagePages = Math.max(
    0,
    Math.min(maxPages, 500, Math.floor(options.maxLanguagePages ?? 30)),
  );
  const maxDurationMs = Math.max(
    1,
    Math.min(270_000, Math.floor(options.maxDurationMs ?? 240_000)),
  );
  const deadlineAt = options.deadlineAt ?? Date.now() + maxDurationMs;
  // A checkpoint from before standard page analysis must be rebuilt: its parsed
  // page facts cannot recreate the full CheckContext or standard check results.
  const saved = isCompatibleProRouteGraphCheckpoint(options.checkpoint, {
    primaryOrigin,
    requestedTerminalUrl,
    terminalUrl,
  })
    ? options.checkpoint
    : null;
  let crossPageContext: ProCrossPageContext;
  if (options.crossPageContext) {
    crossPageContext = options.crossPageContext;
  } else if (saved?.crossPageContext) {
    crossPageContext = saved.crossPageContext;
  } else {
    crossPageContext = {
      sitemapEntries: [],
      sitemapInventoryComplete: false,
      robotsByOrigin: {},
    };
  }
  const nodes = new Map<string, ProGraphNode>((saved?.nodes ?? []).map((node) => [node.url, node]));
  // Budget-skipped language variants remain excluded when other pages rediscover them,
  // including after a checkpoint resume.
  const skippedLanguageGroupUrls = new Set(
    [...nodes.values()]
      .filter(
        (node) =>
          node.fetchState === 'not_fetched' &&
          node.failureReason?.startsWith('Not fetched because the complete language group'),
      )
      .map((node) => node.url),
  );
  const edges: ProGraphEdge[] = [...(saved?.edges ?? [])];
  const findings: ProGraphFinding[] = [...(saved?.findings ?? [])];
  const addFinding = (finding: ProGraphFinding): void => {
    if (
      !findings.some(
        (item) =>
          item.code === finding.code && item.from === finding.from && item.to === finding.to,
      )
    ) {
      findings.push(finding);
    }
  };
  const queue: ProRouteQueueItem[] = [...(saved?.queue ?? [])];
  const queued = new Set<string>(queue.map((item) => item.url));
  const fetched = new Set<string>(saved?.fetchedUrls ?? []);
  const legacyLanguageUrls = [
    ...(saved?.edges ?? []).filter((edge) => edge.relation === 'hreflang').map((edge) => edge.to),
    ...(saved?.queue ?? []).flatMap((item) => [
      ...(item.languageGroupUrls ?? []),
      ...(item.relation === 'hreflang' ? [item.url] : []),
    ]),
  ];
  const languagePageUrls = new Set(
    (saved?.languagePageUrls ?? legacyLanguageUrls)
      .map(normalizeHttpUrl)
      .filter((url): url is string => url !== null && isSameOrigin(url, primaryOrigin)),
  );
  const activeLanguageGroupUrls = new Set(
    (saved?.activeLanguageGroupUrls ?? [])
      .map(normalizeHttpUrl)
      .filter((url): url is string => url !== null && isSameOrigin(url, primaryOrigin)),
  );
  const fetchedLanguagePageCount = (): number =>
    [...languagePageUrls].filter((url) => fetched.has(url)).length;
  const stopReasons: string[] = [...(saved?.stopReasons ?? [])];
  let failedPages = saved?.failedPages ?? 0;
  let skippedDuplicates = saved?.skippedDuplicates ?? 0;

  const terminal = pageNode(options.terminalPage, 'terminal');
  terminal.kind = 'terminal';
  if (!saved) {
    nodes.set(terminal.url, terminal);
    fetched.add(requestedTerminalUrl);
  }

  const registerLanguageUrls = (urls: readonly string[]): string[] => {
    const normalizedUrls = [
      ...new Set(
        urls
          .map(normalizeHttpUrl)
          .filter((url): url is string => url !== null && isSameOrigin(url, primaryOrigin)),
      ),
    ];
    for (const url of normalizedUrls) languagePageUrls.add(url);
    return normalizedUrls;
  };

  const ensureLanguageGroupQueued = (
    groupUrls: readonly string[],
    sourceItem: ProRouteQueueItem,
    includeCurrent: boolean,
  ): void => {
    for (const url of groupUrls) {
      if (
        fetched.has(url) ||
        skippedLanguageGroupUrls.has(url) ||
        (url === sourceItem.url && !includeCurrent)
      ) {
        continue;
      }
      const existing = queue.find((queuedItem) => queuedItem.url === url);
      if (existing) {
        existing.languageGroupUrls = [
          ...new Set([...(existing.languageGroupUrls ?? []), ...groupUrls]),
        ];
        continue;
      }
      const hreflangEdge = edges.find((edge) => edge.relation === 'hreflang' && edge.to === url);
      const generated: ProRouteQueueItem =
        url === sourceItem.url
          ? { ...sourceItem, languageGroupUrls: groupUrls }
          : {
              url,
              kind: 'language_alternate',
              from: hreflangEdge?.from ?? sourceItem.from ?? sourceItem.url,
              relation: 'hreflang',
              source: 'hreflang',
              ...(hreflangEdge?.language ? { language: hreflangEdge.language } : {}),
              languageGroupUrls: groupUrls,
              depth: sourceItem.depth,
            };
      queue.push(generated);
      queued.add(url);
    }
  };

  const markLanguageGroupNotFetched = (
    groupUrls: readonly string[],
    sourceItem: ProRouteQueueItem,
    reason: string,
  ): void => {
    const groupUrlSet = new Set(groupUrls);
    for (const url of groupUrls) {
      if (fetched.has(url)) continue;
      const queuedItem = queue.find((candidate) => candidate.url === url);
      const kind =
        queuedItem?.kind ?? (url === sourceItem.url ? sourceItem.kind : 'language_alternate');
      skippedLanguageGroupUrls.add(url);
      nodes.set(url, {
        url,
        kind,
        requestedUrl: url,
        finalUrl: null,
        status: null,
        contentType: null,
        title: null,
        htmlLang: null,
        indexable: null,
        robotsAllowed: null,
        robotsStatus: null,
        robotsHttpStatus: null,
        robotsMatchedRule: null,
        canonicalUrl: null,
        fetchState: 'not_fetched',
        failureReason: reason,
        redirectChain: [],
        templateType: null,
        templateConfidence: null,
        templateEvidence: [],
      });
      activeLanguageGroupUrls.delete(url);
      queued.delete(url);
    }

    // Skip the complete group atomically and keep it out of the resume queue.
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      if (groupUrlSet.has(queue[index]!.url)) queue.splice(index, 1);
    }
  };

  const enqueue = (item: ProRouteQueueItem): void => {
    const normalized = normalizeHttpUrl(item.url);
    if (!normalized) {
      if (item.from)
        edges.push({
          from: item.from,
          to: item.url,
          relation: item.relation ?? 'url_parent_candidate',
          source: item.source,
          verification: 'unavailable',
          details: 'Invalid or credential-bearing URL',
        });
      return;
    }
    const languageGroupUrls = item.languageGroupUrls?.length
      ? registerLanguageUrls(item.languageGroupUrls)
      : item.relation === 'hreflang'
        ? registerLanguageUrls([normalized])
        : undefined;
    if (item.relation === 'hreflang') languagePageUrls.add(normalized);

    if (skippedLanguageGroupUrls.has(normalized)) {
      if (languageGroupUrls?.length) {
        const reason =
          nodes.get(normalized)?.failureReason ??
          'Not fetched because the complete language group exceeded the available budget';
        markLanguageGroupNotFetched(languageGroupUrls, item, reason);
      }
      skippedDuplicates += 1;
      return;
    }

    if (queued.has(normalized)) {
      const existing = queue.find((queuedItem) => queuedItem.url === normalized);
      if (existing && languageGroupUrls?.length) {
        existing.languageGroupUrls = [
          ...new Set([...(existing.languageGroupUrls ?? []), ...languageGroupUrls]),
        ];
      }
      if (existing && item.relation === 'hreflang') {
        existing.relation = item.relation;
        existing.source = item.source;
        existing.kind = 'language_alternate';
        if (item.language) existing.language = item.language;
      }
      skippedDuplicates += 1;
      return;
    }
    if (fetched.has(normalized)) {
      skippedDuplicates += 1;
      return;
    }
    queued.add(normalized);
    queue.push({
      ...item,
      url: normalized,
      ...(languageGroupUrls?.length ? { languageGroupUrls } : {}),
    });
  };

  const addEdge = (edge: ProGraphEdge): void => {
    const existing = edges.find(
      (item) =>
        item.from === edge.from &&
        item.to === edge.to &&
        item.relation === edge.relation &&
        item.source === edge.source &&
        item.language === edge.language,
    );
    if (!existing) {
      edges.push(edge);
      return;
    }
    if (
      edge.verification === 'verified' ||
      edge.verification === 'unavailable' ||
      (existing.verification === 'candidate' && edge.verification === 'declared')
    ) {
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
        code:
          node.robotsStatus === 'disallowed' ? 'robots_disallowed' : 'robots_policy_unavailable',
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

    const model = buildProRouteModel({ terminalUrl: nodeUrl, terminalPage: page.pageFacts });
    for (const breadcrumb of model.declaredRoute) {
      addEdge({
        from: nodeUrl,
        to: breadcrumb.url,
        relation: 'breadcrumb_parent',
        source: 'breadcrumb',
        verification: 'declared',
        ...(breadcrumb.label ? { details: breadcrumb.label } : {}),
      });
      enqueue({
        url: breadcrumb.url,
        kind: 'parent',
        from: nodeUrl,
        relation: 'breadcrumb_parent',
        source: 'breadcrumb',
        depth: depth + 1,
      });
    }

    for (const candidate of model.urlHierarchyCandidates) {
      if (!isSameOrigin(candidate, primaryOrigin)) continue;
      addEdge({
        from: nodeUrl,
        to: candidate,
        relation: 'url_parent_candidate',
        source: 'url_path',
        verification: 'candidate',
      });
      enqueue({
        url: candidate,
        kind: 'parent',
        from: nodeUrl,
        relation: 'url_parent_candidate',
        source: 'url_path',
        depth: depth + 1,
      });
    }

    const inScopeLanguageAlternates = model.terminalLanguageAlternates.filter((alternate) =>
      isSameOrigin(alternate.url, primaryOrigin),
    );
    const languageGroupUrls = inScopeLanguageAlternates.length
      ? registerLanguageUrls([
          normalizeHttpUrl(page.requestedUrl) ?? nodeUrl,
          ...inScopeLanguageAlternates.map((alternate) => alternate.url),
        ])
      : [];
    for (const alternate of model.terminalLanguageAlternates) {
      addEdge({
        from: nodeUrl,
        to: alternate.url,
        relation: 'hreflang',
        source: 'hreflang',
        verification: 'declared',
        language: alternate.lang,
      });
      if (isSameOrigin(alternate.url, primaryOrigin)) {
        enqueue({
          url: alternate.url,
          kind: 'language_alternate',
          from: nodeUrl,
          relation: 'hreflang',
          source: 'hreflang',
          language: alternate.lang,
          languageGroupUrls,
          depth: depth + 1,
        });
      } else {
        addEdge({
          from: nodeUrl,
          to: alternate.url,
          relation: 'hreflang',
          source: 'hreflang',
          verification: 'unavailable',
          language: alternate.lang,
          details: 'Hreflang target is outside the root/www site scope and was not fetched',
        });
      }
    }

    for (const linkedUrl of page.internalLinks) {
      const normalizedLink = normalizeHttpUrl(linkedUrl);
      if (
        !normalizedLink ||
        normalizedLink === nodeUrl ||
        !isSameOrigin(normalizedLink, primaryOrigin)
      ) {
        continue;
      }
      addEdge({
        from: nodeUrl,
        to: normalizedLink,
        relation: 'internal_link',
        source: 'internal_link',
        verification: 'candidate',
      });
      enqueue({
        url: normalizedLink,
        kind: 'discovered_page',
        from: nodeUrl,
        relation: 'internal_link',
        source: 'internal_link',
        depth: depth + 1,
      });
    }

    const canonical = normalizeHttpUrl(page.canonicalUrl ?? page.pageFacts.canonical ?? '');
    if (canonical && canonical !== nodeUrl) {
      addEdge({
        from: nodeUrl,
        to: canonical,
        relation: 'canonical',
        source: 'canonical',
        verification: 'declared',
      });
      if (isSameOrigin(canonical, primaryOrigin)) {
        enqueue({
          url: canonical,
          kind: 'canonical_target',
          from: nodeUrl,
          relation: 'canonical',
          source: 'canonical',
          depth: depth + 1,
        });
      }
    }

    // Parent-to-child links are verified only after both endpoints are fetched.
    for (const parentNode of nodes.values()) {
      if (parentNode.kind !== 'parent' || parentNode.fetchState !== 'verified') continue;
      const parentPage = getFetchedPage(parentNode.url);
      if (parentPage?.internalLinks.some((link) => normalizeHttpUrl(link) === nodeUrl)) {
        addEdge({
          from: parentNode.url,
          to: nodeUrl,
          relation: 'internal_parent_child',
          source: 'internal_link',
          verification: 'verified',
        });
      }
    }
  };

  // Requested URLs identify fetch attempts; multiple requests may converge on one final URL.
  const fetchedPages = new Map<string, ProFetchedRoutePage>(
    (saved?.fetchedPages ?? []).map((page) => [page.requestedUrl, page]),
  );
  const getFetchedPage = (url: string): ProFetchedRoutePage | undefined =>
    fetchedPages.get(url) ??
    [...fetchedPages.values()].find((page) => normalizeHttpUrl(page.finalUrl) === url);
  if (!saved) {
    fetchedPages.set(options.terminalPage.requestedUrl, options.terminalPage);
    inspectPage(options.terminalPage, 'terminal', 0);
    for (const seed of options.discoverySeeds ?? []) {
      if (seed.languageGroupUrls?.length) registerLanguageUrls(seed.languageGroupUrls);
      const normalizedSeed = normalizeHttpUrl(seed.url);
      const normalizedSource = normalizeHttpUrl(seed.from);
      if (!normalizedSeed || !normalizedSource || !isSameOrigin(normalizedSeed, primaryOrigin)) {
        if (normalizedSource) {
          addEdge({
            from: normalizedSource,
            to: seed.url,
            relation: seed.relation,
            source: seed.source,
            verification: 'unavailable',
            ...(seed.language ? { language: seed.language } : {}),
            details: 'Discovery target is invalid or outside the root/www site scope',
          });
        }
        continue;
      }
      addEdge({
        from: normalizedSource,
        to: normalizedSeed,
        relation: seed.relation,
        source: seed.source,
        verification: 'declared',
        ...(seed.language ? { language: seed.language } : {}),
      });
      enqueue({
        url: normalizedSeed,
        kind: seed.relation === 'hreflang' ? 'language_alternate' : 'discovered_page',
        from: normalizedSource,
        relation: seed.relation,
        source: seed.source,
        ...(seed.language ? { language: seed.language } : {}),
        ...(seed.languageGroupUrls ? { languageGroupUrls: seed.languageGroupUrls } : {}),
        depth: 1,
      });
    }
  }

  while (queue.length > 0) {
    options.signal?.throwIfAborted();
    queue.sort((left, right) => {
      const priority = (candidate: ProRouteQueueItem): number => {
        if (activeLanguageGroupUrls.has(candidate.url)) return 1_000;
        if ((candidate.languageGroupUrls?.length ?? 0) > 1) return 110;
        if (candidate.relation === 'hreflang') return 100;
        if (candidate.relation === 'breadcrumb_parent') return 90;
        if (candidate.relation === 'sitemap_entry') return 80;
        if (candidate.relation === 'internal_link') return 50;
        if (candidate.relation === 'url_parent_candidate') return 40;
        if (candidate.relation === 'canonical') return 30;
        return 0;
      };
      return (
        priority(right) - priority(left) ||
        left.depth - right.depth ||
        left.url.localeCompare(right.url)
      );
    });
    const item = queue.shift();
    if (!item) continue;
    queued.delete(item.url);
    if (fetched.has(item.url)) {
      activeLanguageGroupUrls.delete(item.url);
      continue;
    }

    const groupUrls = item.languageGroupUrls?.length
      ? registerLanguageUrls(item.languageGroupUrls)
      : languagePageUrls.has(item.url) || item.relation === 'hreflang'
        ? registerLanguageUrls([item.url])
        : [];
    const groupPending = groupUrls.filter((url) => !fetched.has(url));
    const previouslySkippedUrl = groupPending.find((url) => skippedLanguageGroupUrls.has(url));
    if (previouslySkippedUrl) {
      const reason =
        nodes.get(previouslySkippedUrl)?.failureReason ??
        'Not fetched because the complete language group exceeded the available budget';
      markLanguageGroupNotFetched(groupPending, item, reason);
      continue;
    }
    if (groupPending.length > 0 && !activeLanguageGroupUrls.has(item.url)) {
      ensureLanguageGroupQueued(groupPending, item, false);
      if (fetched.size + groupPending.length > maxPages) {
        const reason =
          'Not fetched because the complete language group does not fit in the remaining total-page budget';
        stopReasons.push('A complete language group does not fit in the remaining page budget');
        markLanguageGroupNotFetched(groupPending, item, reason);
        continue;
      }
      const pendingLanguagePages = groupPending.filter((url) => languagePageUrls.has(url)).length;
      if (fetchedLanguagePageCount() + pendingLanguagePages > maxLanguagePages) {
        const reason =
          'Not fetched because the complete language group does not fit in the remaining language-page budget';
        stopReasons.push(
          'A complete language group does not fit in the remaining language-page budget',
        );
        markLanguageGroupNotFetched(groupPending, item, reason);
        continue;
      }
      for (const url of groupPending) activeLanguageGroupUrls.add(url);
    }

    if (fetched.size >= maxPages) {
      stopReasons.push('Maximum fetched-page limit reached');
      queue.unshift(item);
      break;
    }
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      stopReasons.push('Execution time budget reached');
      queue.unshift(item);
      break;
    }

    nodes.delete(item.url);
    let page: ProFetchedRoutePage;
    const fetchController = new AbortController();
    const timeout = setTimeout(
      () => fetchController.abort(new Error('Pro route execution time budget reached')),
      remainingMs,
    );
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
        stopReasons.push('Execution time budget reached');
        queue.unshift(item);
        queued.add(item.url);
        nodes.set(item.url, {
          url: item.url,
          kind: item.kind,
          requestedUrl: item.url,
          finalUrl: null,
          status: null,
          contentType: null,
          title: null,
          htmlLang: null,
          indexable: null,
          robotsAllowed: null,
          robotsStatus: null,
          robotsHttpStatus: null,
          robotsMatchedRule: null,
          canonicalUrl: null,
          fetchState: 'not_fetched',
          failureReason: 'Not fetched because the execution time budget was reached',
          redirectChain: [],
          templateType: null,
          templateConfidence: null,
          templateEvidence: [],
        });
        break;
      }
      fetched.add(item.url);
      activeLanguageGroupUrls.delete(item.url);
      const reason = error instanceof Error ? error.message : 'Unknown fetch error';
      nodes.set(item.url, {
        url: item.url,
        kind: item.kind,
        requestedUrl: item.url,
        finalUrl: null,
        status: null,
        contentType: null,
        title: null,
        htmlLang: null,
        indexable: null,
        robotsAllowed: null,
        robotsStatus: null,
        robotsHttpStatus: null,
        robotsMatchedRule: null,
        canonicalUrl: null,
        fetchState: 'unavailable',
        failureReason: reason,
        redirectChain: [],
        templateType: null,
        templateConfidence: null,
        templateEvidence: [],
      });
      failedPages += 1;
      if (item.from && item.relation)
        addEdge({
          from: item.from,
          to: item.url,
          relation: item.relation,
          source: item.source,
          verification: 'unavailable',
          details: reason,
          ...(item.language ? { language: item.language } : {}),
        });
      continue;
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener('abort', forwardAbort);
    }

    fetched.add(item.url);
    activeLanguageGroupUrls.delete(item.url);
    fetchedPages.set(page.requestedUrl, page);
    inspectPage(page, item.kind, item.depth);

    if (item.from && item.relation) {
      const target = normalizeHttpUrl(page.finalUrl) ?? item.url;
      const success =
        page.status === 200 &&
        isHtml(page.contentType) &&
        page.pageFacts !== null &&
        page.pageAnalysis != null;
      let verification: ProRouteVerification = success ? 'verified' : 'unavailable';
      let details =
        page.failureReason ??
        (page.status === 200 &&
        isHtml(page.contentType) &&
        page.pageFacts !== null &&
        !page.pageAnalysis
          ? 'Standard page analysis did not complete'
          : undefined);
      if (success && item.relation === 'canonical') {
        if (normalizeHttpUrl(page.finalUrl) !== item.url) {
          verification = 'conflict';
          details =
            'Canonical target redirects to ' +
            page.finalUrl +
            ' instead of returning 200 at the declared URL';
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
        } else if (
          page.canonicalUrl &&
          normalizeHttpUrl(page.canonicalUrl) !== normalizeHttpUrl(page.finalUrl)
        ) {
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
          message:
            page.failureReason ??
            (page.status === 200 && isHtml(page.contentType) && page.pageFacts !== null
              ? 'Canonical target standard page analysis did not complete'
              : 'Canonical target did not return a parsed HTML 200 response'),
        });
      }
      addEdge({
        from: item.from,
        to: target,
        relation: item.relation,
        source: item.source,
        verification,
        ...(item.language ? { language: item.language } : {}),
        ...(details ? { details } : {}),
      });
    }
  }

  // Reconcile parent-to-child links after the complete bounded fetch pass.
  for (const parent of nodes.values()) {
    if (parent.kind !== 'parent' || parent.fetchState !== 'verified') continue;
    const page = getFetchedPage(parent.url);
    if (!page) continue;
    for (const child of nodes.values()) {
      if (child.url === parent.url || child.fetchState !== 'verified') continue;
      if (page.internalLinks.some((link) => normalizeHttpUrl(link) === child.url)) {
        addEdge({
          from: parent.url,
          to: child.url,
          relation: 'internal_parent_child',
          source: 'internal_link',
          verification: 'verified',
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
    const targetPage = getFetchedPage(edge.to);
    if (!targetNode || targetNode.fetchState !== 'verified' || !targetPage?.pageFacts) {
      if (targetNode?.fetchState === 'unavailable') edge.verification = 'unavailable';
      continue;
    }
    const sourceLanguage = normalizeLanguageTag(sourceNode?.htmlLang);
    const reciprocal =
      sourceLanguage !== null &&
      (targetPage.pageFacts.hreflang ?? []).some(
        (alternate) =>
          alternate.resolvedUrl !== null &&
          normalizeHttpUrl(alternate.resolvedUrl) === edge.from &&
          normalizeLanguageTag(alternate.lang) === sourceLanguage,
      );
    edge.verification = reciprocal ? 'verified' : 'not_observed';
    if (!reciprocal) {
      edge.details =
        'Target page does not declare a reciprocal hreflang link to the source language';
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
      url: item.url,
      kind: item.kind,
      requestedUrl: item.url,
      finalUrl: null,
      status: null,
      contentType: null,
      title: null,
      htmlLang: null,
      indexable: null,
      robotsAllowed: null,
      robotsStatus: null,
      robotsHttpStatus: null,
      robotsMatchedRule: null,
      canonicalUrl: null,
      fetchState: 'not_fetched',
      failureReason: 'Not fetched because the traversal budget was reached',
      redirectChain: [],
      templateType: null,
      templateConfidence: null,
      templateEvidence: [],
    });
  }

  const resumableStopReasons = stopReasons.filter(
    (reason) => reason !== 'Execution time budget reached',
  );
  const checkpoint: ProRouteGraphCheckpoint = {
    version: 2,
    primaryOrigin,
    requestedTerminalUrl,
    terminalUrl,
    nodes: [...nodes.values()],
    edges,
    findings,
    queue: [...queue],
    fetchedUrls: [...fetched],
    fetchedPages: [...fetchedPages.values()],
    failedPages,
    skippedDuplicates,
    languagePageUrls: [...languagePageUrls],
    activeLanguageGroupUrls: [...activeLanguageGroupUrls],
    languagePages: fetchedLanguagePageCount(),
    stopReasons: resumableStopReasons,
    resumable: queue.length > 0 && fetched.size < maxPages,
    crossPageContext,
  };

  return {
    primaryOrigin,
    requestedTerminalUrl,
    terminalUrl,
    nodes: [...nodes.values()],
    edges,
    findings,
    limits: { maxPages, maxLanguagePages, maxDurationMs },
    stats: {
      fetchedPages: fetched.size,
      failedPages,
      skippedDuplicates,
      truncated: queue.length > 0 || stopReasons.length > 0,
    },
    stopReasons: [...new Set(stopReasons)],
    checkpoint,
    crossPageContext,
  };
}
