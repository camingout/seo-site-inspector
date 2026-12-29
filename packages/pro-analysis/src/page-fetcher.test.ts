import { describe, expect, it, vi } from 'vitest';
import { analyzeParsedPage } from '@seo-inspector/analysis-engine';
import {
  parseHtmlPage,
  type HttpFetchResult,
  type HttpFetcherOptions,
} from '@seo-inspector/crawler';
import { createProRoutePageFetcher } from './page-fetcher.js';

describe('createProRoutePageFetcher', () => {
  it('uses the safe crawler transport and extracts Pro breadcrumbs and internal links', async () => {
    const url = 'https://example.com/catalog';
    const html = `<html lang="uk"><head><title>Catalog</title><link rel="canonical" href="${url}"></head>
      <body><nav aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li></ol></nav>
      <main><a href="/catalog/item">Item</a><a href="/private" rel="nofollow">Private</a></main></body></html>`;
    const fetchDocument = vi.fn(
      async (input: string, _options: HttpFetcherOptions): Promise<HttpFetchResult> => {
        if (input.endsWith('/robots.txt')) {
          return {
            requestedUrl: input,
            finalUrl: input,
            status: 404,
            headers: { 'content-type': 'text/plain' },
            body: Buffer.alloc(0),
            text: '',
            redirectChain: [],
          };
        }
        return {
          requestedUrl: input,
          finalUrl: input,
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
          body: Buffer.from(html),
          text: html,
          redirectChain: [],
        };
      },
    );

    const fetchPage = createProRoutePageFetcher(
      { primaryOrigin: 'https://www.example.com' },
      fetchDocument,
    );
    const result = await fetchPage(url);

    expect(fetchDocument).toHaveBeenCalledTimes(2);
    expect(fetchDocument.mock.calls[0]?.[0]).toBe('https://example.com/robots.txt');
    expect(fetchDocument.mock.calls[1]?.[1].startUrl).toBe('https://example.com');
    expect(fetchDocument.mock.calls[1]?.[1].allowedRedirectOrigins).toContain(
      'https://www.example.com',
    );
    expect(result.pageAnalysis).toEqual(
      analyzeParsedPage(parseHtmlPage(html, url, { includeDomBreadcrumbs: true })),
    );
    expect(result.pageAnalysis?.context.url).toBe(url);
    expect(result.pageAnalysis?.checkResults.length).toBeGreaterThan(0);
    expect(result.pageAnalysis?.checkResults.map((check) => check.check)).toContain('missing_h1');
    expect(result.pageFacts?.htmlLang).toBe('uk');
    expect(result.pageFacts?.metadataTraversalComplete).toBe(true);
    expect(result.pageFacts?.links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ href: '/catalog/item', isInternal: true }),
      ]),
    );
    expect(result.xRobotsTag).toBeNull();
    expect(result.pageFacts?.breadcrumbs?.map((item) => item.targetUrl)).toEqual([
      'https://example.com/',
    ]);
    expect(result.internalLinks).toEqual(
      expect.arrayContaining([
        'https://example.com/',
        'https://example.com/catalog/item',
      ]),
    );
    expect(result.internalLinks).not.toContain('https://example.com/private');
    expect(result.indexable).toBe(true);
  });

  it('queues only navigational links and keeps resource and SEO declarations out of internalLinks', async () => {
    const url = 'https://example.com/';
    const html = `<html lang="uk"><head>
      <link rel="stylesheet" href="/assets/site.css">
      <link rel="preload" as="script" href="/assets/app.js">
      <link rel="icon" href="/favicon.ico">
      <link rel="canonical" href="/canonical-target">
      <link rel="alternate" hreflang="en" href="/en/">
    </head><body>
      <a href="/about">About</a>
      <area href="/map" alt="Map">
      <a href="/nofollow" rel="nofollow">Do not follow</a>
    </body></html>`;
    const fetchDocument = vi.fn(async (input: string): Promise<HttpFetchResult> => ({
      requestedUrl: input,
      finalUrl: input,
      status: input.endsWith('/robots.txt') ? 404 : 200,
      headers: { 'content-type': input.endsWith('/robots.txt') ? 'text/plain' : 'text/html; charset=utf-8' },
      body: Buffer.from(input.endsWith('/robots.txt') ? '' : html),
      text: input.endsWith('/robots.txt') ? '' : html,
      redirectChain: [],
    }));
    const fetchPage = createProRoutePageFetcher(
      { primaryOrigin: 'https://example.com' },
      fetchDocument,
    );

    const result = await fetchPage(url);

    expect(result.internalLinks).toEqual([
      'https://example.com/about',
      'https://example.com/map',
    ]);
    expect(result.internalLinks).not.toEqual(expect.arrayContaining([
      'https://example.com/assets/site.css',
      'https://example.com/assets/app.js',
      'https://example.com/favicon.ico',
      'https://example.com/canonical-target',
      'https://example.com/en/',
      'https://example.com/nofollow',
    ]));
    expect(result.pageFacts?.hreflang).toEqual([
      { lang: 'en', href: '/en/', resolvedUrl: 'https://example.com/en/' },
    ]);
    expect(result.canonicalUrl).toBe('https://example.com/canonical-target');
    expect(result.pageFacts?.links).toEqual(expect.arrayContaining([
      expect.objectContaining({ href: '/assets/site.css', resolvedUrl: 'https://example.com/assets/site.css' }),
      expect.objectContaining({ href: '/assets/app.js', resolvedUrl: 'https://example.com/assets/app.js' }),
      expect.objectContaining({ href: '/favicon.ico', resolvedUrl: 'https://example.com/favicon.ico' }),
    ]));
  });

  it('runs full standard analysis for a fetched language-version URL', async () => {
    const url = 'https://example.com/en/catalog';
    const html = `<html lang="en"><head><title>Catalog</title><link rel="canonical" href="${url}"></head>
      <body><main><p>English catalog page</p></main></body></html>`;
    const fetchDocument = vi.fn(async (input: string): Promise<HttpFetchResult> => {
      if (input.endsWith('/robots.txt')) {
        return {
          requestedUrl: input,
          finalUrl: input,
          status: 404,
          headers: { 'content-type': 'text/plain' },
          body: Buffer.alloc(0),
          text: '',
          redirectChain: [],
        };
      }
      return {
        requestedUrl: input,
        finalUrl: input,
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        body: Buffer.from(html),
        text: html,
        redirectChain: [],
      };
    });
    const fetchPage = createProRoutePageFetcher(
      { primaryOrigin: 'https://example.com' },
      fetchDocument,
    );

    const result = await fetchPage(url);

    expect(result.pageFacts?.htmlLang).toBe('en');
    expect(result.pageAnalysis?.context.url).toBe(url);
    expect(result.pageAnalysis?.context.page.htmlLang).toBe('en');
    expect(result.pageAnalysis?.checkResults.map((check) => check.check)).toContain('missing_h1');
  });

  it('does not fetch a URL disallowed by robots.txt', async () => {
    const url = 'https://example.com/private/item';
    const fetchDocument = vi.fn(async (input: string): Promise<HttpFetchResult> => ({
      requestedUrl: input,
      finalUrl: input,
      status: input.endsWith('/robots.txt') ? 200 : 500,
      headers: { 'content-type': 'text/plain' },
      body: Buffer.from('User-agent: *\nDisallow: /private'),
      text: 'User-agent: *\nDisallow: /private',
      redirectChain: [],
    }));
    const fetchPage = createProRoutePageFetcher(
      { primaryOrigin: 'https://example.com' },
      fetchDocument,
    );
    const result = await fetchPage(url);

    expect(fetchDocument).toHaveBeenCalledOnce();
    expect(result.status).toBe(0);
    expect(result.robotsAllowed).toBe(false);
    expect(result.robotsStatus).toBe('disallowed');
    expect(result.robotsHttpStatus).toBe(200);
    expect(result.robotsMatchedRule).toBe('Disallow: /private');
    expect(result.failureReason).toContain('Blocked by robots.txt');
  });

  it('does not start robots or page requests after the shared deadline', async () => {
    const fetchDocument = vi.fn();
    const fetchPage = createProRoutePageFetcher(
      { primaryOrigin: 'https://example.com', deadlineAt: Date.now() - 1 },
      fetchDocument,
    );

    await expect(fetchPage('https://example.com/page')).rejects.toThrow(
      'execution_time_budget_reached',
    );
    expect(fetchDocument).not.toHaveBeenCalled();
  });

  it('does not parse non-HTML responses as route pages', async () => {
    const fetchDocument = vi.fn(async (input: string): Promise<HttpFetchResult> => ({
      requestedUrl: input,
      finalUrl: input,
      status: input.endsWith('/robots.txt') ? 404 : 200,
      headers: { 'content-type': input.endsWith('/robots.txt') ? 'text/plain' : 'application/pdf' },
      body: Buffer.from(input.endsWith('/robots.txt') ? '' : '%PDF'),
      text: input.endsWith('/robots.txt') ? '' : '%PDF',
      redirectChain: [],
    }));
    const fetchPage = createProRoutePageFetcher(
      { primaryOrigin: 'https://example.com' },
      fetchDocument,
    );
    const result = await fetchPage('https://example.com/file.pdf');

    expect(result.pageFacts).toBeNull();
    expect(result.failureReason).toBe('Terminal response is not HTML');
    expect(result.indexable).toBeNull();
  });

  it('rejects external hosts and arbitrary subdomains before any network request', async () => {
    const fetchDocument = vi.fn();
    const fetchPage = createProRoutePageFetcher(
      { primaryOrigin: 'https://www.example.com' },
      fetchDocument,
    );

    await expect(fetchPage('https://example.de/produkt')).rejects.toThrow(
      'Pro route target is outside the root/www host scope',
    );
    await expect(fetchPage('https://shop.example.com/product')).rejects.toThrow(
      'Pro route target is outside the root/www host scope',
    );
    expect(fetchDocument).not.toHaveBeenCalled();
  });
});
