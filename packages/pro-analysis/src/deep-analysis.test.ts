import { describe, expect, it } from 'vitest';
import type { AnalyzedPageSnapshot } from '@seo-inspector/analysis-engine';
import type { ProCrossPageAnalysisResult } from './cross-page-analysis.js';
import { analyzeProDeepPatterns } from './deep-analysis.js';
import type { ProFetchedRoutePage, ProGraphNode, ProRouteGraph } from './graph-traversal.js';

const origin = 'https://motoinstructor.app';

function pageCheck(url: string, check = 'missing_meta_description') {
  return {
    check,
    category: 'metadata',
    scope: 'page' as const,
    severity: 'warning' as const,
    status: 'failed' as const,
    url,
    message: 'Meta description is missing',
    recommendation: 'Add a unique meta description.',
    evidence: { observed: null },
    ruleVersion: '1.0',
  };
}

function fetchedPage(url: string, checks: ReturnType<typeof pageCheck>[]): ProFetchedRoutePage {
  return {
    requestedUrl: url,
    finalUrl: url,
    status: 200,
    contentType: 'text/html',
    pageFacts: {
      sourceUrl: url,
      title: url,
      canonical: url,
      htmlLang: 'uk',
      metadataTraversalComplete: true,
    },
    pageAnalysis: {
      context: {} as AnalyzedPageSnapshot['context'],
      checkResults: checks,
    },
    internalLinks: [],
    indexable: true,
    canonicalUrl: url,
    redirectChain: [],
    templateSignal: {
      type: 'product',
      confidence: 0.9,
      evidence: ['product detail structure'],
      schemaTypes: ['product'],
      platformHints: [],
      structuralFingerprint: ['main:h1', 'product:price', 'product:gallery'],
    },
  };
}

function graph(
  pages: ProFetchedRoutePage[],
  nodes: ProGraphNode[],
  truncated = false,
): ProRouteGraph {
  const fetchedUrls = pages.map((page) => page.requestedUrl);
  return {
    primaryOrigin: origin,
    requestedTerminalUrl: fetchedUrls[0] ?? origin,
    terminalUrl: fetchedUrls[0] ?? origin,
    nodes,
    edges: [],
    findings: [],
    limits: { maxPages: 100, maxLanguagePages: 30, maxDurationMs: 240_000 },
    stats: {
      fetchedPages: pages.length,
      failedPages: 0,
      skippedDuplicates: 0,
      truncated,
    },
    stopReasons: [],
    checkpoint: {
      version: 3,
      primaryOrigin: origin,
      requestedTerminalUrl: fetchedUrls[0] ?? origin,
      terminalUrl: fetchedUrls[0] ?? origin,
      nodes,
      edges: [],
      findings: [],
      queue: [],
      fetchedUrls,
      fetchedPages: pages,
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
    },
  };
}

function node(url: string, overrides: Partial<ProGraphNode> = {}): ProGraphNode {
  return {
    url,
    kind: 'discovered_page',
    requestedUrl: url,
    finalUrl: url,
    status: 200,
    contentType: 'text/html',
    title: url,
    htmlLang: 'uk',
    indexable: true,
    robotsAllowed: true,
    robotsStatus: 'not_found',
    robotsHttpStatus: 404,
    robotsMatchedRule: null,
    canonicalUrl: url,
    fetchState: 'verified',
    failureReason: null,
    redirectChain: [],
    templateType: 'product',
    templateConfidence: 0.9,
    templateEvidence: ['product detail structure'],
    templateFingerprint: ['main:h1', 'product:price', 'product:gallery'],
    ...overrides,
  };
}

function crossPage(
  checks: ProCrossPageAnalysisResult['checkResults'] = [],
  status: ProCrossPageAnalysisResult['status'] = 'completed',
  relationshipEvidence: ProCrossPageAnalysisResult['relationshipEvidence'] = [],
): ProCrossPageAnalysisResult {
  return {
    status,
    analyzedPages: 2,
    totalFindings: checks.length,
    checkResults: checks,
    sitemapInventoryComplete: true,
    sitemapPresence: [],
    robotsOrigins: 1,
    pageAnalysisCoverage: {
      fetchedPages: 2,
      analyzedPages: 2,
      incompletePages: 0,
      relationshipFactsPages: 2,
      unavailablePages: 0,
    },
    relationshipEvidence,
  };
}

describe('analyzeProDeepPatterns', () => {
  it('groups repeated standard findings only within the same structural template family', () => {
    const urls = ['/download', '/en/download', '/product-other'].map((path) => origin + path);
    const pages = urls.map((url) => fetchedPage(url, [pageCheck(url)]));
    const nodes = [
      node(urls[0]!),
      node(urls[1]!),
      node(urls[2]!, { templateFingerprint: ['main:h1', 'article:body'], templateType: 'article' }),
    ];

    const result = analyzeProDeepPatterns(graph(pages, nodes), crossPage());

    expect(result.status).toBe('completed');
    expect(result.templatePatterns).toHaveLength(1);
    expect(result.templatePatterns[0]).toMatchObject({
      confidence: 'hypothesis',
      checkCode: 'missing_meta_description',
      templateFamily: {
        type: 'product',
        basis: 'structural_fingerprint',
        pageCount: 2,
        affectedPageCount: 2,
        coverage: 1,
      },
      affectedPages: [
        { url: urls[0], check: 'missing_meta_description' },
        { url: urls[1], check: 'missing_meta_description' },
      ],
    });
    expect(result.hypotheses).toBe(1);
    expect(result.confirmedRootCauses).toBe(0);
  });

  it('labels role-only grouping as a hypothesis rather than a confirmed template cause', () => {
    const urls = ['/download', '/en/download'].map((path) => origin + path);
    const pages = urls.map((url) => fetchedPage(url, [pageCheck(url)]));
    const nodes = urls.map((url) =>
      node(url, { templateFingerprint: [], templateType: 'webpage' }),
    );

    const result = analyzeProDeepPatterns(graph(pages, nodes), crossPage());

    expect(result.templatePatterns[0]).toMatchObject({
      confidence: 'hypothesis',
      templateFamily: {
        basis: 'page_role',
        type: 'webpage',
        pageCount: 2,
      },
    });
  });

  it('groups matching symptoms as a hypothesis when page roles are unknown', () => {
    const urls = ['/download', '/en/download'].map((path) => origin + path);
    const pages = urls.map((url) => fetchedPage(url, [pageCheck(url)]));
    const nodes = urls.map((url, index) =>
      node(url, {
        templateFingerprint: index === 0 ? ['main:h1', 'section:2'] : ['main:h1', 'article:body'],
        templateType: index === 0 ? 'unknown' : 'webpage',
        templateConfidence: index === 0 ? 0 : 0.2,
      }),
    );

    const result = analyzeProDeepPatterns(graph(pages, nodes), crossPage());

    expect(result.templatePatterns).toHaveLength(1);
    expect(result.templatePatterns[0]).toMatchObject({
      confidence: 'hypothesis',
      templateFamily: {
        type: 'unknown',
        basis: 'shared_symptoms',
        pageCount: 2,
        affectedPageCount: 2,
      },
    });
  });

  it('groups relationship findings by root cause and preserves URLs', () => {
    const source = origin + '/download';
    const target = origin + '/en/download';
    const checks = [
      {
        check: 'seo_relationship_redirected_url',
        category: 'url relationships',
        scope: 'site',
        severity: 'warning',
        status: 'failed',
        url: source,
        message: 'Canonical points to a redirecting URL',
        recommendation: 'Use the terminal URL.',
        evidence: {
          rootCauseId: 'redirect:' + target + '->' + target + '/final',
          confidence: 'confirmed',
          relationshipRole: 'cause',
          sourceUrl: source,
          redirectedUrl: target,
          finalUrl: target + '/final',
          references: [{ sourceUrl: source, declaredUrl: target }],
        },
        ruleVersion: '1.0',
      },
      {
        check: 'seo_relationship_redirect_reference',
        category: 'url relationships',
        scope: 'site',
        severity: 'warning',
        status: 'failed',
        url: source,
        message: 'Another signal points to the same redirect',
        recommendation: null,
        evidence: {
          rootCauseId: 'redirect:' + target + '->' + target + '/final',
          confidence: 'confirmed',
          relationshipRole: 'cause',
          sourceUrl: source,
          redirectedUrl: target,
          finalUrl: target + '/final',
        },
        ruleVersion: '1.0',
      },
    ] as ProCrossPageAnalysisResult['checkResults'];

    const result = analyzeProDeepPatterns(graph([], []), crossPage(checks));

    expect(result.relationshipRootCauses).toHaveLength(1);
    expect(result.relationshipRootCauses[0]).toMatchObject({
      confidence: 'confirmed',
      checkCodes: ['seo_relationship_redirect_reference', 'seo_relationship_redirected_url'],
      sourceUrls: [source],
      targetUrls: [target, target + '/final'],
    });
    expect(result.confirmedRootCauses).toBe(1);
  });

  it('does not infer a shared root cause without an explicit shared rootCauseId', () => {
    const check = {
      check: 'seo_relationship_hreflang',
      category: 'url relationships',
      scope: 'site',
      severity: 'warning',
      status: 'failed',
      url: origin + '/download',
      message: 'Hreflang conflict',
      recommendation: null,
      evidence: { confidence: 'hypothesis' },
      ruleVersion: '1.0',
    } as ProCrossPageAnalysisResult['checkResults'][number];

    const result = analyzeProDeepPatterns(graph([], []), crossPage([check]));

    expect(result.relationshipRootCauses).toHaveLength(0);
  });

  it('groups source pages with verified endpoints that depend on the same problematic target', () => {
    const sourceUrls = ['/source-a', '/source-b'].map((path) => origin + path);
    const targetUrl = origin + '/shared-target';
    const pages = [...sourceUrls, targetUrl].map((url) => fetchedPage(url, []));
    const nodes = [...sourceUrls, targetUrl].map((url) => node(url));
    const checks = sourceUrls.map((sourceUrl) => ({
      check: 'seo_relationship_canonical_noindex',
      category: 'url relationships',
      scope: 'site',
      severity: 'warning',
      status: 'failed',
      url: sourceUrl,
      message: 'Canonical points to a noindex target',
      recommendation: 'Review the target indexability.',
      evidence: {
        rootCauseId: 'indexability:noindex:' + targetUrl,
        confidence: 'confirmed',
        relationshipRole: 'consequence',
        sourceUrl,
        canonicalUrl: targetUrl,
        targetFinalUrl: targetUrl,
      },
      ruleVersion: '1.0',
    })) as ProCrossPageAnalysisResult['checkResults'];
    const relationships = sourceUrls.map((from) => ({
      from,
      to: targetUrl,
      relation: 'canonical' as const,
      source: 'canonical' as const,
      verification: 'declared' as const,
      sourceState: 'verified' as const,
      targetState: 'verified' as const,
      targetFinalUrl: targetUrl,
      targetHttpStatus: 200,
      targetIndexable: false,
      targetCanonicalUrl: targetUrl,
      targetHtmlLang: 'uk',
      language: null,
      details: null,
    }));

    const result = analyzeProDeepPatterns(
      graph(pages, nodes),
      crossPage(checks, 'completed', relationships),
    );

    expect(result.relationshipDependencies).toHaveLength(1);
    expect(result.relationshipDependencies[0]).toMatchObject({
      confidence: 'hypothesis',
      targetUrl,
      sourceUrls,
      affectedPages: [...sourceUrls, targetUrl].sort((left, right) => left.localeCompare(right)),
      relationshipTypes: ['canonical'],
      verifiedEndpointRelationshipCount: 2,
      supportingRelationships: relationships,
    });
    expect(result.totalGroups).toBe(
      result.templatePatterns.length + result.relationshipRootCauses.length + 1,
    );
    expect(result.confirmedRootCauses).toBe(0);
    expect(result.hypotheses).toBe(result.totalGroups);
  });

  it('does not group shared-target dependencies when fewer than two verified endpoint pairs exist', () => {
    const sourceUrls = ['/source-a', '/source-b'].map((path) => origin + path);
    const targetUrl = origin + '/shared-target';
    const checks = sourceUrls.map((sourceUrl) => ({
      check: 'seo_relationship_canonical_noindex',
      category: 'url relationships',
      scope: 'site',
      severity: 'warning',
      status: 'failed',
      url: sourceUrl,
      message: 'Canonical points to a noindex target',
      recommendation: null,
      evidence: {
        rootCauseId: 'indexability:noindex:' + targetUrl,
        confidence: 'confirmed',
        relationshipRole: 'consequence',
        sourceUrl,
        canonicalUrl: targetUrl,
        targetFinalUrl: targetUrl,
      },
      ruleVersion: '1.0',
    })) as ProCrossPageAnalysisResult['checkResults'];
    const relationships = sourceUrls.map((from, index) => ({
      from,
      to: targetUrl,
      relation: 'canonical' as const,
      source: 'canonical' as const,
      verification: 'declared' as const,
      sourceState: 'verified' as const,
      targetState: index === 0 ? ('verified' as const) : ('not_fetched' as const),
      targetFinalUrl: index === 0 ? targetUrl : null,
      targetHttpStatus: index === 0 ? 200 : null,
      targetIndexable: index === 0 ? false : null,
      targetCanonicalUrl: null,
      targetHtmlLang: null,
      language: null,
      details: null,
    }));

    const result = analyzeProDeepPatterns(
      graph([], []),
      crossPage(checks, 'completed', relationships),
    );

    expect(result.relationshipDependencies).toHaveLength(0);
  });

  it('marks the deep analysis partial when discovery was truncated', () => {
    const url = origin + '/download';
    const result = analyzeProDeepPatterns(
      graph([fetchedPage(url, [pageCheck(url)])], [node(url)], true),
      crossPage(),
    );

    expect(result.status).toBe('partial');
  });

  it('keeps consequence-only relationship groups as hypotheses, not confirmed root causes', () => {
    const source = origin + '/download';
    const target = origin + '/en/download';
    const consequence = {
      check: 'seo_relationship_hreflang_target_noindex',
      category: 'url relationships',
      scope: 'site',
      severity: 'warning',
      status: 'failed',
      url: source,
      message: 'Hreflang points to a noindex target',
      recommendation: null,
      evidence: {
        rootCauseId: 'indexability:noindex:' + target,
        confidence: 'confirmed',
        relationshipRole: 'consequence',
        sourceUrl: source,
        targetFinalUrl: target,
      },
      ruleVersion: '1.0',
    } as ProCrossPageAnalysisResult['checkResults'][number];

    const result = analyzeProDeepPatterns(graph([], []), crossPage([consequence]));

    expect(result.relationshipRootCauses).toHaveLength(1);
    expect(result.relationshipRootCauses[0]).toMatchObject({
      confidence: 'hypothesis',
      confidenceScore: 0.65,
      sourceUrls: [source],
      targetUrls: [target],
    });
    expect(result.confirmedRootCauses).toBe(0);
    expect(result.hypotheses).toBe(1);
  });

  it('preserves shared analyzer canonical, hreflang, and sitemap evidence URLs', () => {
    const source = origin + '/source';
    const sitemap = origin + '/sitemap.xml';
    const target = origin + '/target';
    const canonicalFinal = origin + '/canonical-final';
    const hreflang = origin + '/en/target';
    const checks = [
      {
        check: 'seo_relationship_hreflang_target_noindex',
        category: 'url relationships',
        scope: 'site',
        severity: 'warning',
        status: 'failed',
        url: source,
        message: 'Hreflang target is noindex',
        recommendation: null,
        evidence: {
          rootCauseId: 'shared-evidence-urls',
          confidence: 'confirmed',
          relationshipRole: 'cause',
          sourceUrl: source,
          targetFinalUrl: target,
          hreflangUrl: hreflang,
        },
        ruleVersion: '1.0',
      },
      {
        check: 'seo_relationship_canonical_target_http_error',
        category: 'url relationships',
        scope: 'site',
        severity: 'warning',
        status: 'failed',
        url: source,
        message: 'Canonical target has an HTTP error',
        recommendation: null,
        evidence: {
          rootCauseId: 'shared-evidence-urls',
          confidence: 'confirmed',
          relationshipRole: 'cause',
          sourceUrl: source,
          canonicalUrl: target,
          canonicalFinalUrl: canonicalFinal,
        },
        ruleVersion: '1.0',
      },
      {
        check: 'seo_relationship_sitemap_target_noindex',
        category: 'url relationships',
        scope: 'site',
        severity: 'warning',
        status: 'failed',
        url: target,
        message: 'Sitemap contains a noindex target',
        recommendation: null,
        evidence: {
          rootCauseId: 'shared-evidence-urls',
          confidence: 'confirmed',
          relationshipRole: 'cause',
          sourceSitemap: sitemap,
          sitemapUrl: sitemap,
          targetFinalUrl: target,
        },
        ruleVersion: '1.0',
      },
    ] as ProCrossPageAnalysisResult['checkResults'];

    const result = analyzeProDeepPatterns(graph([], []), crossPage(checks));

    expect(result.relationshipRootCauses[0]?.sourceUrls).toEqual([sitemap, source]);
    expect(result.relationshipRootCauses[0]?.targetUrls).toEqual(
      [canonicalFinal, hreflang, target].sort((a, b) => a.localeCompare(b)),
    );
  });

  it('marks deep analysis partial when the graph records failed fetches', () => {
    const url = origin + '/download';
    const graphWithFailedFetch = graph([fetchedPage(url, [pageCheck(url)])], [node(url)]);
    graphWithFailedFetch.stats.failedPages = 1;
    graphWithFailedFetch.checkpoint!.failedPages = 1;

    const result = analyzeProDeepPatterns(graphWithFailedFetch, crossPage());

    expect(result.analyzedPages).toBe(1);
    expect(result.status).toBe('partial');
  });
});
