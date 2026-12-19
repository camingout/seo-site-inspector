import { describe, expect, it } from 'vitest';
import { discoverSiteUrls } from './site-discovery.js';
import type { HttpFetchResult } from './http-fetcher.js';

function response(url: string, status: number, text = ''): HttpFetchResult {
  const body = Buffer.from(text);
  return { requestedUrl: url, finalUrl: url, status, headers: {}, body, text, redirectChain: [] };
}

describe('discoverSiteUrls', () => {
  it('combines robots policy and sitemap URLs before page crawling', async () => {
    const result = await discoverSiteUrls(
      { startUrl: 'https://example.com/' },
      async (url) => {
        if (url.endsWith('/robots.txt')) {
          return response(url, 200, 'User-agent: *\nDisallow: /private\nSitemap: https://example.com/custom.xml');
        }
        if (url.endsWith('/sitemap.xml') || url.endsWith('/custom.xml')) {
          return response(url, 200, '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/public</loc></url><url><loc>https://example.com/private</loc></url></urlset>');
        }
        return response(url, 404);
      },
    );
    expect(result.crawlReady).toBe(true);
    expect(result.urls.find((item) => item.normalizedUrl.endsWith('/public'))?.robotsStatus).toBe('allowed');
    expect(result.urls.find((item) => item.normalizedUrl.endsWith('/private'))?.robotsStatus).toBe('blocked');
    expect(result.urls.find((item) => item.normalizedUrl === 'https://example.com/')?.sources).toEqual(['start_url']);
  });

  it('filters sitemap page URLs by host scope and honors explicit subdomain inclusion', async () => {
    const fetchDocument = async (url: string) => {
      if (url.endsWith('/robots.txt')) return response(url, 404);
      if (url.endsWith('/sitemap.xml')) {
        return response(url, 200,
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
          '<url><loc>https://example.com/in-scope</loc></url>' +
          '<url><loc>https://shop.example.com/subdomain</loc></url>' +
          '<url><loc>https://attacker.test/out-of-scope</loc></url>' +
          '</urlset>');
      }
      return response(url, 404);
    };

    const defaultScope = await discoverSiteUrls(
      { startUrl: 'https://example.com/' },
      fetchDocument,
    );
    expect(defaultScope.urls.map((item) => item.normalizedUrl)).toEqual([
      'https://example.com/',
      'https://example.com/in-scope',
    ]);

    const withSubdomains = await discoverSiteUrls(
      { startUrl: 'https://example.com/', includeSubdomains: true },
      fetchDocument,
    );
    expect(withSubdomains.urls.map((item) => item.normalizedUrl)).toEqual([
      'https://example.com/',
      'https://example.com/in-scope',
      'https://shop.example.com/subdomain',
    ]);
  });

  it('holds all candidate URLs when robots.txt cannot be reached', async () => {
    const result = await discoverSiteUrls(
      { startUrl: 'https://example.com/' },
      async (url) => {
        if (url.endsWith('/robots.txt')) throw new Error('network down');
        return response(url, 200, '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a</loc></url></urlset>');
      },
    );
    expect(result.crawlReady).toBe(false);
    expect(result.urls.every((item) => item.robotsStatus === 'unknown')).toBe(true);
    expect(result.crawlBlockedReason).toContain('paused');
  });

  it.each([400, 410])('allows crawling when robots.txt returns unavailable HTTP %s', async (status) => {
    const result = await discoverSiteUrls(
      { startUrl: 'https://example.com/' },
      async (url) => url.endsWith('/robots.txt')
        ? response(url, status)
        : response(url, 200, '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a</loc></url></urlset>'),
    );
    expect(result.crawlReady).toBe(true);
    expect(result.urls.every((item) => item.robotsStatus === 'allowed')).toBe(true);
  });

  it('pauses discovery when robots.txt is rate limited', async () => {
    const result = await discoverSiteUrls(
      { startUrl: 'https://example.com/' },
      async (url) => url.endsWith('/robots.txt')
        ? response(url, 429)
        : response(url, 200, '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a</loc></url></urlset>'),
    );
    expect(result.crawlReady).toBe(false);
    expect(result.urls.every((item) => item.robotsStatus === 'unknown')).toBe(true);
    expect(result.crawlBlockedReason).toContain('paused');
  });

  it('blocks candidate URLs when robots.txt is forbidden', async () => {
    const result = await discoverSiteUrls(
      { startUrl: 'https://example.com/' },
      async (url) => {
        if (url.endsWith('/robots.txt')) return response(url, 403);
        return response(url, 200, '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a</loc></url></urlset>');
      },
    );
    expect(result.crawlReady).toBe(false);
    expect(result.urls.every((item) => item.robotsStatus === 'blocked')).toBe(true);
  });

  it('allows crawling when robots.txt is missing', async () => {
    const result = await discoverSiteUrls(
      { startUrl: 'https://example.com/' },
      async (url) => url.endsWith('/robots.txt')
        ? response(url, 404)
        : response(url, 200, '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a</loc></url></urlset>'),
    );
    expect(result.crawlReady).toBe(true);
    expect(result.urls.every((item) => item.robotsStatus === 'allowed')).toBe(true);
  });

  it('does not report crawl readiness when robots.txt disallows every discovered URL', async () => {
    const result = await discoverSiteUrls(
      { startUrl: 'https://example.com/' },
      async (url) => url.endsWith('/robots.txt')
        ? response(url, 200, 'User-agent: *\nDisallow: /')
        : response(url, 404),
    );
    expect(result.crawlReady).toBe(false);
    expect(result.urls.every((item) => item.robotsStatus === 'blocked')).toBe(true);
    expect(result.crawlBlockedReason).toContain('disallows every discovered URL');
  });

});
