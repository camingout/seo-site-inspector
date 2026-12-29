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
  it('uses shared page analysis and X-Robots-Tag to detect a canonical target with noindex', () => {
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
      pageAnalysis: {
        context: {
          url: sourceUrl,
          page: {
            title: 'Source',
            metaDescription: null,
            canonical: targetUrl,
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

    const graphResult = graph([source, target]);
    graphResult.edges.push({
      from: sourceUrl,
      to: targetUrl,
      relation: 'canonical',
      source: 'canonical',
      verification: 'declared',
    });
    const result = analyzeProCrossPageRelationships(graphResult);
    const finding = result.checkResults.find(
      (check) => check.check === 'seo_relationship_canonical_noindex',
    );

    expect(finding).toBeDefined();
    expect(finding?.evidence).toMatchObject({
      xRobotsTag: 'noindex',
      noindexSources: ['X-Robots-Tag'],
      discoveryRelationships: [
        expect.objectContaining({
          from: sourceUrl,
          to: targetUrl,
          relation: 'canonical',
          verification: 'declared',
          sourceState: 'verified',
          targetState: 'verified',
        }),
      ],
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
  it('prefers the full shared Page Analysis context over compact Discovery facts', () => {
    const sourceUrl = origin + '/source';
    const targetUrl = origin + '/target';
    const source = fetchedPage(sourceUrl, {
      pageFacts: {
        sourceUrl,
        canonical: null,
        htmlLang: 'uk',
        metaRobots: null,
        metadataTraversalComplete: true,
        hreflang: [],
        links: [],
      },
      pageAnalysis: {
        context: {
          url: sourceUrl,
          page: {
            title: 'Source',
            metaDescription: null,
            canonical: targetUrl,
            metaRobots: null,
            htmlLang: 'uk-UA',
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
    });
    const target = fetchedPage(targetUrl, {
      pageAnalysis: {
        context: {
          url: targetUrl,
          page: {
            title: 'Target',
            metaDescription: null,
            canonical: null,
            metaRobots: 'noindex',
            htmlLang: 'uk-UA',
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
      indexable: false,
    });

    const result = analyzeProCrossPageRelationships(graph([source, target]));
    const finding = result.checkResults.find(
      (check) => check.check === 'seo_relationship_canonical_noindex',
    );

    expect(finding).toBeDefined();
    expect(finding?.evidence).toMatchObject({
      sourceUrl,
      canonicalUrl: targetUrl,
      noindexSources: ['meta robots'],
    });
    expect(result.pageAnalysisCoverage).toEqual({
      fetchedPages: 2,
      analyzedPages: 2,
      incompletePages: 0,
      relationshipFactsPages: 2,
      unavailablePages: 0,
    });
  });

  it('enriches Discovery graph edges without treating an unfetched target as verified', () => {
    const sourceUrl = origin + '/source';
    const targetUrl = origin + '/en/source';
    const source = fetchedPage(sourceUrl);
    const graphResult = graph([source]);
    graphResult.nodes.push({
      url: targetUrl,
      kind: 'language_alternate',
      requestedUrl: targetUrl,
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
      failureReason: 'Not fetched because the page budget was reached',
      redirectChain: [],
    });
    graphResult.edges.push({
      from: sourceUrl,
      to: targetUrl,
      relation: 'hreflang',
      source: 'hreflang',
      verification: 'declared',
      language: 'en',
    });

    const result = analyzeProCrossPageRelationships(graphResult);

    expect(result.relationshipEvidence).toContainEqual(
      expect.objectContaining({
        from: sourceUrl,
        to: targetUrl,
        relation: 'hreflang',
        verification: 'declared',
        sourceState: 'verified',
        targetState: 'not_fetched',
        targetHttpStatus: null,
        language: 'en',
      }),
    );
    expect(result.checkResults).not.toContainEqual(
      expect.objectContaining({ check: 'seo_relationship_hreflang_reciprocity' }),
    );
  });

  it('reports incomplete standard Page Analysis separately from available relationship facts', () => {
    const analyzed = fetchedPage(origin + '/source');
    const incomplete = fetchedPage(origin + '/target', { pageAnalysis: null });

    const result = analyzeProCrossPageRelationships(graph([analyzed, incomplete]));

    expect(result.analyzedPages).toBe(1);
    expect(result.pageAnalysisCoverage).toMatchObject({
      fetchedPages: 2,
      analyzedPages: 1,
      incompletePages: 1,
      relationshipFactsPages: 2,
    });
    expect(result.status).toBe('partial');
  });

});
