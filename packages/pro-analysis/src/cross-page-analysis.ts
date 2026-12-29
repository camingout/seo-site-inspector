import {
  analyzeSeoRelationshipDependencies,
  analyzeUrlRelationships,
  type RelationshipPageSnapshot,
} from '@seo-inspector/analysis-engine';
import { normalizeUrl } from '@seo-inspector/crawler';
import type { ProRouteGraph } from './graph-traversal.js';

type RelationshipCheck = ReturnType<typeof analyzeUrlRelationships>[number];

export interface ProSitemapPresence {
  url: string;
  status: 'present' | 'missing' | 'unverified';
  matchingSitemapUrls: string[];
  sourceSitemaps: string[];
}

export interface ProCrossPageAnalysisResult {
  status: 'completed' | 'partial' | 'insufficient_data';
  analyzedPages: number;
  totalFindings: number;
  checkResults: RelationshipCheck[];
  sitemapInventoryComplete: boolean;
  sitemapPresence: ProSitemapPresence[];
  robotsOrigins: number;
}

function toRelationshipPageSnapshot(
  page: NonNullable<ProRouteGraph['checkpoint']>['fetchedPages'][number],
): RelationshipPageSnapshot {
  const facts = page.pageFacts;
  let parsed: RelationshipPageSnapshot['parsed'] = null;
  if (facts) {
    parsed = {
      canonical: facts.canonical ?? null,
      hreflang: (facts.hreflang ?? []).map((alternate) => ({
        lang: alternate.lang,
        href: alternate.href ?? alternate.resolvedUrl ?? '',
        resolvedUrl: alternate.resolvedUrl,
      })),
      htmlLang: facts.htmlLang ?? null,
      metaRobots: facts.metaRobots ?? null,
      links: (facts.links ?? []).map((link) => ({
        href: link.href,
        resolvedUrl: link.resolvedUrl,
        text: link.text,
        isInternal: link.isInternal,
      })),
      semanticStructure: {
        metadataTraversalTruncated: facts.metadataTraversalComplete !== true,
      },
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

/**
 * Runs the shared relationship analyzers over the bounded Pro page snapshots.
 * It never fetches URLs: unknown or unfetched targets remain unknown evidence.
 */
export function analyzeProCrossPageRelationships(graph: ProRouteGraph): ProCrossPageAnalysisResult {
  const pages = (graph.checkpoint?.fetchedPages ?? []).map(toRelationshipPageSnapshot);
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
        .map((value) => {
          try {
            return value ? normalizeUrl(value) : null;
          } catch {
            return null;
          }
        })
        .filter((value): value is string => value !== null),
    );
    const matchingEntries = sitemapEntries.filter((entry) => {
      try {
        return aliases.has(normalizeUrl(entry.loc));
      } catch {
        return false;
      }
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
  const checkResults = [
    ...analyzeUrlRelationships(input),
    ...analyzeSeoRelationshipDependencies(input),
    ...sitemapPresenceChecks,
  ];
  const analyzedPages = pages.filter((page) => page.parsed !== null).length;
  const totalFindings = checkResults.filter(
    (check) => check.status === 'failed' || check.status === 'insufficient_data',
  ).length;
  let status: ProCrossPageAnalysisResult['status'];
  if (analyzedPages === 0) {
    status = 'insufficient_data';
  } else if (
    graph.stats.truncated ||
    !sitemapInventoryComplete ||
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
  };
}
