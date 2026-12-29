import { describe, expect, it } from 'vitest';
import { analyzeProCrossPageRelationships } from './cross-page-analysis.js';
import type { ProFetchedRoutePage, ProRouteGraph } from './graph-traversal.js';

const origin = 'https://example.com';

function fetchedPage(
  url: string,
  overrides: Partial<ProFetchedRoutePage> = {},
): ProFetchedRoutePage {
  return {
    requestedUrl: url,
    finalUrl: url,
    status: 200,
    contentType: 'text/html',
    pageFacts: {
      sourceUrl: url,
      title: url,
      canonical: null,
      htmlLang: 'uk',
      metaRobots: null,
      metadataTraversalComplete: true,
      hreflang: [],
      links: [],
    },
    pageAnalysis: {
      context: {
        url,
        page: {
          title: url,
          metaDescription: null,
          canonical: null,
          metaRobots: null,
          htmlLang: 'uk',
          hreflang: [],
          headings: [],
          images: [],
          diagnostics: {
            duplicateTitleElements: 0,
            duplicateMetaDescriptions: 0,
            duplicateCanonicals: 0,
            duplicateH1: 0,
            metadataTraversalTruncated: false,
          },
        },
      },
      checkResults: [],
    },
    internalLinks: [],
    indexable: true,
    canonicalUrl: null,
    redirectChain: [],
    ...overrides,
  };
}

function graph(
  pages: ProFetchedRoutePage[],
  truncated = false,
  sitemapEntries: Array<{
    loc: string;
    sourceSitemap: string;
    alternates?: Array<{ lang: string; href: string }>;
  }> = [],
): ProRouteGraph {
  const crossPageContext = {
    sitemapEntries,
    sitemapInventoryComplete: true,
    robotsByOrigin: {},
  };
  return {
    primaryOrigin: origin,
    requestedTerminalUrl: origin + '/source',
    terminalUrl: origin + '/source',
    nodes: pages.map((page) => ({
      url: page.finalUrl ?? page.requestedUrl,
      kind: 'terminal' as const,
      requestedUrl: page.requestedUrl,
      finalUrl: page.finalUrl,
      status: page.status,
      contentType: page.contentType,
      title: page.pageFacts?.title ?? null,
      htmlLang: page.pageFacts?.htmlLang ?? null,
      indexable: page.indexable,
      robotsAllowed: null,
      robotsStatus: null,
      robotsHttpStatus: null,
      robotsMatchedRule: null,
      canonicalUrl: page.canonicalUrl,
      fetchState: 'verified' as const,
      failureReason: null,
      redirectChain: page.redirectChain,
    })),
    edges: [],
    findings: [],
    limits: { maxPages: 10, maxLanguagePages: 5, maxDurationMs: 30_000 },
    stats: {
      fetchedPages: pages.length,
      failedPages: 0,
      skippedDuplicates: 0,
      truncated,
    },
    stopReasons: [],
    crossPageContext,
    checkpoint: {
      version: 3,
      primaryOrigin: origin,
      requestedTerminalUrl: origin + '/source',
      terminalUrl: origin + '/source',
      nodes: [],
      edges: [],
      findings: [],
      queue: [],
      fetchedUrls: pages.map((page) => page.requestedUrl),
      fetchedPages: pages,
      failedPages: 0,
      skippedDuplicates: 0,
      languagePages: 0,
      stopReasons: [],
      resumable: false,
      crossPageContext,
    },
  };
}

describe('analyzeProCrossPageRelationships', () => {
  it('uses compact page facts to detect a canonical target with X-Robots-Tag noindex', () => {
    const sourceUrl = origin + '/source';
    const targetUrl = origin + '/target';
    const source = fetchedPage(sourceUrl, {
      pageFacts: {
        sourceUrl,
        canonical: targetUrl,
        htmlLang: 'uk',
        metaRobots: null,
        metadataTraversalComplete: true,
        hreflang: [],
        links: [{ href: targetUrl, resolvedUrl: targetUrl, text: 'Target', isInternal: true }],
      },
    });
    const target = fetchedPage(targetUrl, {
      pageFacts: {
        sourceUrl: targetUrl,
        canonical: null,
        htmlLang: 'uk',
        metaRobots: null,
        metadataTraversalComplete: true,
        hreflang: [],
        links: [],
      },
      xRobotsTag: 'noindex',
      indexable: false,
    });

    const result = analyzeProCrossPageRelationships(graph([source, target]));
    const finding = result.checkResults.find(
      (check) => check.check === 'seo_relationship_canonical_noindex',
    );

    expect(finding).toBeDefined();
    expect(finding?.evidence).toMatchObject({
      xRobotsTag: 'noindex',
      noindexSources: ['X-Robots-Tag'],
    });
    expect(result.analyzedPages).toBe(2);
    expect(result.status).toBe('completed');
  });

  it('marks relationship analysis partial when the graph or sitemap inventory is incomplete', () => {
    const page = fetchedPage(origin + '/source');
    const partialGraph = graph([page], true);
    partialGraph.crossPageContext!.sitemapInventoryComplete = false;
    partialGraph.checkpoint!.crossPageContext = partialGraph.crossPageContext!;

    const result = analyzeProCrossPageRelationships(partialGraph);

    expect(result.status).toBe('partial');
    expect(result.sitemapInventoryComplete).toBe(false);
  });

  it('uses sitemap only for membership of selected pages, not sitemap SEO diagnostics', () => {
    const sourceUrl = origin + '/source';
    const targetUrl = origin + '/target';
    const sitemapUrl = origin + '/sitemap.xml';
    const source = fetchedPage(sourceUrl, {
      pageFacts: {
        sourceUrl,
        canonical: targetUrl,
        htmlLang: 'uk',
        metaRobots: null,
        metadataTraversalComplete: true,
        hreflang: [],
        links: [],
      },
    });
    const target = fetchedPage(targetUrl, {
      pageFacts: {
        sourceUrl: targetUrl,
        canonical: null,
        htmlLang: 'uk',
        metaRobots: 'noindex',
        metadataTraversalComplete: true,
        hreflang: [],
        links: [],
      },
      indexable: false,
    });

    const result = analyzeProCrossPageRelationships(
      graph([source, target], false, [
        { loc: sourceUrl, sourceSitemap: sitemapUrl },
        {
          loc: origin + '/unselected',
          sourceSitemap: sitemapUrl,
          alternates: [{ lang: 'en', href: origin + '/en/unselected' }],
        },
      ]),
    );

    expect(result.sitemapPresence).toEqual([
      {
        url: sourceUrl,
        status: 'present',
        matchingSitemapUrls: [sourceUrl],
        sourceSitemaps: [sitemapUrl],
      },
      {
        url: targetUrl,
        status: 'missing',
        matchingSitemapUrls: [],
        sourceSitemaps: [],
      },
    ]);
    expect(result.checkResults).toContainEqual(
      expect.objectContaining({
        check: 'pro_sitemap_presence',
        url: sourceUrl,
        status: 'passed',
      }),
    );
    expect(result.checkResults).toContainEqual(
      expect.objectContaining({
        check: 'pro_sitemap_presence',
        url: targetUrl,
        status: 'failed',
      }),
    );
    expect(result.checkResults).not.toContainEqual(
      expect.objectContaining({
        check: 'seo_relationship_canonical_target_missing_from_sitemap',
      }),
    );
    expect(result.checkResults).not.toContainEqual(
      expect.objectContaining({ check: 'seo_relationship_sitemap_noindex' }),
    );
    expect(result.checkResults).not.toContainEqual(
      expect.objectContaining({ check: 'seo_relationship_sitemap_hreflang_target_missing' }),
    );
  });

  it('does not claim a relationship target is broken when the target was not fetched', () => {
    const sourceUrl = origin + '/source';
    const targetUrl = origin + '/not-fetched';
    const source = fetchedPage(sourceUrl, {
      pageFacts: {
        sourceUrl,
        canonical: targetUrl,
        htmlLang: 'uk',
        metaRobots: null,
        metadataTraversalComplete: true,
        hreflang: [],
        links: [],
      },
    });

    const result = analyzeProCrossPageRelationships(graph([source]));

    expect(result.checkResults).not.toContainEqual(
      expect.objectContaining({ check: 'seo_relationship_canonical_noindex' }),
    );
    expect(result.analyzedPages).toBe(1);
  });
});
