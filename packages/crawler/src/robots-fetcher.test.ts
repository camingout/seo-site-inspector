import { describe, expect, it } from 'vitest';
import { fetchRobotsTxt } from './robots-fetcher.js';
import { HttpFetcherError } from './http-fetcher.js';
import type { HttpFetchResult } from './http-fetcher.js';

function response(url: string, status: number, text = ''): HttpFetchResult {
  const body = Buffer.from(text);
  return { requestedUrl: url, finalUrl: url, status, headers: {}, body, text, redirectChain: [] };
}

describe('fetchRobotsTxt', () => {
  it('fetches the origin robots file and returns parsed rules and sitemap directives', async () => {
    let requested = '';
    const result = await fetchRobotsTxt(
      { startUrl: 'https://example.com/shop/page' },
      async (url, options) => {
        requested = url;
        expect(options.userAgent).toBe('SEO-Site-Inspector');
        expect(options.maxRedirects).toBe(5);
        expect(options.allowCrossOriginRedirects).toBe(true);
        return response(url, 200, 'User-agent: *\nDisallow: /private\nSitemap: https://example.com/sitemap.xml');
      },
    );
    expect(requested).toBe('https://example.com/robots.txt');
    expect(result.status).toBe('available');
    expect(result.parsed?.groups[0]?.rules[0]?.path).toBe('/private');
    expect(result.sitemapUrls).toEqual(['https://example.com/sitemap.xml']);
  });

  it.each([400, 410])('treats HTTP %s as an unavailable robots policy', async (status) => {
    const result = await fetchRobotsTxt({ startUrl: 'https://example.com/' }, async (url) => response(url, status));
    expect(result.status).toBe('unavailable');
    expect(result.parsed).toBeNull();
    expect(result.failureReason).toBeNull();
  });

  it('keeps 404 as the explicit no-file result', async () => {
    const result = await fetchRobotsTxt({ startUrl: 'https://example.com/' }, async (url) => response(url, 404));
    expect(result.status).toBe('not_found');
  });

  it('pauses crawling when robots.txt is rate limited', async () => {
    const result = await fetchRobotsTxt({ startUrl: 'https://example.com/' }, async (url) => response(url, 429));
    expect(result.status).toBe('unreachable');
    expect(result.failureReason).toBe('HTTP status 429');
  });

  it.each([401, 403])('treats HTTP %s as forbidden', async (status) => {
    const result = await fetchRobotsTxt({ startUrl: 'https://example.com/' }, async (url) => response(url, status));
    expect(result.status).toBe('forbidden');
  });

  it('does not treat server errors as permission to crawl', async () => {
    const result = await fetchRobotsTxt({ startUrl: 'https://example.com/' }, async (url) => response(url, 503));
    expect(result.status).toBe('unreachable');
    expect(result.failureReason).toBe('HTTP status 503');
  });

  it('reports network failures as unreachable', async () => {
    const result = await fetchRobotsTxt({ startUrl: 'https://example.com/' }, async () => { throw new Error('network down'); });
    expect(result.status).toBe('unreachable');
    expect(result.failureReason).toBe('network down');
  });

  it('propagates cancellation instead of converting it to an unreachable robots result', async () => {
    const controller = new AbortController();
    const reason = new Error('Cancelled during robots discovery');

    const pending = fetchRobotsTxt(
      { startUrl: 'https://example.com/', signal: controller.signal },
      async (url, options) => {
        expect(options.signal).toBe(controller.signal);
        controller.abort(reason);
        throw new HttpFetcherError('HTTP request aborted', 'request_aborted', url);
      },
    );

    await expect(pending).rejects.toBe(reason);
  });

  it('propagates a request_aborted fetch error even when the signal has no reason', async () => {
    await expect(fetchRobotsTxt(
      { startUrl: 'https://example.com/' },
      async (url) => { throw new HttpFetcherError('HTTP request aborted', 'request_aborted', url); },
    )).rejects.toMatchObject({ code: 'request_aborted' });
  });
});
