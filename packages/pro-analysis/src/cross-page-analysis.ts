import {
  analyzeSeoRelationshipDependencies,
  analyzeUrlRelationships,
  type RelationshipPageSnapshot,
} from '@seo-inspector/analysis-engine';
import type { ProRouteGraph } from './graph-traversal.js';

type RelationshipCheck = ReturnType<typeof analyzeUrlRelationships>[number];

export interface ProCrossPageAnalysisResult {
  status: 'completed' | 'partial' | 'insufficient_data';
  analyzedPages: number;
  totalFindings: number;
  checkResults: RelationshipCheck[];
  sitemapInventoryComplete: boolean;
  robotsOrigins: number;
}

function toRelationshipPageSnapshot(
  page: NonNullable<ProRouteGraph['checkpoint']>['fetchedPages'][number],
): RelationshipPageSnapshot {
  const facts = page.pageFacts;
  return {
    requestedUrl: page.requestedUrl,
    finalUrl: page.finalUrl,
    status: page.status,
    contentType: page.contentType,
    xRobotsTag: page.xRobotsTag ?? null,
    redirectChain: page.redirectChain,
    parsed: facts
      ? {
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
        }
      : null,
    error: page.failureReason ?? null,
  };
}

/**
 * Runs the shared relationship analyzers over the bounded Pro page snapshots.
 * It never fetches URLs: unknown or unfetched targets remain unknown evidence.
 */
export function analyzeProCrossPageRelationships(
  graph: ProRouteGraph,
): ProCrossPageAnalysisResult {
  const pages = (graph.checkpoint?.fetchedPages ?? []).map(toRelationshipPageSnapshot);
  const context = graph.crossPageContext ?? graph.checkpoint?.crossPageContext;
  const sitemapEntries = context?.sitemapEntries ?? [];
  const sitemapInventoryComplete = context?.sitemapInventoryComplete ?? false;
  const robotsByOrigin = context?.robotsByOrigin ?? {};
  const input = {
    startUrl: graph.primaryOrigin,
    pages,
    sitemapEntries,
    ...(context ? { sitemapInventoryComplete } : {}),
    ...(Object.keys(robotsByOrigin).length > 0 ? { robotsByOrigin } : {}),
    ...(context?.userAgent ? { userAgent: context.userAgent } : {}),
  };
  const checkResults = [
    ...analyzeUrlRelationships(input),
    ...analyzeSeoRelationshipDependencies(input),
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
        page.parsed === null ||
        page.parsed.semanticStructure?.metadataTraversalTruncated !== false,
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
    robotsOrigins: Object.keys(robotsByOrigin).length,
  };
}
