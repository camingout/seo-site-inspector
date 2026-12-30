import { describe, expect, it } from 'vitest';
import { toProRouteAnalysisReport } from './report.js';
import type { ProRouteAnalysisResult } from './engine.js';
import type { ProFetchedRoutePage, ProRouteGraph } from './graph-traversal.js';

const terminalPage: ProFetchedRoutePage = {
  requestedUrl: 'https://www.example.com/product',
  finalUrl: 'https://www.example.com/product',
  status: 200,
  contentType: 'text/html; charset=utf-8',
  pageFacts: { sourceUrl: 'https://www.example.com/product', title: 'Product' },
  internalLinks: [],
  indexable: true,
  robotsAllowed: true,
  robotsStatus: 'not_found',
  robotsHttpStatus: 404,
  robotsMatchedRule: null,
  canonicalUrl: 'https://www.example.com/product',
  redirectChain: [],
  failureReason: null,
};

function successfulResult(graphOverrides: Partial<ProRouteGraph> = {}): ProRouteAnalysisResult {
  return {
    preflight: {
      ok: true,
      submittedUrl: 'http://example.com/product',
      derivedRoot: 'http://example.com/',
      rootVariants: [],
      primaryOrigin: 'https://www.example.com',
      normalizedTerminalUrl: 'https://www.example.com/product',
      terminalStatus: 200,
      terminalRedirectChain: [],
      finalTerminalUrl: 'https://www.example.com/product',
      terminalPage,
    },
    graph: {
      primaryOrigin: 'https://www.example.com',
      requestedTerminalUrl: 'https://www.example.com/product',
      terminalUrl: 'https://www.example.com/product',
      nodes: [
        {
          url: 'https://www.example.com/product',
          kind: 'terminal',
          requestedUrl: 'https://www.example.com/product',
          finalUrl: 'https://www.example.com/product',
          status: 200,
          contentType: 'text/html',
          title: 'Product',
          htmlLang: 'uk',
          indexable: true,
          robotsAllowed: true,
          robotsStatus: 'not_found',
          robotsHttpStatus: 404,
          robotsMatchedRule: null,
          canonicalUrl: 'https://www.example.com/product',
          fetchState: 'verified',
          failureReason: null,
          redirectChain: [],
          templateType: 'product',
          templateConfidence: 0.9,
          templateEvidence: ['Schema.org Product'],
        },
      ],
      edges: [],
      findings: [],
      limits: { maxPages: 100, maxLanguagePages: 30, maxDurationMs: 240000 },
      stats: { fetchedPages: 1, failedPages: 0, skippedDuplicates: 0, truncated: false },
      stopReasons: [],
      ...graphOverrides,
    },
  };
}

describe('toProRouteAnalysisReport', () => {
  it('returns a blocked report when preflight fails without exposing a graph', () => {
    const result: ProRouteAnalysisResult = {
      preflight: {
        ok: false,
        submittedUrl: 'https://example.com/product',
        derivedRoot: 'https://example.com/',
        stopReason: 'ambiguous_host_configuration',
        rootVariants: [],
        terminalPage: null,
      },
      graph: null,
    };

    const report = toProRouteAnalysisReport(result);

    expect(report.status).toBe('blocked');
    expect(report.preflight.stopReason).toBe('ambiguous_host_configuration');
    expect(report.graph).toBeNull();
    expect(report.summary.nodes).toBe(0);
  });

  it('preserves the graph, execution limits, findings and relationship counts', () => {
    const baseNodes = successfulResult().graph?.nodes ?? [];
    const result = successfulResult({
      nodes: [
        ...baseNodes,
        {
          url: 'https://www.example.com/catalog',
          kind: 'parent',
          requestedUrl: 'https://www.example.com/catalog',
          finalUrl: 'https://www.example.com/catalog',
          status: 200,
          contentType: 'text/html',
          title: 'Catalog',
          htmlLang: 'uk',
          indexable: true,
          robotsAllowed: true,
          robotsStatus: 'not_found',
          robotsHttpStatus: 404,
          robotsMatchedRule: null,
          canonicalUrl: 'https://www.example.com/catalog',
          fetchState: 'verified',
          failureReason: null,
          redirectChain: [],
        },
      ],
      edges: [
        {
          from: 'https://www.example.com/product',
          to: 'https://www.example.com/catalog',
          relation: 'breadcrumb_parent',
          source: 'breadcrumb',
          verification: 'verified',
        },
        {
          from: 'https://www.example.com/product',
          to: 'https://www.example.com/category',
          relation: 'url_parent_candidate',
          source: 'url_path',
          verification: 'candidate',
        },
        {
          from: 'https://www.example.com/product',
          to: 'https://en.example.com/product',
          relation: 'hreflang',
          source: 'hreflang',
          verification: 'conflict',
          language: 'en',
        },
      ],
      findings: [
        {
          code: 'hreflang_not_reciprocal',
          severity: 'warning',
          from: 'https://www.example.com/product',
          to: 'https://en.example.com/product',
          message: 'Missing reciprocal alternate',
        },
      ],
      stats: { fetchedPages: 2, failedPages: 0, skippedDuplicates: 1, truncated: false },
    });

    const report = toProRouteAnalysisReport(result);

    expect(report.status).toBe('completed');
    expect(report.graph?.edges).toHaveLength(3);
    expect(report.execution?.limits.maxDurationMs).toBe(240000);
    expect(report.discovery).toMatchObject({
      candidatePages: 2,
      fetchedPages: 2,
      unavailablePages: 0,
      notFetchedPages: 0,
      notFetchedCandidates: [],
      templateFamilies: [
        {
          type: 'product',
          pageCount: 1,
          averageConfidence: 0.9,
          sampleUrls: ['https://www.example.com/product'],
          evidence: ['Schema.org Product'],
        },
      ],
    });
    expect(report.summary).toMatchObject({
      nodes: 2,
      verifiedNodes: 2,
      verifiedRelationships: 1,
      candidateRelationships: 1,
      conflictingRelationships: 1,
      languageRelationships: 1,
      warningFindings: 1,
    });
  });

  it('includes shared cross-page analysis results and summary counts', () => {
    const result = successfulResult();
    result.crossPageAnalysis = {
      status: 'completed',
      analyzedPages: 1,
      totalFindings: 0,
      checkResults: [],
      sitemapInventoryComplete: true,
      sitemapPresence: [],
      robotsOrigins: 1,
      pageAnalysisCoverage: {
        fetchedPages: 1,
        analyzedPages: 1,
        incompletePages: 0,
        relationshipFactsPages: 1,
        unavailablePages: 0,
      },
      relationshipEvidence: [],
    };

    const report = toProRouteAnalysisReport(result);

    expect(report.crossPageAnalysis).toMatchObject({
      status: 'completed',
      analyzedPages: 1,
      sitemapInventoryComplete: true,
      robotsOrigins: 1,
    });
    expect(report.summary.crossPageFindings).toBe(0);
    expect(report.status).toBe('completed');
  });

  it('includes compact standard page context and findings in the page-analysis report', () => {
    const context = {
      url: terminalPage.finalUrl,
      page: {
        title: 'Product',
        metaDescription: 'Product description',
        canonical: terminalPage.finalUrl,
        metaRobots: null,
        htmlLang: 'uk',
        hreflang: [],
        headings: [{ level: 1, text: 'Product' }],
        images: [],
        diagnostics: {
          duplicateTitleElements: 0,
          duplicateMetaDescriptions: 0,
          duplicateCanonicals: 0,
          duplicateH1: 0,
        },
      },
    };
    const checkResults = [
      {
        check: 'missing_meta_description',
        category: 'metadata',
        scope: 'page' as const,
        severity: 'warning' as const,
        status: 'failed' as const,
        url: terminalPage.finalUrl,
        message: 'Missing meta description',
        recommendation: 'Add a description',
        evidence: {},
        ruleVersion: '1.0',
      },
    ];
    const classifiedCheckResults = [
      {
        ...checkResults[0]!,
        resultClass: 'recommendation',
        confidence: 'medium',
        visibility: 'details',
        guidance: { source: 'google', reference: 'Search Central: snippets' },
        scoringEligibility: 'excluded',
      },
    ];
    const report = toProRouteAnalysisReport(
      successfulResult({
        checkpoint: {
          version: 3,
          primaryOrigin: 'https://www.example.com',
          requestedTerminalUrl: terminalPage.requestedUrl,
          terminalUrl: terminalPage.finalUrl,
          nodes: [],
          edges: [],
          findings: [],
          queue: [],
          fetchedUrls: [terminalPage.requestedUrl, 'https://www.example.com/unavailable'],
          fetchedPages: [
            { ...terminalPage, pageAnalysis: { context, checkResults } },
            {
              ...terminalPage,
              requestedUrl: 'https://www.example.com/unavailable',
              finalUrl: 'https://www.example.com/unavailable',
              status: 503,
              pageFacts: null,
              failureReason: 'HTTP status 503',
            },
          ],
          failedPages: 0,
          skippedDuplicates: 0,
          languagePages: 0,
          stopReasons: [],
          resumable: false,
        },
      }),
    );

    expect(report.status).toBe('partial');
    expect(report.pageAnalysis).toMatchObject({
      fetchedPages: 2,
      analyzedPages: 1,
      incompletePages: 1,
      totalFindings: 1,
      pages: [
        { analysisStatus: 'completed', context, checkResults: classifiedCheckResults },
        {
          requestedUrl: 'https://www.example.com/unavailable',
          analysisStatus: 'incomplete',
          context: null,
          checkResults: [],
          failureReason: 'HTTP status 503',
        },
      ],
    });
  });

  it('reports every unselected candidate URL with its specific reason', () => {
    const url = 'https://www.example.com/en/product';
    const reason =
      'Not fetched because the complete language group does not fit in the remaining language-page budget';
    const report = toProRouteAnalysisReport(
      successfulResult({
        nodes: [
          ...(successfulResult().graph?.nodes ?? []),
          {
            url,
            kind: 'language_alternate',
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
          },
        ],
        stats: { fetchedPages: 1, failedPages: 0, skippedDuplicates: 0, truncated: true },
        stopReasons: [
          'A complete language group does not fit in the remaining language-page budget',
        ],
      }),
    );

    expect(report.discovery.notFetchedCandidates).toEqual([{ url, reason }]);
    expect(report.status).toBe('partial');
  });

  it('marks a report partial when traversal was truncated', () => {
    const report = toProRouteAnalysisReport(
      successfulResult({
        stats: { fetchedPages: 100, failedPages: 0, skippedDuplicates: 0, truncated: true },
        stopReasons: ['Maximum fetched-page limit reached'],
      }),
    );

    expect(report.status).toBe('partial');
    expect(report.execution?.stopReasons).toEqual(['Maximum fetched-page limit reached']);
  });

  it('includes Pro deep-analysis groups and summary counters', () => {
    const result = successfulResult();
    result.deepAnalysis = {
      status: 'completed',
      analyzedPages: 1,
      templatePatterns: [],
      relationshipRootCauses: [
        {
          id: 'redirect:source->target',
          title: 'Canonical points to a redirecting URL',
          confidence: 'confirmed',
          confidenceScore: 0.95,
          severity: 'warning',
          checkCodes: ['seo_relationship_redirected_url'],
          sourceUrls: ['https://www.example.com/product'],
          targetUrls: ['https://www.example.com/old-product'],
          affectedPages: ['https://www.example.com/product', 'https://www.example.com/old-product'],
          supportingFindings: [],
        },
      ],
      relationshipDependencies: [
        {
          id: 'relationship-dependency:shared-target',
          title: 'Multiple pages depend on one problematic target',
          confidence: 'hypothesis',
          confidenceScore: 0.75,
          severity: 'warning',
          rootCauseId: 'indexability:noindex:shared-target',
          targetUrl: 'https://www.example.com/shared-target',
          sourceUrls: ['https://www.example.com/product'],
          affectedPages: [
            'https://www.example.com/product',
            'https://www.example.com/shared-target',
          ],
          relationshipTypes: ['canonical'],
          verifiedEndpointRelationshipCount: 1,
          supportingFindings: [],
          supportingRelationships: [],
        },
      ],
      totalGroups: 2,
      confirmedRootCauses: 1,
      hypotheses: 1,
    };

    const report = toProRouteAnalysisReport(result);

    expect(report.deepAnalysis).toMatchObject({
      status: 'completed',
      totalGroups: 2,
      confirmedRootCauses: 1,
      hypotheses: 1,
    });
    expect(report.summary).toMatchObject({
      deepAnalysisGroups: 2,
      templatePatternGroups: 0,
      relationshipRootCauseGroups: 1,
      relationshipDependencyGroups: 1,
      confirmedRootCauses: 1,
      deepAnalysisHypotheses: 1,
    });
    expect(report.status).toBe('completed');
  });

  it('rejects a successful preflight result without a graph', () => {
    const result = successfulResult();
    result.graph = null;

    expect(() => toProRouteAnalysisReport(result)).toThrow(
      'A successful Pro preflight must include a route graph',
    );
  });

  it('reports each requested page separately when multiple requests share one final URL', () => {
    const requestedUrls = ['https://www.example.com/legacy-a', 'https://www.example.com/legacy-b'];
    const finalUrl = 'https://www.example.com/product';
    const makeFetchedPage = (requestedUrl: string, title: string): ProFetchedRoutePage => ({
      ...terminalPage,
      requestedUrl,
      finalUrl,
      pageFacts: { sourceUrl: requestedUrl, title },
      pageAnalysis: {
        context: {
          url: requestedUrl,
          page: {
            title,
            metaDescription: null,
            canonical: finalUrl,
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
            },
          },
        },
        checkResults: [],
      },
    });
    const fetchedPages = [
      makeFetchedPage(requestedUrls[0]!, 'Legacy A'),
      makeFetchedPage(requestedUrls[1]!, 'Legacy B'),
    ];
    const checkpoint = {
      version: 3 as const,
      primaryOrigin: 'https://www.example.com',
      requestedTerminalUrl: 'https://www.example.com/product',
      terminalUrl: finalUrl,
      nodes: [],
      edges: [],
      findings: [],
      queue: [],
      fetchedUrls: requestedUrls,
      fetchedPages,
      failedPages: 0,
      skippedDuplicates: 0,
      languagePages: 0,
      stopReasons: [],
      resumable: false,
      crossPageContext: {
        sitemapEntries: [],
        sitemapInventoryComplete: true,
        robotsByOrigin: {},
      },
    } as NonNullable<ProRouteGraph['checkpoint']>;
    const report = toProRouteAnalysisReport(successfulResult({ checkpoint }));

    expect(report.pageAnalysis.fetchedPages).toBe(2);
    expect(report.pageAnalysis.analyzedPages).toBe(2);
    expect(report.pageAnalysis.incompletePages).toBe(0);
    expect(report.pageAnalysis.pages.map((item) => item.requestedUrl)).toEqual(requestedUrls);
    expect(report.pageAnalysis.pages.map((item) => item.context?.page.title)).toEqual([
      'Legacy A',
      'Legacy B',
    ]);
  });
  it('calculates the shared Health Score from standard page and cross-page checks', () => {
    const url = terminalPage.requestedUrl;
    const context = {
      url,
      page: {
        title: null,
        metaDescription: null,
        canonical: url,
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
        },
      },
    };
    const checkResults = [
      {
        check: 'missing_title',
        category: 'metadata',
        scope: 'page' as const,
        severity: 'error' as const,
        status: 'failed' as const,
        url,
        message: 'Missing title',
        recommendation: 'Add a title',
        evidence: {},
        ruleVersion: '1.0',
      },
      {
        check: 'missing_meta_description',
        category: 'metadata',
        scope: 'page' as const,
        severity: 'warning' as const,
        status: 'failed' as const,
        url,
        message: 'Missing meta description',
        recommendation: 'Add a description',
        evidence: {},
        ruleVersion: '1.0',
      },
    ];
    const result = successfulResult({
      checkpoint: {
        version: 3,
        primaryOrigin: 'https://www.example.com',
        requestedTerminalUrl: url,
        terminalUrl: url,
        nodes: [],
        edges: [],
        findings: [],
        queue: [],
        fetchedUrls: [url],
        fetchedPages: [{ ...terminalPage, pageAnalysis: { context, checkResults } }],
        failedPages: 0,
        skippedDuplicates: 0,
        languagePages: 0,
        stopReasons: [],
        resumable: false,
      },
    });
    result.crossPageAnalysis = {
      status: 'completed',
      analyzedPages: 1,
      totalFindings: 1,
      checkResults: [
        {
          check: 'seo_relationship_hreflang_reciprocity',
          category: 'url relationships',
          scope: 'site',
          severity: 'warning',
          status: 'failed',
          url,
          message: 'Hreflang alternate does not link back',
          recommendation: 'Restore the reciprocal alternate link',
          evidence: {
            rootCauseId: 'hreflang-reciprocity:uk-en',
            sourceUrl: url,
            targetUrl: 'https://www.example.com/en/product',
          },
          ruleVersion: '1.0',
        },
      ],
      sitemapInventoryComplete: true,
      sitemapPresence: [],
      robotsOrigins: 1,
      pageAnalysisCoverage: {
        fetchedPages: 1,
        analyzedPages: 1,
        incompletePages: 0,
        relationshipFactsPages: 1,
        unavailablePages: 0,
      },
      relationshipEvidence: [],
    };
    const report = toProRouteAnalysisReport(result);

    expect(report.healthScore?.overallScore).toBeCloseTo(72.5, 1);
    expect(report.healthScore?.coverage).toBe(15);
    expect(
      report.healthScore?.modules.find((module) => module.module === 'metadata'),
    ).toMatchObject({
      status: 'issues_found',
      totalChecks: 1,
      testedChecks: 1,
      penalty: 2.75,
    });
    expect(
      report.healthScore?.modules.find((module) => module.module === 'international_seo'),
    ).toMatchObject({
      status: 'issues_found',
      totalChecks: 1,
      testedChecks: 1,
      penalty: 1.38,
    });
    expect(report.healthScoreScope).toEqual({
      fetchedPages: 1,
      analyzedPages: 1,
      incompletePages: 0,
    });
  });
});
