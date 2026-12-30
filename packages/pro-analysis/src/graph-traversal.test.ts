import { describe, expect, it, vi } from 'vitest';
import { buildProRouteGraph, type ProFetchedRoutePage } from './graph-traversal.js';

const origin = 'https://www.example.com';
const terminalUrl = origin + '/catalog/product';
const rootTerminalUrl = origin + '/route-terminal';
const homepageUrl = origin + '/';

function page(url: string, input: Partial<ProFetchedRoutePage> = {}): ProFetchedRoutePage {
  return {
    requestedUrl: url,
    pageAnalysis: {
      context: {
        url,
        page: {
          title: url,
          metaDescription: null,
          canonical: url,
          metaRobots: null,
          htmlLang: null,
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
    finalUrl: url,
    status: 200,
    contentType: 'text/html; charset=utf-8',
    pageFacts: { sourceUrl: url, title: url },
    internalLinks: [],
    indexable: true,
    canonicalUrl: url,
    redirectChain: [],
    ...input,
  };
}

const preflight = {
  ok: true as const,
  primaryOrigin: origin,
  normalizedTerminalUrl: terminalUrl,
  terminalStatus: 200 as const,
};

const rootPreflight = { ...preflight, normalizedTerminalUrl: rootTerminalUrl };
const homepagePreflight = { ...preflight, normalizedTerminalUrl: homepageUrl };

describe('buildProRouteGraph', () => {
  it('requires successful preflight before any route fetch', async () => {
    const fetchPage = vi.fn();
    await expect(
      buildProRouteGraph({
        preflight: { ok: false, submittedUrl: terminalUrl, stopReason: 'ambiguous_host' },
        terminalPage: page(terminalUrl),
        fetchPage,
      }),
    ).rejects.toThrow(/preflight failed/i);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it('walks verified breadcrumb parents and independent URL candidates on the www primary origin', async () => {
    const categoryUrl = origin + '/catalog';
    const rootUrl = origin + '/';
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        breadcrumbs: [
          { targetUrl: categoryUrl, position: 1, label: 'Catalog', source: 'microdata' },
        ],
      },
    });
    const category = page(categoryUrl, {
      pageFacts: {
        sourceUrl: categoryUrl,
        breadcrumbs: [{ targetUrl: rootUrl, position: 0, label: 'Home', source: 'microdata' }],
      },
      internalLinks: [terminalUrl],
    });
    const root = page(rootUrl, { pageFacts: { sourceUrl: rootUrl } });
    const fetchPage = vi.fn(async (url: string) => {
      if (url === categoryUrl) return category;
      if (url === rootUrl) return root;
      throw new Error('Unexpected URL ' + url);
    });

    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      fetchPage,
    });

    expect(graph.primaryOrigin).toBe(origin);
    expect(graph.terminalUrl).toBe(terminalUrl);
    expect(fetchPage).toHaveBeenCalledWith(categoryUrl, expect.any(AbortSignal));
    expect(fetchPage).toHaveBeenCalledWith(rootUrl, expect.any(AbortSignal));
    expect(graph.nodes.map((node) => node.url)).toContain(categoryUrl);
    expect(graph.nodes.map((node) => node.url)).toContain(rootUrl);
    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        from: categoryUrl,
        to: terminalUrl,
        relation: 'internal_parent_child',
        verification: 'verified',
      }),
    );
    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        from: terminalUrl,
        to: categoryUrl,
        relation: 'breadcrumb_parent',
        verification: 'verified',
      }),
    );
    expect(graph.stats.fetchedPages).toBe(3);
  });

  it('keeps hreflang as a parallel branch and does not treat it as a parent', async () => {
    const alternateUrl = 'https://example.com/produkt';
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        hreflang: [{ lang: 'de', resolvedUrl: alternateUrl }],
      },
    });
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      fetchPage: async (url) => page(url),
    });

    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        from: terminalUrl,
        to: alternateUrl,
        relation: 'hreflang',
        source: 'hreflang',
        verification: 'not_observed',
        language: 'de',
      }),
    );
    expect(graph.nodes).toContainEqual(
      expect.objectContaining({
        url: alternateUrl,
        kind: 'language_alternate',
        fetchState: 'verified',
      }),
    );
    expect(
      graph.edges.some((edge) => edge.to === alternateUrl && edge.relation === 'breadcrumb_parent'),
    ).toBe(false);
  });

  it('confirms hreflang reciprocity only when the target points back with the source language', async () => {
    const alternateUrl = 'https://example.com/produkt';
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        htmlLang: 'uk',
        hreflang: [{ lang: 'de', resolvedUrl: alternateUrl }],
      },
    });
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      fetchPage: async (url) =>
        page(url, {
          pageFacts: {
            sourceUrl: url,
            htmlLang: 'de',
            hreflang: [{ lang: 'uk', resolvedUrl: terminalUrl }],
          },
        }),
    });

    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        from: terminalUrl,
        to: alternateUrl,
        relation: 'hreflang',
        verification: 'verified',
        language: 'de',
      }),
    );
  });

  it('treats base and regional language tags as compatible for hreflang reciprocity', async () => {
    const alternateUrl = 'https://example.com/produkt';
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        htmlLang: 'uk-UA',
        hreflang: [{ lang: 'de', resolvedUrl: alternateUrl }],
      },
    });
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      fetchPage: async (url) =>
        page(url, {
          pageFacts: {
            sourceUrl: url,
            htmlLang: 'de',
            hreflang: [{ lang: 'uk', resolvedUrl: terminalUrl }],
          },
        }),
    });

    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        from: terminalUrl,
        to: alternateUrl,
        relation: 'hreflang',
        verification: 'verified',
      }),
    );
  });

  it('retains full standard page analysis for every fetched language version', async () => {
    const alternateUrl = origin + '/en/product';
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        htmlLang: 'uk',
        hreflang: [{ lang: 'en', resolvedUrl: alternateUrl }],
      },
    });
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      fetchPage: async (url) =>
        page(url, {
          pageFacts:
            url === alternateUrl
              ? {
                  sourceUrl: url,
                  htmlLang: 'en',
                  hreflang: [{ lang: 'uk', resolvedUrl: terminalUrl }],
                }
              : { sourceUrl: url },
        }),
    });

    expect(graph.checkpoint?.fetchedPages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requestedUrl: terminalUrl,
          pageAnalysis: expect.objectContaining({
            context: expect.objectContaining({ url: terminalUrl }),
          }),
        }),
        expect.objectContaining({
          requestedUrl: alternateUrl,
          pageAnalysis: expect.objectContaining({
            context: expect.objectContaining({ url: alternateUrl }),
          }),
        }),
      ]),
    );
    expect(graph.checkpoint?.languagePages).toBe(2);
  });

  it('does not mark a fetched HTML page fully verified when standard page analysis is missing', async () => {
    const alternateUrl = origin + '/en/product';
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: page(terminalUrl, {
        pageFacts: {
          sourceUrl: terminalUrl,
          hreflang: [{ lang: 'en', resolvedUrl: alternateUrl }],
        },
      }),
      fetchPage: async (url) => page(url, { pageAnalysis: null }),
    });

    expect(graph.nodes).toContainEqual(
      expect.objectContaining({
        url: alternateUrl,
        fetchState: 'unavailable',
        failureReason: 'Standard page analysis did not complete',
      }),
    );
    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        from: terminalUrl,
        to: alternateUrl,
        relation: 'hreflang',
        verification: 'unavailable',
        details: 'Standard page analysis did not complete',
      }),
    );
    expect(graph.checkpoint?.fetchedUrls).toContain(alternateUrl);
  });

  it('records canonical targets without expanding the selected route', async () => {
    const canonicalUrl = origin + '/preferred';
    const terminal = page(terminalUrl, {
      pageFacts: { sourceUrl: terminalUrl, canonical: canonicalUrl },
      canonicalUrl,
    });
    const fetchPage = vi.fn(async (url: string) => page(url));
    const graph = await buildProRouteGraph({ preflight, terminalPage: terminal, fetchPage });

    expect(fetchPage).not.toHaveBeenCalledWith(canonicalUrl, expect.anything());
    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        from: terminalUrl,
        to: canonicalUrl,
        relation: 'canonical',
        verification: 'declared',
      }),
    );
    expect(graph.nodes.map((node) => node.url)).not.toContain(canonicalUrl);
    expect(graph.findings).not.toContainEqual(
      expect.objectContaining({
        code: 'canonical_target_redirects',
      }),
    );
  });

  it('stops at the page budget and reports truncation instead of implying a complete graph', async () => {
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        breadcrumbs: [
          { targetUrl: origin + '/catalog', position: 1, label: 'Catalog' },
          { targetUrl: origin + '/shop', position: 2, label: 'Shop' },
        ],
      },
    });
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      maxPages: 2,
      fetchPage: async (url) => page(url),
    });

    expect(graph.stats.fetchedPages).toBe(2);
    expect(graph.stats.truncated).toBe(true);
    expect(graph.stopReasons).toContain('Maximum fetched-page limit reached');
    expect(graph.nodes).toContainEqual(
      expect.objectContaining({
        url: origin + '/',
        fetchState: 'not_fetched',
      }),
    );
  });

  it('does not start another fetch after the external signal aborts an active page', async () => {
    const controller = new AbortController();
    const fetchPage = vi.fn(async (url: string, _signal?: AbortSignal) => {
      controller.abort(new Error('Pro traversal cancelled'));
      return page(url);
    });

    await expect(
      buildProRouteGraph({
        preflight,
        terminalPage: page(terminalUrl, {
          internalLinks: [origin + '/first', origin + '/second'],
        }),
        signal: controller.signal,
        fetchPage,
      }),
    ).rejects.toThrow('Pro traversal cancelled');

    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage.mock.calls[0]?.[1]?.aborted).toBe(true);
  });

  it('keeps queued candidates visible when the overall execution time budget is exhausted', async () => {
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValueOnce(0).mockReturnValue(1_001);
    const fetchPage = vi.fn();
    try {
      const graph = await buildProRouteGraph({
        preflight,
        terminalPage: page(terminalUrl, {
          pageFacts: {
            sourceUrl: terminalUrl,
            breadcrumbs: [{ targetUrl: origin + '/catalog', position: 1, label: 'Catalog' }],
          },
        }),
        fetchPage,
        maxDurationMs: 1_000,
      });

      expect(fetchPage).not.toHaveBeenCalled();
      expect(graph.stats.truncated).toBe(true);
      expect(graph.stopReasons).toContain('Execution time budget reached');
      expect(graph.nodes).toContainEqual(
        expect.objectContaining({
          url: origin + '/catalog',
          fetchState: 'not_fetched',
        }),
      );
    } finally {
      now.mockRestore();
    }
  });

  it('resumes a time-sliced traversal from its persisted checkpoint without refetching completed pages', async () => {
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValueOnce(0).mockReturnValue(1_001);
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        breadcrumbs: [{ targetUrl: origin + '/catalog', position: 1, label: 'Catalog' }],
      },
    });
    let firstSlice: Awaited<ReturnType<typeof buildProRouteGraph>>;
    try {
      firstSlice = await buildProRouteGraph({
        preflight,
        terminalPage: terminal,
        maxDurationMs: 1_000,
        fetchPage: vi.fn(),
      });
    } finally {
      now.mockRestore();
    }

    expect(firstSlice.stats.truncated).toBe(true);
    expect(firstSlice.checkpoint!.resumable).toBe(true);
    expect(firstSlice.checkpoint!.queue.map((item) => item.url)).toContain(origin + '/catalog');

    const fetchPage = vi.fn(async (url: string) => page(url));
    const resumed = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      checkpoint: JSON.parse(JSON.stringify(firstSlice.checkpoint)),
      fetchPage,
    });

    expect(fetchPage).toHaveBeenCalledWith(origin + '/catalog', expect.any(AbortSignal));
    expect(resumed.stats.truncated).toBe(false);
    expect(resumed.checkpoint!.queue).toHaveLength(0);
    expect(resumed.stats.fetchedPages).toBe(3);
    expect(resumed.nodes.map((node) => node.url)).toContain(origin + '/');
  });

  it('preserves standard page context and findings across checkpoint resume', async () => {
    const pageAnalysis = {
      context: {
        url: terminalUrl,
        page: {
          title: 'Product',
          metaDescription: null,
          canonical: terminalUrl,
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
      checkResults: [
        {
          check: 'missing_h1',
          category: 'headings',
          scope: 'page' as const,
          severity: 'warning' as const,
          status: 'failed' as const,
          url: terminalUrl,
          message: 'Missing H1',
          recommendation: 'Add an H1',
          evidence: {},
          ruleVersion: '1.0',
        },
      ],
    };
    const terminal = page(terminalUrl, {
      pageAnalysis,
      pageFacts: {
        sourceUrl: terminalUrl,
        breadcrumbs: [{ targetUrl: origin + '/catalog', position: 1, label: 'Catalog' }],
      },
    });
    const firstSlice = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      maxPages: 1,
      fetchPage: async (url) => page(url),
    });
    const persisted = JSON.parse(JSON.stringify(firstSlice.checkpoint));

    expect(persisted.fetchedPages[0].pageAnalysis).toEqual(pageAnalysis);
    const legacyCheckpoint = JSON.parse(JSON.stringify(persisted));
    delete legacyCheckpoint.fetchedPages[0].pageAnalysis;
    const resumed = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      checkpoint: legacyCheckpoint,
      fetchPage: async (url) => page(url),
    });

    expect(resumed.checkpoint?.fetchedPages[0]?.pageAnalysis).toEqual(pageAnalysis);
  });

  it('records non-HTML and failed pages as unavailable, not verified route nodes', async () => {
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        breadcrumbs: [{ targetUrl: origin + '/missing', position: 1, label: 'Missing' }],
      },
    });
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      fetchPage: async (url) =>
        page(url, {
          status: 404,
          contentType: 'text/html',
          pageFacts: null,
          failureReason: 'HTTP 404',
        }),
    });

    expect(graph.nodes).toContainEqual(
      expect.objectContaining({
        url: origin + '/missing',
        fetchState: 'unavailable',
        status: 404,
      }),
    );
    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        to: origin + '/missing',
        relation: 'breadcrumb_parent',
        verification: 'unavailable',
      }),
    );
    expect(graph.stats.failedPages).toBeGreaterThan(0);
  });

  it('keeps internal links as relationship evidence without expanding the selected route', async () => {
    const aboutUrl = origin + '/about';
    const externalSubdomain = 'https://shop.example.com/private';
    const terminal = page(terminalUrl, { internalLinks: [aboutUrl, externalSubdomain] });
    const fetchPage = vi.fn(async (url: string) => page(url));
    const graph = await buildProRouteGraph({ preflight, terminalPage: terminal, fetchPage });

    expect(fetchPage).not.toHaveBeenCalledWith(aboutUrl, expect.anything());
    expect(fetchPage).not.toHaveBeenCalledWith(externalSubdomain, expect.anything());
    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        from: terminalUrl,
        to: aboutUrl,
        relation: 'internal_link',
        source: 'internal_link',
        verification: 'candidate',
      }),
    );
    expect(graph.nodes.map((node) => node.url)).not.toContain(aboutUrl);
    expect(graph.nodes.map((node) => node.url)).not.toContain(externalSubdomain);
  });

  it('does not fetch hreflang targets outside the root/www site scope', async () => {
    const externalUrl = 'https://other.example.net/page';
    const fetchPage = vi.fn(async (url: string) => page(url));
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: page(terminalUrl, {
        pageFacts: { sourceUrl: terminalUrl, hreflang: [{ lang: 'en', resolvedUrl: externalUrl }] },
      }),
      fetchPage,
    });

    expect(fetchPage).not.toHaveBeenCalledWith(externalUrl, expect.anything());
    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        from: terminalUrl,
        to: externalUrl,
        relation: 'hreflang',
        verification: 'unavailable',
      }),
    );
    expect(graph.nodes.map((node) => node.url)).not.toContain(externalUrl);
  });

  it('prioritizes declared route evidence over weaker internal-link and URL-path candidates', async () => {
    const breadcrumbUrl = origin + '/catalog';
    const linkedUrl = origin + '/promotions';
    const fetchPage = vi.fn(async (url: string) => page(url));
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: page(terminalUrl, {
        pageFacts: {
          sourceUrl: terminalUrl,
          breadcrumbs: [{ targetUrl: breadcrumbUrl, position: 1, label: 'Catalog' }],
        },
        internalLinks: [linkedUrl],
      }),
      maxPages: 2,
      fetchPage,
    });

    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage).toHaveBeenCalledWith(breadcrumbUrl, expect.any(AbortSignal));
    expect(fetchPage).not.toHaveBeenCalledWith(linkedUrl, expect.anything());
    expect(graph.nodes.map((node) => node.url)).not.toContain(linkedUrl);
  });

  it('enforces the independent language-page budget without partially fetching a group', async () => {
    const alternateUrls = Array.from({ length: 30 }, (_, index) => origin + '/language-' + index);
    const fetchPage = vi.fn(async (url: string) => page(url));
    const graph = await buildProRouteGraph({
      preflight: rootPreflight,
      terminalPage: page(rootTerminalUrl, {
        pageFacts: {
          sourceUrl: rootTerminalUrl,
          hreflang: alternateUrls.map((url, index) => ({
            lang: 'x-' + index,
            resolvedUrl: url,
          })),
        },
      }),
      maxPages: 100,
      maxLanguagePages: 30,
      fetchPage,
    });

    expect(graph.limits).toMatchObject({ maxPages: 100, maxLanguagePages: 30 });
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage).toHaveBeenCalledWith(origin + '/', expect.any(AbortSignal));
    for (const url of alternateUrls) {
      expect(fetchPage).not.toHaveBeenCalledWith(url, expect.anything());
    }
    expect(graph.checkpoint?.languagePages).toBe(1);
    expect(graph.checkpoint?.languagePageUrls).toEqual(
      expect.arrayContaining([rootTerminalUrl, ...alternateUrls]),
    );
    expect(graph.stopReasons).toContain(
      'A complete language group does not fit in the remaining language-page budget',
    );
    for (const url of alternateUrls) {
      expect(graph.nodes).toContainEqual(
        expect.objectContaining({
          url,
          fetchState: 'not_fetched',
          failureReason:
            'Not fetched because the complete language group does not fit in the remaining language-page budget',
        }),
      );
    }
  });

  it('counts unique language URLs rather than duplicate hreflang declarations', async () => {
    const alternateUrl = origin + '/en/product';
    const fetchPage = vi.fn(async (url: string) => page(url));
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: page(terminalUrl, {
        pageFacts: {
          sourceUrl: terminalUrl,
          hreflang: [
            { lang: 'en', resolvedUrl: alternateUrl },
            { lang: 'fr', resolvedUrl: alternateUrl },
          ],
        },
      }),
      maxPages: 10,
      maxLanguagePages: 2,
      fetchPage,
    });

    expect(fetchPage.mock.calls.filter(([url]) => url === alternateUrl)).toHaveLength(1);
    expect(graph.checkpoint?.languagePages).toBe(2);
    expect(graph.checkpoint?.languagePageUrls?.filter((url) => url === alternateUrl)).toHaveLength(
      1,
    );
  });

  it('retains the shared crawler template signal on verified graph nodes', async () => {
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: page(terminalUrl, {
        templateSignal: {
          type: 'product',
          confidence: 0.9,
          evidence: ['Schema.org Product', 'Product price block'],
          schemaTypes: ['product'],
          platformHints: [],
          structuralFingerprint: ['main', 'product-gallery'],
        },
      }),
      fetchPage: async (url) => page(url),
    });

    expect(graph.nodes.find((node) => node.url === terminalUrl)).toMatchObject({
      templateType: 'product',
      templateConfidence: 0.9,
      templateEvidence: ['Schema.org Product', 'Product price block'],
    });
  });

  it('uses an absolute deadline from the earlier preflight stage and preserves queued work', async () => {
    const candidateUrl = origin + '/catalog';
    const fetchPage = vi.fn();
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: page(terminalUrl, {
        pageFacts: {
          sourceUrl: terminalUrl,
          breadcrumbs: [{ targetUrl: candidateUrl, position: 1, label: 'Catalog' }],
        },
      }),
      fetchPage,
      maxDurationMs: 240_000,
      deadlineAt: Date.now() - 1,
    });

    expect(fetchPage).not.toHaveBeenCalled();
    expect(graph.stopReasons).toContain('Execution time budget reached');
    expect(graph.checkpoint?.resumable).toBe(true);
    expect(graph.checkpoint?.queue.map((item) => item.url)).toContain(candidateUrl);
  });

  it('rebuilds a Stage 3A checkpoint that predates structural template fingerprints', async () => {
    const categoryUrl = origin + '/catalog';
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        breadcrumbs: [{ targetUrl: categoryUrl, position: 1, label: 'Catalog' }],
      },
      templateSignal: {
        type: 'product',
        confidence: 0.9,
        evidence: ['product detail structure'],
        schemaTypes: ['product'],
        platformHints: [],
        structuralFingerprint: ['main:h1', 'product:price'],
      },
    });
    const firstSlice = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      maxPages: 1,
      fetchPage: async (url) => page(url),
    });
    const stage3aCheckpoint = JSON.parse(JSON.stringify(firstSlice.checkpoint));
    stage3aCheckpoint.version = 1;
    for (const graphNode of stage3aCheckpoint.nodes) {
      delete graphNode.templateFingerprint;
    }

    const fetchPage = vi.fn(async (url: string) => page(url));
    const resumed = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      checkpoint: stage3aCheckpoint,
      fetchPage,
    });

    expect(fetchPage).toHaveBeenCalledWith(categoryUrl, expect.any(AbortSignal));
    expect(resumed.checkpoint?.version).toBe(3);
    expect(resumed.nodes.find((item) => item.url === terminalUrl)?.templateFingerprint).toEqual([
      'main:h1',
      'product:price',
    ]);
  });

  it('preserves separate fetched-page analyses when requested URLs converge on one final URL', async () => {
    const firstRequestedUrl = origin + '/legacy-product-a';
    const secondRequestedUrl = origin + '/legacy-product-b';
    const sharedFinalUrl = origin + '/product';
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        breadcrumbs: [
          { targetUrl: firstRequestedUrl, position: 1, label: 'First parent' },
          { targetUrl: secondRequestedUrl, position: 2, label: 'Second parent' },
        ],
      },
    });
    const fetchPage = vi.fn(async (url: string) =>
      page(url, { finalUrl: sharedFinalUrl, pageFacts: { sourceUrl: url, title: url } }),
    );

    const graph = await buildProRouteGraph({ preflight, terminalPage: terminal, fetchPage });
    const fetched = graph.checkpoint?.fetchedPages ?? [];

    expect(fetchPage.mock.calls.filter(([url]) => url === firstRequestedUrl)).toHaveLength(1);
    expect(fetchPage.mock.calls.filter(([url]) => url === secondRequestedUrl)).toHaveLength(1);
    expect(fetched.map((item) => item.requestedUrl)).toEqual(
      expect.arrayContaining([terminalUrl, firstRequestedUrl, secondRequestedUrl]),
    );
    expect(
      fetched.find((item) => item.requestedUrl === firstRequestedUrl)?.pageAnalysis,
    ).toBeDefined();
    expect(
      fetched.find((item) => item.requestedUrl === secondRequestedUrl)?.pageAnalysis,
    ).toBeDefined();
  });

  it('analyzes only the submitted homepage and does not follow links or hreflang', async () => {
    const childUrl = origin + '/category';
    const languageUrl = origin + '/en/';
    const canonicalUrl = origin + '/preferred-home';
    const terminal = page(homepageUrl, {
      internalLinks: [childUrl],
      pageFacts: {
        sourceUrl: homepageUrl,
        hreflang: [{ lang: 'en', resolvedUrl: languageUrl }],
        canonical: canonicalUrl,
      },
      canonicalUrl,
    });
    const fetchPage = vi.fn(async (url: string) => page(url));
    const graph = await buildProRouteGraph({
      preflight: homepagePreflight,
      terminalPage: terminal,
      fetchPage,
    });

    expect(fetchPage).not.toHaveBeenCalled();
    expect(graph.nodes.map((node) => node.url)).toEqual([homepageUrl]);
    expect(graph.stats.fetchedPages).toBe(1);
    expect(graph.edges).toEqual([]);
  });

  it('keeps the declaring page as hreflang provenance when a target was already queued as a URL parent candidate', async () => {
    const russianServiceUrl = origin + '/ru/service/ultrasonic-parts-cleaning/';
    const ukrainianServiceUrl = origin + '/service/ultrasonic-parts-cleaning/';
    const russianHomeUrl = origin + '/ru/';
    const russianHome = page(russianHomeUrl, {
      pageFacts: {
        sourceUrl: russianHomeUrl,
        htmlLang: 'ru',
        hreflang: [
          { lang: 'uk', resolvedUrl: homepageUrl },
          { lang: 'ru', resolvedUrl: russianHomeUrl },
        ],
      },
    });
    const ukrainianHome = page(homepageUrl, {
      pageFacts: {
        sourceUrl: homepageUrl,
        htmlLang: 'uk',
        hreflang: [
          { lang: 'uk', resolvedUrl: homepageUrl },
          { lang: 'ru', resolvedUrl: russianHomeUrl },
        ],
      },
    });
    const ukrainianService = page(ukrainianServiceUrl, {
      pageFacts: {
        sourceUrl: ukrainianServiceUrl,
        htmlLang: 'uk',
        hreflang: [
          { lang: 'uk', resolvedUrl: ukrainianServiceUrl },
          { lang: 'ru', resolvedUrl: russianServiceUrl },
        ],
      },
    });
    const terminal = page(russianServiceUrl, {
      pageFacts: {
        sourceUrl: russianServiceUrl,
        htmlLang: 'ru',
        hreflang: [
          { lang: 'uk', resolvedUrl: ukrainianServiceUrl },
          { lang: 'ru', resolvedUrl: russianServiceUrl },
        ],
      },
    });

    const graph = await buildProRouteGraph({
      preflight: { ...preflight, normalizedTerminalUrl: russianServiceUrl },
      terminalPage: terminal,
      fetchPage: async (url) => {
        if (url === homepageUrl) return ukrainianHome;
        if (url === russianHomeUrl) return russianHome;
        if (url === ukrainianServiceUrl) return ukrainianService;
        return page(url);
      },
    });

    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        from: homepageUrl,
        to: russianHomeUrl,
        relation: 'hreflang',
        verification: 'verified',
      }),
    );
    expect(graph.edges).not.toContainEqual(
      expect.objectContaining({
        from: russianServiceUrl,
        to: russianHomeUrl,
        relation: 'hreflang',
      }),
    );
    expect(graph.findings).not.toContainEqual(
      expect.objectContaining({
        code: 'hreflang_not_reciprocal',
        from: russianServiceUrl,
        to: russianHomeUrl,
      }),
    );
    expect(graph.edges).toContainEqual(
      expect.objectContaining({
        from: russianServiceUrl,
        to: ukrainianServiceUrl,
        relation: 'hreflang',
        verification: 'verified',
      }),
    );
  });

});
