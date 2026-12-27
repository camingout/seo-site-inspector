import { describe, expect, it, vi } from 'vitest';
import type { HttpFetchResult, HttpFetcherOptions } from '@seo-inspector/crawler';
import { createProRoutePageFetcher } from './page-fetcher.js';

describe('createProRoutePageFetcher', () => {
  it('uses the safe crawler transport and extracts Pro breadcrumbs and internal links', async () => {
    const url = 'https://example.com/catalog';
    const html = `<html lang="uk"><head><title>Catalog</title><link rel="canonical" href="${url}"></head>
      <body><nav aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li></ol></nav>
      <main><a href="/catalog/item">Item</a><a href="/private" rel="nofollow">Private</a></main></body></html>`;
    const fetchDocument = vi.fn(async (input: string, _options: HttpFetcherOptions): Promise<HttpFetchResult> => ({
      requestedUrl: input,
      finalUrl: input,
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: Buffer.from(html),
      text: html,
      redirectChain: [],
    }));

    const fetchPage = createProRoutePageFetcher({ primaryOrigin: 'https://www.example.com' }, fetchDocument);
    const result = await fetchPage(url);

    expect(fetchDocument).toHaveBeenCalledOnce();
    expect(fetchDocument.mock.calls[0]?.[1].startUrl).toBe('https://example.com');
    expect(fetchDocument.mock.calls[0]?.[1].allowedRedirectOrigins).toContain('https://www.example.com');
    expect(result.pageFacts?.htmlLang).toBe('uk');
    expect(result.pageFacts?.breadcrumbs?.map((item) => item.targetUrl)).toEqual(['https://example.com/']);
    expect(result.internalLinks).toEqual(expect.arrayContaining([
      'https://example.com/',
      'https://example.com/catalog',
      'https://example.com/catalog/item',
    ]));
    expect(result.internalLinks).not.toContain('https://example.com/private');
    expect(result.indexable).toBe(true);
  });

  it('does not parse non-HTML responses as route pages', async () => {
    const fetchDocument = vi.fn(async (input: string): Promise<HttpFetchResult> => ({
      requestedUrl: input,
      finalUrl: input,
      status: 200,
      headers: { 'content-type': 'application/pdf' },
      body: Buffer.from('%PDF'),
      text: '%PDF',
      redirectChain: [],
    }));
    const fetchPage = createProRoutePageFetcher({ primaryOrigin: 'https://example.com' }, fetchDocument);
    const result = await fetchPage('https://example.com/file.pdf');

    expect(result.pageFacts).toBeNull();
    expect(result.failureReason).toBe('Terminal response is not HTML');
    expect(result.indexable).toBeNull();
  });
});
