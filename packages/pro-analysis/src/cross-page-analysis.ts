import {
  analyzeSeoRelationshipDependencies,
  analyzeUrlRelationships,
  type RelationshipPageSnapshot,
} from '@seo-inspector/analysis-engine';
import { normalizeUrl } from '@seo-inspector/crawler';
import type { ProGraphEdge, ProGraphNode, ProRouteGraph } from './graph-traversal.js';

type RelationshipCheck = ReturnType<typeof analyzeUrlRelationships>[number];

export interface ProSitemapPresence {
  url: string;
  status: 'present' | 'missing' | 'unverified';
  matchingSitemapUrls: string[];
  sourceSitemaps: string[];
}

export interface ProPageAnalysisCoverage {
  fetchedPages: number;
  analyzedPages: number;
  incompletePages: number;
  relationshipFactsPages: number;
  unavailablePages: number;
}

export interface ProRelationshipEvidence {
  from: string;
  to: string;
  relation: ProGraphEdge['relation'];
  source: ProGraphEdge['source'];
  verification: ProGraphEdge['verification'];
  sourceState: ProGraphNode['fetchState'] | 'not_observed';
  targetState: ProGraphNode['fetchState'] | 'not_observed';
  targetFinalUrl: string | null;
  targetHttpStatus: number | null;
  targetIndexable: boolean | null;
  targetCanonicalUrl: string | null;
  targetHtmlLang: string | null;
  language: string | null;
  details: string | null;
}

export interface ProCrossPageAnalysisResult {
  status: 'completed' | 'partial' | 'insufficient_data';
  /** Pages whose shared standard Page Analysis completed, not merely pages with parsed facts. */
  analyzedPages: number;
  totalFindings: number;
  checkResults: RelationshipCheck[];
  sitemapInventoryComplete: boolean;
  sitemapPresence: ProSitemapPresence[];
  robotsOrigins: number;
  pageAnalysisCoverage: ProPageAnalysisCoverage;
  /** Discovery graph evidence enriched with the observed state of both endpoints. */
  relationshipEvidence: ProRelationshipEvidence[];
}

function toRelationshipPageSnapshot(
  page: NonNullable<ProRouteGraph['checkpoint']>['fetchedPages'][number],
): RelationshipPageSnapshot {
  const facts = page.pageFacts;
  const analyzedPage = page.pageAnalysis?.context.page;
  let parsed: RelationshipPageSnapshot['parsed'] = null;
  if (facts || analyzedPage) {
    let canonical = facts?.canonical ?? null;
    let htmlLang = facts?.htmlLang ?? null;
    let metaRobots = facts?.metaRobots ?? null;
    const hreflang = facts?.hreflang ?? [];
    let metadataTraversalTruncated = facts?.metadataTraversalComplete !== true;
    if (analyzedPage) {
      // The shared Page Analysis context is authoritative when available.
      // Compact Discovery facts are a fallback for incomplete legacy snapshots.
      canonical = analyzedPage.canonical;
      htmlLang = analyzedPage.htmlLang ?? null;
      metaRobots = analyzedPage.metaRobots;
      metadataTraversalTruncated =
        analyzedPage.diagnostics.metadataTraversalTruncated ?? metadataTraversalTruncated;
    }
    const resolvedHreflang = analyzedPage?.hreflang ?? hreflang;
    parsed = {
      canonical,
      hreflang: resolvedHreflang.map((alternate) => ({
        lang: alternate.lang,
        href: alternate.href ?? alternate.resolvedUrl ?? '',
        resolvedUrl: alternate.resolvedUrl,
      })),
      htmlLang,
      metaRobots,
      links: (facts?.links ?? []).map((link) => ({
        href: link.href,
        resolvedUrl: link.resolvedUrl,
        text: link.text,
        isInternal: link.isInternal,
      })),
      semanticStructure: { metadataTraversalTruncated },
    };
  }
  return {
    requestedUrl: page.requestedUrl,
    finalUrl: page.finalUrl,
    status: page.status,
    contentType: page.contentType,
    xRobotsTag: page.xRobotsTag ?? null,
    redirectChain: page.redirectChain,
    parsed,
    error: page.failureReason ?? null,
  };
}

function safeNormalizeUrl(value: string): string | null {
  try {
    return normalizeUrl(value);
  } catch {
    return null;
  }
}

function indexNodes(graph: ProRouteGraph): Map<string, ProGraphNode> {
  const index = new Map<string, ProGraphNode>();
  for (const node of graph.nodes) {
    for (const alias of [node.url, node.requestedUrl, node.finalUrl ?? '']) {
      const normalized = alias ? safeNormalizeUrl(alias) : null;
      if (normalized) index.set(normalized, node);
    }
    for (const hop of node.redirectChain) {
      for (const alias of [hop.from, hop.to]) {
        const normalized = safeNormalizeUrl(alias);
        if (normalized) index.set(normalized, node);
      }
    }
  }
  return index;
}

function relatedGraphEvidence(
  check: RelationshipCheck,
  relationshipEvidence: readonly ProRelationshipEvidence[],
): ProRelationshipEvidence[] {
  const evidence = check.evidence;
  const urls = [
    check.url,
    ...[
      'sourceUrl',
      'targetUrl',
      'targetFinalUrl',
      'canonicalUrl',
      'canonicalFinalUrl',
      'hreflangUrl',
      'redirectedUrl',
      'finalUrl',
      'expectedSourceUrl',
    ].flatMap((key) => (typeof evidence[key] === 'string' ? [evidence[key] as string] : [])),
    ...(Array.isArray(evidence.references)
      ? evidence.references.flatMap((reference) =>
          reference && typeof reference === 'object'
            ? [
                (reference as Record<string, unknown>).sourceUrl,
                (reference as Record<string, unknown>).declaredUrl,
                (reference as Record<string, unknown>).targetUrl,
              ].filter((value): value is string => typeof value === 'string')
            : [],
        )
      : []),
  ];
  const identities = new Set(
    urls.map(safeNormalizeUrl).filter((value): value is string => value !== null),
  );
  return relationshipEvidence.filter(
    (relationship) =>
      identities.has(safeNormalizeUrl(relationship.from) ?? '') &&
      identities.has(safeNormalizeUrl(relationship.to) ?? ''),
  );
}

function toRelationshipEvidence(graph: ProRouteGraph): ProRelationshipEvidence[] {
  const nodesByAlias = indexNodes(graph);
  const findNode = (url: string): ProGraphNode | undefined => {
    const normalized = safeNormalizeUrl(url);
    return normalized ? nodesByAlias.get(normalized) : undefined;
  };
  return graph.edges
    .map((edge) => {
      const source = findNode(edge.from);
      const target = findNode(edge.to);
      const sourceState: ProRelationshipEvidence['sourceState'] =
        source?.fetchState ?? 'not_observed';
      const targetState: ProRelationshipEvidence['targetState'] =
        target?.fetchState ?? 'not_observed';
      return {
        from: edge.from,
        to: edge.to,
        relation: edge.relation,
        source: edge.source,
        verification: edge.verification,
        sourceState,
        targetState,
        targetFinalUrl: target?.finalUrl ?? null,
        targetHttpStatus: target?.status ?? null,
        targetIndexable: target?.indexable ?? null,
        targetCanonicalUrl: target?.canonicalUrl ?? null,
        targetHtmlLang: target?.htmlLang ?? null,
        language: edge.language ?? null,
        details: edge.details ?? null,
      };
    })
    .sort(
      (left, right) =>
        left.from.localeCompare(right.from) ||
        left.relation.localeCompare(right.relation) ||
        left.to.localeCompare(right.to) ||
        left.source.localeCompare(right.source),
    );
}

/**
 * Runs the shared relationship analyzers over the bounded Pro page snapshots.
 * Full shared Page Analysis context supplies normalized page facts; Discovery
 * graph edges supply relationship provenance and endpoint verification state.
 * It never fetches URLs: unknown or unfetched targets remain unknown evidence.
 */
export function analyzeProCrossPageRelationships(graph: ProRouteGraph): ProCrossPageAnalysisResult {
  const fetchedPages = graph.checkpoint?.fetchedPages ?? [];
  const pages = fetchedPages.map(toRelationshipPageSnapshot);
  const context = graph.crossPageContext ?? graph.checkpoint?.crossPageContext;
  const sitemapEntries = context?.sitemapEntries ?? [];
  const sitemapInventoryComplete = context?.sitemapInventoryComplete ?? false;
  const robotsByOrigin = context?.robotsByOrigin ?? {};
  // Pro uses sitemap exclusively for selected-page membership. Do not pass
  // its inventory into shared relationship analyzers, which also evaluate
  // sitemap redirects, noindex, canonical and xhtml:link consistency.
  const sitemapPresence = graph.nodes.map((node): ProSitemapPresence => {
    const aliases = new Set(
      [
        node.url,
        node.requestedUrl,
        node.finalUrl ?? '',
        ...node.redirectChain.flatMap((hop) => [hop.from, hop.to]),
      ]
        .map((value) => (value ? safeNormalizeUrl(value) : null))
        .filter((value): value is string => value !== null),
    );
    const matchingEntries = sitemapEntries.filter((entry) => {
      const normalized = safeNormalizeUrl(entry.loc);
      return normalized !== null && aliases.has(normalized);
    });
    return {
      url: node.url,
      status:
        matchingEntries.length > 0
          ? 'present'
          : sitemapInventoryComplete
            ? 'missing'
            : 'unverified',
      matchingSitemapUrls: matchingEntries.map((entry) => entry.loc),
      sourceSitemaps: [...new Set(matchingEntries.map((entry) => entry.sourceSitemap))],
    };
  });
  const input = {
    startUrl: graph.primaryOrigin,
    pages,
    // Sitemap is deliberately not passed to shared relationship checks.
    // Pro reports only membership of selected Discovery nodes.
    sitemapEntries: [],
    ...(Object.keys(robotsByOrigin).length > 0 ? { robotsByOrigin } : {}),
    ...(context?.userAgent ? { userAgent: context.userAgent } : {}),
  };
  const sitemapPresenceChecks: RelationshipCheck[] = sitemapPresence.map((item) => ({
    check: 'pro_sitemap_presence',
    category: 'sitemap',
    scope: 'page',
    severity: 'notice',
    status:
      item.status === 'present'
        ? 'passed'
        : item.status === 'missing'
          ? 'failed'
          : 'insufficient_data',
    url: item.url,
    message:
      item.status === 'present'
        ? 'Сторінка присутня в sitemap'
        : item.status === 'missing'
          ? 'Сторінка відсутня в sitemap'
          : 'Не вдалося підтвердити наявність сторінки в sitemap',
    recommendation:
      item.status === 'missing'
        ? 'Додайте URL до sitemap, якщо сторінка має бути доступною для індексації.'
        : null,
    evidence: {
      matchingSitemapUrls: item.matchingSitemapUrls,
      sourceSitemaps: item.sourceSitemaps,
      sitemapInventoryComplete,
    },
    ruleVersion: '1.0',
  }));
  const relationshipEvidence = toRelationshipEvidence(graph);
  const sharedRelationshipChecks = [
    ...analyzeUrlRelationships(input),
    ...analyzeSeoRelationshipDependencies(input),
  ];
  const enrichedRelationshipChecks = sharedRelationshipChecks.map((check) => {
    const discoveryRelationships = relatedGraphEvidence(check, relationshipEvidence);
    return discoveryRelationships.length > 0
      ? {
          ...check,
          evidence: { ...check.evidence, discoveryRelationships },
        }
      : check;
  });
  const checkResults = [...enrichedRelationshipChecks, ...sitemapPresenceChecks];
  const analyzedPages = fetchedPages.filter((page) => page.pageAnalysis != null).length;
  const pageAnalysisCoverage: ProPageAnalysisCoverage = {
    // Graph traversal counts every attempted fetch, including failed requests
    // that have no fetched-page snapshot in the checkpoint.
    fetchedPages: graph.stats.fetchedPages,
    analyzedPages,
    incompletePages: Math.max(0, graph.stats.fetchedPages - analyzedPages),
    relationshipFactsPages: pages.filter((page) => page.parsed !== null).length,
    unavailablePages: graph.nodes.filter((node) => node.fetchState === 'unavailable').length,
  };
  const totalFindings = checkResults.filter(
    (check) => check.status === 'failed' || check.status === 'insufficient_data',
  ).length;
  let status: ProCrossPageAnalysisResult['status'];
  if (analyzedPages === 0) {
    status = 'insufficient_data';
  } else if (
    graph.stats.truncated ||
    graph.stats.failedPages > 0 ||
    !sitemapInventoryComplete ||
    pageAnalysisCoverage.incompletePages > 0 ||
    pageAnalysisCoverage.unavailablePages > 0 ||
    pages.some(
      (page) =>
        page.parsed === null || page.parsed.semanticStructure?.metadataTraversalTruncated !== false,
    )
  ) {
    status = 'partial';
  } else {
    status = 'completed';
  }

  return {
    status,
    analyzedPages,
    totalFindings,
    checkResults,
    sitemapInventoryComplete,
    sitemapPresence,
    robotsOrigins: Object.keys(robotsByOrigin).length,
    pageAnalysisCoverage,
    relationshipEvidence,
  };
}
