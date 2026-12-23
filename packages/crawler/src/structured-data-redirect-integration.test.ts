import { describe, expect, it } from 'vitest';
import { initializeCrawl, processCrawlBatch } from './crawl-runner.js';
import type { HttpFetchResult } from './http-fetcher.js';

function response(url: string, status: number, text = '', contentType = 'text/html'): HttpFetchResult {
  const body = Buffer.from(text);
  return {
    requestedUrl: url,
    finalUrl: url,
    status,
    headers: { 'content-type': contentType },
    body,
    text,
    redirectChain: [],
  };
}

describe('structured-data relationship discovery after redirects', () => {
  it('resolves relative ItemList URLs against the redirected final URL', async () => {
    const fetched: string[] = [];
    const jsonLd = `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      itemListElement: [{ '@type': 'ListItem', position: 1, url: 'details' }],
    })}</script>`;

    const fetcher = async (url: string) => {
      fetched.push(url);
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url.endsWith('/sitemap.xml') || url.endsWith('/sitemap_index.xml') || url.endsWith('/sitemap-index.xml')) {
        return response(url, 404, '', 'application/xml');
      }
      if (url === 'https://example.com/old/catalog') {
        return {
          ...response(url, 200, jsonLd),
          finalUrl: 'https://example.com/new/catalog/',
          redirectChain: [{ from: url, to: 'https://example.com/new/catalog/', status: 301 }],
        };
      }
      if (url === 'https://example.com/new/catalog/details') {
        return response(url, 200, '<html><body><h1>Detail</h1></body></html>');
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const initialized = await initializeCrawl({
      startUrl: 'https://example.com/old/catalog',
      mode: 'crawl',
      maxPages: 5,
      maxDepth: 3,
    }, fetcher);

    const firstBatch = await processCrawlBatch(initialized, 1, fetcher);
    const target = firstBatch.state.queueSnapshot.items.find(
      (item) => item.url === 'https://example.com/new/catalog/details',
    );

    expect(target?.sources).toContain('structured_data_relationship');
    expect(target?.status).toBe('queued');
    expect(fetched).not.toContain('https://example.com/old/details');

    const secondBatch = await processCrawlBatch(firstBatch.state, 1, fetcher);
    expect(secondBatch.processedPages[0]?.requestedUrl).toBe('https://example.com/new/catalog/details');
    expect(secondBatch.processedPages[0]?.parsed).not.toBeNull();
    expect(fetched.filter((url) => url === 'https://example.com/new/catalog/details')).toHaveLength(1);
  });
  it('keeps relationship targets out of the discovered state when the page cap is full', async () => {
    const targetUrl = 'https://example.com/catalog/detail';
    const jsonLd = `<script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      itemListElement: [{ '@type': 'ListItem', url: targetUrl }],
    })}</script>`;
    const fetcher = async (url: string) => {
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url.endsWith('/sitemap.xml') || url.endsWith('/sitemap_index.xml') || url.endsWith('/sitemap-index.xml')) {
        return response(url, 404, '', 'application/xml');
      }
      if (url === 'https://example.com/') return response(url, 200, jsonLd);
      throw new Error(`Unexpected request: ${url}`);
    };

    const initialized = await initializeCrawl({
      startUrl: 'https://example.com/',
      mode: 'crawl',
      maxPages: 1,
      maxDepth: 3,
    }, fetcher);
    const batch = await processCrawlBatch(initialized, 1, fetcher);
    const target = batch.state.queueSnapshot.items.find((item) => item.url === targetUrl);

    expect(target?.status).toBe('skipped');
    expect(target?.skipReason).toBe('Maximum page count reached');
    expect(target?.sources).toContain('structured_data_relationship');
    expect(target?.sources).toContain('internal_link');
    expect(batch.state.queueSnapshot.items.every((item) => item.status !== 'discovered')).toBe(true);
  });

});
