import { describe, expect, it, vi } from 'vitest';
import type { HttpFetchResult, HttpFetcherOptions } from '@seo-inspector/crawler';
import { runProRouteAnalysis } from './engine.js';
import type { ProRootVariantOutcome } from './preflight.js';

const origin = 'https://www.example.com';
const terminalUrl = origin + '/catalog/product';

const rootVariants = [
  'http://example.com/',
  'http://www.example.com/',
  'https://example.com/',
  'https://www.example.com/',
];

function rootOutcomes(): ProRootVariantOutcome[] {
  return rootVariants.map((variantUrl) => ({
    variantUrl,
    finalUrl: origin + '/',
    status: 200,
    redirectChain:
      variantUrl === origin + '/' ? [] : [{ from: variantUrl, to: origin + '/', status: 301 }],
    failureReason: null,
  }));
}

function htmlResponse(url: string, html: string): HttpFetchResult {
  return {
    requestedUrl: url,
    finalUrl: url,
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: Buffer.from(html),
    text: html,
    redirectChain: [],
  };
}

describe('runProRouteAnalysis', () => {
  it('runs root preflight, fetches the exact www terminal URL, then traverses the route graph', async () => {
    const pages: Record<string, string> = {
      [terminalUrl + '?variant=blue']: `<html lang="uk"><head><title>Product</title></head><body>
        <nav aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/catalog">Catalog</a></li><li>Product</li></ol></nav>
        <main><h1>Product</h1></main></body></html>`,
      [origin + '/catalog']: `<html lang="uk"><head><title>Catalog</title></head><body>
        <nav aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li>Catalog</li></ol></nav>
        <main><a href="/catalog/product?variant=blue">Product</a></main></body></html>`,
      [origin + '/']:
        '<html lang="uk"><head><title>Home</title></head><body><main><h1>Home</h1></main></body></html>',
    };
    const fetchDocument = vi.fn(async (url: string, _options: HttpFetcherOptions) => {
      if (url.endsWith('/robots.txt')) {
        return {
          requestedUrl: url,
          finalUrl: url,
          status: 404,
          headers: { 'content-type': 'text/plain' },
          body: Buffer.alloc(0),
          text: '',
          redirectChain: [],
        };
      }
      const html = pages[url];
      if (!html) throw new Error('Unexpected URL: ' + url);
      return htmlResponse(url, html);
    });

    const result = await runProRouteAnalysis({
      submittedUrl: terminalUrl + '?variant=blue#reviews',
      checkRootVersions: async (variants) => ({
        ok: true,
        primaryOrigin: origin,
        variants: rootOutcomes().filter((item) => variants.includes(item.variantUrl)),
      }),
      fetchDocument,
      maxPages: 10,
    });

    expect(result.preflight.ok).toBe(true);
    expect(result.graph?.terminalUrl).toBe(terminalUrl + '?variant=blue');
    expect(fetchDocument).toHaveBeenCalledWith(
      terminalUrl + '?variant=blue',
      expect.objectContaining({ startUrl: origin }),
    );
    expect(result.graph?.nodes.map((node) => node.url)).toContain(origin + '/catalog');
    expect(result.graph?.nodes.map((node) => node.url)).toContain(origin + '/');
    expect(result.graph?.edges).toContainEqual(
      expect.objectContaining({
        from: origin + '/catalog',
        to: terminalUrl + '?variant=blue',
        relation: 'internal_parent_child',
        verification: 'verified',
      }),
    );
  });

  it('does not perform any HTTP fetch when root preflight is ambiguous', async () => {
    const fetchDocument = vi.fn();
    const result = await runProRouteAnalysis({
      submittedUrl: terminalUrl,
      checkRootVersions: async (variants) => ({
        ok: false,
        stopReason: 'ambiguous_host_configuration',
        variants: rootOutcomes().filter((item) => variants.includes(item.variantUrl)),
      }),
      fetchDocument,
    });

    expect(result.preflight.ok).toBe(false);
    expect(result.graph).toBeNull();
    expect(fetchDocument).not.toHaveBeenCalled();
  });
  it('integrates sitemap inventory into Pro discovery without requiring breadcrumbs', async () => {
    const sitemapUrl = origin + '/sitemap.xml';
    const listedUrl = origin + '/sitemap-category';
    const pages: Record<string, string> = {
      [terminalUrl]:
        '<html lang="uk"><head><title>Product</title></head><body><main><h1>Product</h1></main></body></html>',
      [listedUrl]:
        '<html lang="uk"><head><title>Category</title></head><body><main><h1>Category</h1></main></body></html>',
    };
    const fetchDocument = vi.fn(async (url: string, _options: HttpFetcherOptions) => {
      if (url.endsWith('/robots.txt')) {
        return {
          requestedUrl: url,
          finalUrl: url,
          status: 404,
          headers: { 'content-type': 'text/plain' },
          body: Buffer.alloc(0),
          text: '',
          redirectChain: [],
        };
      }
      if (url === sitemapUrl) {
        const xml =
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' +
          listedUrl +
          '</loc></url></urlset>';
        return {
          requestedUrl: url,
          finalUrl: url,
          status: 200,
          headers: { 'content-type': 'application/xml' },
          body: Buffer.from(xml),
          text: xml,
          redirectChain: [],
        };
      }
      const html = pages[url];
      if (!html) throw new Error('Unexpected URL: ' + url);
      return htmlResponse(url, html);
    });

    const result = await runProRouteAnalysis({
      submittedUrl: terminalUrl,
      checkRootVersions: async (variants) => ({
        ok: true,
        primaryOrigin: origin,
        variants: rootOutcomes().filter((item) => variants.includes(item.variantUrl)),
      }),
      fetchDocument,
      maxPages: 10,
    });

    expect(result.graph?.nodes.map((node) => node.url)).toContain(listedUrl);
    expect(result.graph?.edges).toContainEqual(
      expect.objectContaining({
        from: sitemapUrl,
        to: listedUrl,
        relation: 'sitemap_entry',
        source: 'sitemap',
        verification: 'verified',
      }),
    );
    expect(result.graph?.nodes.find((node) => node.url === listedUrl)?.fetchState).toBe('verified');
    expect(
      result.graph?.checkpoint?.crossPageContext?.sitemapEntries.map((entry) => entry.loc),
    ).toContain(listedUrl);
    expect(result.graph?.checkpoint?.crossPageContext?.robotsByOrigin[origin]?.status).toBe(
      'not_found',
    );
    expect(result.crossPageAnalysis?.analyzedPages).toBeGreaterThan(0);

    const completedCheckpoint = result.graph?.checkpoint;
    expect(completedCheckpoint).toBeDefined();
    const resumedWithValidCheckpoint = await runProRouteAnalysis({
      submittedUrl: terminalUrl,
      checkRootVersions: async (variants) => ({
        ok: true,
        primaryOrigin: origin,
        variants: rootOutcomes().filter((item) => variants.includes(item.variantUrl)),
      }),
      fetchDocument,
      checkpoint: completedCheckpoint!,
      maxPages: 10,
    });
    expect(fetchDocument.mock.calls.filter(([url]) => url === sitemapUrl)).toHaveLength(1);
    expect(fetchDocument.mock.calls.filter(([url]) => url === terminalUrl)).toHaveLength(1);
    expect(
      resumedWithValidCheckpoint.graph?.checkpoint?.crossPageContext?.sitemapEntries.map(
        (entry) => entry.loc,
      ),
    ).toContain(listedUrl);

    const invalidCheckpoint = {
      ...completedCheckpoint!,
      primaryOrigin: 'https://stale.example.net',
    };
    const resumedWithInvalidCheckpoint = await runProRouteAnalysis({
      submittedUrl: terminalUrl,
      checkRootVersions: async (variants) => ({
        ok: true,
        primaryOrigin: origin,
        variants: rootOutcomes().filter((item) => variants.includes(item.variantUrl)),
      }),
      fetchDocument,
      checkpoint: invalidCheckpoint,
      maxPages: 10,
    });

    expect(fetchDocument.mock.calls.filter(([url]) => url === sitemapUrl)).toHaveLength(2);
    expect(resumedWithInvalidCheckpoint.graph?.nodes.map((node) => node.url)).toContain(listedUrl);
    expect(
      resumedWithInvalidCheckpoint.graph?.nodes.find((node) => node.url === listedUrl)?.fetchState,
    ).toBe('verified');
  });
});
