import { describe, expect, it, vi } from 'vitest';
import { buildProRouteGraph, type ProFetchedRoutePage } from './graph-traversal.js';

const origin = 'https://www.example.com';
const terminalUrl = origin + '/catalog/product';

function page(url: string, input: Partial<ProFetchedRoutePage> = {}): ProFetchedRoutePage {
  return {
    requestedUrl: url,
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

describe('buildProRouteGraph', () => {
  it('requires successful preflight before any route fetch', async () => {
    const fetchPage = vi.fn();
    await expect(buildProRouteGraph({
      preflight: { ok: false, submittedUrl: terminalUrl, stopReason: 'ambiguous_host' },
      terminalPage: page(terminalUrl),
      fetchPage,
    })).rejects.toThrow(/preflight failed/i);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it('walks verified breadcrumb parents and independent URL candidates on the www primary origin', async () => {
    const categoryUrl = origin + '/catalog';
    const rootUrl = origin + '/';
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        breadcrumbs: [{ targetUrl: categoryUrl, position: 1, label: 'Catalog', source: 'microdata' }],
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
      preflight, terminalPage: terminal, fetchPage,
    });

    expect(graph.primaryOrigin).toBe(origin);
    expect(graph.terminalUrl).toBe(terminalUrl);
    expect(fetchPage).toHaveBeenCalledWith(categoryUrl, expect.any(AbortSignal));
    expect(fetchPage).toHaveBeenCalledWith(rootUrl, expect.any(AbortSignal));
    expect(graph.nodes.map((node) => node.url)).toContain(categoryUrl);
    expect(graph.nodes.map((node) => node.url)).toContain(rootUrl);
    expect(graph.edges).toContainEqual(expect.objectContaining({
      from: categoryUrl,
      to: terminalUrl,
      relation: 'internal_parent_child',
      verification: 'verified',
    }));
    expect(graph.edges).toContainEqual(expect.objectContaining({
      from: terminalUrl,
      to: categoryUrl,
      relation: 'breadcrumb_parent',
      verification: 'verified',
    }));
    expect(graph.stats.fetchedPages).toBe(3);
  });

  it('fetches apex and www variants as the same in-scope site', async () => {
    const apexCategory = 'https://example.com/catalog';
    const apexLanguage = 'https://example.com/en/product';
    const apexCanonical = 'https://example.com/canonical';
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        breadcrumbs: [{ targetUrl: apexCategory, position: 1, label: 'Catalog' }],
        hreflang: [{ lang: 'en', resolvedUrl: apexLanguage }],
      },
      canonicalUrl: apexCanonical,
    });
    const fetchPage = vi.fn(async (url: string) => page(url));
    const graph = await buildProRouteGraph({ preflight, terminalPage: terminal, fetchPage });

    expect(fetchPage).toHaveBeenCalledWith(apexCategory, expect.any(AbortSignal));
    expect(fetchPage).toHaveBeenCalledWith(apexLanguage, expect.any(AbortSignal));
    expect(fetchPage).toHaveBeenCalledWith(apexCanonical, expect.any(AbortSignal));
    expect(graph.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ url: apexCategory, fetchState: 'verified' }),
      expect.objectContaining({ url: apexLanguage, fetchState: 'verified' }),
      expect.objectContaining({ url: apexCanonical, fetchState: 'verified' }),
    ]));
  });

  it('keeps cross-domain hreflang as declared evidence without fetching outside root/www scope', async () => {
    const alternateUrl = 'https://example.de/produkt';
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        hreflang: [{ lang: 'de', resolvedUrl: alternateUrl }],
      },
    });
    const fetchPage = vi.fn(async (url: string) => page(url));
    const graph = await buildProRouteGraph({ preflight, terminalPage: terminal, fetchPage });

    expect(fetchPage).not.toHaveBeenCalledWith(alternateUrl, expect.any(AbortSignal));
    expect(graph.edges).toContainEqual(expect.objectContaining({
      from: terminalUrl, to: alternateUrl, relation: 'hreflang',
      source: 'hreflang', verification: 'declared', language: 'de',
      details: expect.stringContaining('outside the root/www host scope'),
    }));
    expect(graph.nodes).toContainEqual(expect.objectContaining({
      url: alternateUrl, kind: 'language_alternate', fetchState: 'not_fetched',
      failureReason: expect.stringContaining('outside the root/www host scope'),
    }));
    expect(graph.edges.some((edge) => edge.to === alternateUrl && edge.relation === 'breadcrumb_parent')).toBe(false);
  });

  it('counts unique language URLs, not duplicate hreflang declarations, against the language budget', async () => {
    const germanUrl = origin + '/de/catalog/product';
    const frenchUrl = origin + '/fr/catalog/product';
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        htmlLang: 'uk',
        hreflang: [
          { lang: 'de', resolvedUrl: germanUrl },
          { lang: 'de', resolvedUrl: germanUrl },
          { lang: 'de', resolvedUrl: germanUrl },
          { lang: 'fr', resolvedUrl: frenchUrl },
        ],
      },
    });
    const fetchPage = vi.fn(async (url: string) => page(url));
    const graph = await buildProRouteGraph({
      preflight, terminalPage: terminal, fetchPage, maxLanguagePages: 3,
    });

    expect(fetchPage).toHaveBeenCalledWith(germanUrl, expect.any(AbortSignal));
    expect(fetchPage).toHaveBeenCalledWith(frenchUrl, expect.any(AbortSignal));
    expect(fetchPage.mock.calls.filter(([url]) => url === germanUrl)).toHaveLength(1);
    expect(fetchPage.mock.calls.filter(([url]) => url === frenchUrl)).toHaveLength(1);
    expect(graph.nodes.filter((node) => node.kind === 'language_alternate' && node.fetchState === 'verified'))
      .toHaveLength(2);
  });

  it('confirms hreflang reciprocity only when the target points back with the source language', async () => {
    const alternateUrl = origin + '/de/produkt';
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl, htmlLang: 'uk',
        hreflang: [{ lang: 'de', resolvedUrl: alternateUrl }],
      },
    });
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      fetchPage: async (url) => page(url, {
        pageFacts: {
          sourceUrl: url, htmlLang: 'de',
          hreflang: [{ lang: 'uk-UA', resolvedUrl: terminalUrl }],
        },
      }),
    });

    expect(graph.edges).toContainEqual(expect.objectContaining({
      from: terminalUrl, to: alternateUrl, relation: 'hreflang',
      verification: 'verified', language: 'de',
    }));
  });

  it('normalizes locale tags using the shared primary-language semantics', async () => {
    const alternateUrl = origin + '/en-gb/product';
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl, htmlLang: 'en-US',
        hreflang: [{ lang: 'en-GB', resolvedUrl: alternateUrl }],
      },
    });
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      fetchPage: async (url) => page(url, {
        pageFacts: {
          sourceUrl: url, htmlLang: 'en-GB',
          hreflang: [{ lang: 'en-US', resolvedUrl: terminalUrl }],
        },
      }),
    });

    expect(graph.edges).toContainEqual(expect.objectContaining({
      from: terminalUrl, to: alternateUrl, relation: 'hreflang', verification: 'verified',
    }));
    expect(graph.findings).not.toContainEqual(expect.objectContaining({
      code: 'hreflang_not_reciprocal', from: terminalUrl, to: alternateUrl,
    }));
  });

  it('does not treat x-default as a reciprocal language declaration', async () => {
    const alternateUrl = origin + '/fallback';
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl, htmlLang: 'uk',
        hreflang: [{ lang: 'en', resolvedUrl: alternateUrl }],
      },
    });
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      fetchPage: async (url) => page(url, {
        pageFacts: {
          sourceUrl: url, htmlLang: 'en',
          hreflang: [{ lang: 'x-default', resolvedUrl: terminalUrl }],
        },
      }),
    });

    expect(graph.edges).toContainEqual(expect.objectContaining({
      from: terminalUrl, to: alternateUrl, relation: 'hreflang', verification: 'not_observed',
    }));
    expect(graph.findings).toContainEqual(expect.objectContaining({
      code: 'hreflang_not_reciprocal', from: terminalUrl, to: alternateUrl,
    }));
  });

  it('flags a canonical target that redirects instead of returning 200 at the declared URL', async () => {
    const canonicalUrl = origin + '/preferred';
    const redirectedUrl = origin + '/preferred-final';
    const terminal = page(terminalUrl, {
      pageFacts: { sourceUrl: terminalUrl, canonical: canonicalUrl },
      canonicalUrl,
    });
    const graph = await buildProRouteGraph({
      preflight,
      terminalPage: terminal,
      fetchPage: async (url) => url === canonicalUrl
        ? page(url, {
          finalUrl: redirectedUrl,
          canonicalUrl: redirectedUrl,
          pageFacts: { sourceUrl: redirectedUrl, canonical: redirectedUrl },
          redirectChain: [{ from: canonicalUrl, to: redirectedUrl, status: 301 }],
        })
        : page(url),
    });

    expect(graph.edges).toContainEqual(expect.objectContaining({
      from: terminalUrl,
      to: redirectedUrl,
      relation: 'canonical',
      verification: 'conflict',
    }));
    expect(graph.findings).toContainEqual(expect.objectContaining({
      code: 'canonical_target_redirects',
      severity: 'error',
    }));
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
      preflight, terminalPage: terminal, maxPages: 2,
      fetchPage: async (url) => page(url),
    });

    expect(graph.stats.fetchedPages).toBe(2);
    expect(graph.stats.truncated).toBe(true);
    expect(graph.stopReasons).toContain('Maximum fetched-page limit reached');
    expect(graph.nodes).toContainEqual(expect.objectContaining({
      url: origin + '/', fetchState: 'not_fetched',
    }));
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
      expect(graph.nodes).toContainEqual(expect.objectContaining({
        url: origin + '/catalog', fetchState: 'not_fetched',
      }));
    } finally {
      now.mockRestore();
    }
  });

  it('records non-HTML and failed pages as unavailable, not verified route nodes', async () => {
    const terminal = page(terminalUrl, {
      pageFacts: {
        sourceUrl: terminalUrl,
        breadcrumbs: [{ targetUrl: origin + '/missing', position: 1, label: 'Missing' }],
      },
    });
    const graph = await buildProRouteGraph({
      preflight, terminalPage: terminal,
      fetchPage: async (url) => page(url, {
        status: 404, contentType: 'text/html', pageFacts: null, failureReason: 'HTTP 404',
      }),
    });

    expect(graph.nodes).toContainEqual(expect.objectContaining({
      url: origin + '/missing', fetchState: 'unavailable', status: 404,
    }));
    expect(graph.edges).toContainEqual(expect.objectContaining({
      to: origin + '/missing', relation: 'breadcrumb_parent', verification: 'unavailable',
    }));
    expect(graph.stats.failedPages).toBeGreaterThan(0);
  });
});
