import { describe, expect, it } from 'vitest';
import { initializeCrawl, processCrawlBatch, runCrawl } from './crawl-runner.js';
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

const jsonLd = (value: unknown) =>
  `<script type="application/ld+json">${JSON.stringify(value)}</script>`;

describe('combined URL discovery sources', () => {
  it('fetches a sitemap URL once and retains sitemap, internal-link and JSON-LD sources', async () => {
    const fetched: string[] = [];
    const target = 'https://example.com/category/item';
    const sitemap = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc></url><url><loc>${target}</loc></url></urlset>`;

    const result = await runCrawl(
      { startUrl: 'https://example.com/', mode: 'combined', maxPages: 10, concurrency: 1 },
      async (url) => {
        fetched.push(url);
        if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
        if (url === 'https://example.com/sitemap.xml') return response(url, 200, sitemap, 'application/xml');
        if (url === 'https://example.com/') {
          return response(url, 200,
            `<html><body><a href="/category/item">Item</a>${jsonLd({
              '@context': 'https://schema.org',
              '@type': 'ItemList',
              itemListElement: [{ '@type': 'ListItem', url: target }],
            })}</body></html>`);
        }
        if (url === target) return response(url, 200, '<html><body><h1>Item</h1></body></html>');
        if (url.endsWith('/sitemap_index.xml') || url.endsWith('/sitemap-index.xml')) {
          return response(url, 404, '', 'application/xml');
        }
        throw new Error(`Unexpected request: ${url}`);
      },
    );

    expect(fetched.filter((url) => url === target)).toHaveLength(1);
    expect(result.queue.find((item) => item.url === target)?.sources?.sort()).toEqual([
      'sitemap',
      'internal_link',
      'structured_data_relationship',
    ].sort());
    expect(result.pages.filter((page) => page.requestedUrl === target && page.parsed !== null)).toHaveLength(1);
  });

  it('preserves the 25-target relationship budget across a serialized session resume', async () => {
    const fetched: string[] = [];
    const targets = Array.from({ length: 25 }, (_, index) => `/product/${index}`);
    const fetcher = async (url: string) => {
      fetched.push(url);
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url === 'https://example.com/') {
        return response(url, 200, jsonLd({
          '@context': 'https://schema.org',
          '@type': 'ItemList',
          itemListElement: targets.map((path) => ({ '@type': 'ListItem', url: path })),
        }));
      }
      if (url === 'https://example.com/product/0') {
        return response(url, 200, jsonLd({
          '@context': 'https://schema.org',
          '@type': 'ItemList',
          itemListElement: [{ '@type': 'ListItem', url: '/product/extra' }],
        }));
      }
      if (url.startsWith('https://example.com/product/')) {
        return response(url, 200, '<html><body>Product</body></html>');
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const initialized = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', maxPages: 100, maxDepth: 3, concurrency: 1 },
      fetcher,
    );
    const firstBatch = await processCrawlBatch(initialized, 1, fetcher);
    const relationshipCount = firstBatch.state.queueSnapshot.items.filter((item) =>
      item.sources.includes('structured_data_relationship'),
    ).length;
    expect(relationshipCount).toBe(25);

    const restored = JSON.parse(JSON.stringify(firstBatch.state)) as typeof firstBatch.state;
    const resumed = await processCrawlBatch(restored, 1, fetcher);
    expect(resumed.state.queueSnapshot.items.filter((item) =>
      item.sources.includes('structured_data_relationship'),
    )).toHaveLength(25);
    expect(resumed.state.queueSnapshot.items.some((item) => item.url === 'https://example.com/product/extra')).toBe(false);
    expect(fetched).not.toContain('https://example.com/product/extra');
  });

  it('enforces the relationship target budget when several pages discover targets concurrently', async () => {
    const rootTargets = Array.from({ length: 20 }, (_, index) => `/product/${index}`);
    const fetcher = async (url: string) => {
      if (url.endsWith('/robots.txt')) return response(url, 404, '', 'text/plain');
      if (url === 'https://example.com/') {
        return response(url, 200, jsonLd({
          '@context': 'https://schema.org',
          '@type': 'ItemList',
          itemListElement: rootTargets.map((path) => ({ '@type': 'ListItem', url: path })),
        }));
      }
      const match = url.match(/\/product\/(\d+)$/);
      if (match) {
        const index = Number(match[1]);
        return response(url, 200, jsonLd({
          '@context': 'https://schema.org',
          '@type': 'ItemList',
          itemListElement: [{ '@type': 'ListItem', url: `/extra/${index}` }],
        }));
      }
      if (url.startsWith('https://example.com/extra/')) {
        return response(url, 200, '<html><body>Extra</body></html>');
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const initialized = await initializeCrawl(
      { startUrl: 'https://example.com/', mode: 'crawl', maxPages: 100, maxDepth: 3, concurrency: 10 },
      fetcher,
    );
    const rootBatch = await processCrawlBatch(initialized, 1, fetcher);
    const parallelBatch = await processCrawlBatch(rootBatch.state, 10, fetcher);
    const relationshipTargets = parallelBatch.state.queueSnapshot.items.filter((item) =>
      item.sources.includes('structured_data_relationship'),
    );

    expect(relationshipTargets).toHaveLength(25);
    expect(relationshipTargets.filter((item) => item.url.startsWith('https://example.com/extra/'))).toHaveLength(5);
  });
});
