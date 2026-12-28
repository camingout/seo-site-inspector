import { describe, expect, it, vi } from 'vitest';
import { discoverSiteUrls } from './site-discovery.js';
import type { HttpFetchResult, HttpFetcherOptions } from './http-fetcher.js';

function response(url: string, status: number, text = ''): HttpFetchResult {
  const body = Buffer.from(text);
  return { requestedUrl: url, finalUrl: url, status, headers: {}, body, text, redirectChain: [] };
}

describe('discoverSiteUrls', () => {
  it('combines robots policy and sitemap URLs before page crawling', async () => {
    const result = await discoverSiteUrls({ startUrl: 'https://example.com/' }, async (url) => {
      if (url.endsWith('/robots.txt')) {
        return response(
          url,
          200,
          'User-agent: *\nDisallow: /private\nSitemap: https://example.com/custom.xml',
        );
      }
      if (url.endsWith('/sitemap.xml') || url.endsWith('/custom.xml')) {
        return response(
          url,
          200,
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/public</loc></url><url><loc>https://example.com/private</loc></url></urlset>',
        );
      }
      return response(url, 404);
    });
    expect(result.crawlReady).toBe(true);
    expect(result.urls.find((item) => item.normalizedUrl.endsWith('/public'))?.robotsStatus).toBe(
      'allowed',
    );
    expect(result.urls.find((item) => item.normalizedUrl.endsWith('/private'))?.robotsStatus).toBe(
      'blocked',
    );
    expect(
      result.urls.find((item) => item.normalizedUrl === 'https://example.com/')?.sources,
    ).toEqual(['start_url']);
  });

  it('includes the www variant but excludes arbitrary subdomains', async () => {
    const fetchDocument = async (url: string) => {
      if (url.endsWith('/robots.txt')) return response(url, 404);
      if (url.endsWith('/sitemap.xml')) {
        return response(
          url,
          200,
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
            '<url><loc>https://example.com/in-scope</loc></url>' +
            '<url><loc>https://www.example.com/www-page</loc></url>' +
            '<url><loc>https://shop.example.com/subdomain</loc></url>' +
            '<url><loc>https://attacker.test/out-of-scope</loc></url>' +
            '</urlset>',
        );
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
      'https://www.example.com/www-page',
    ]);

    const withSubdomains = await discoverSiteUrls(
      { startUrl: 'https://example.com/', includeSubdomains: true },
      fetchDocument,
    );
    expect(withSubdomains.urls.map((item) => item.normalizedUrl)).toEqual([
      'https://example.com/',
      'https://example.com/in-scope',
      'https://www.example.com/www-page',
    ]);
  });

  it('holds all candidate URLs when robots.txt cannot be reached', async () => {
    const result = await discoverSiteUrls({ startUrl: 'https://example.com/' }, async (url) => {
      if (url.endsWith('/robots.txt')) throw new Error('network down');
      return response(
        url,
        200,
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a</loc></url></urlset>',
      );
    });
    expect(result.crawlReady).toBe(false);
    expect(result.urls.every((item) => item.robotsStatus === 'unknown')).toBe(true);
    expect(result.crawlBlockedReason).toContain('paused');
  });

  it.each([400, 410])(
    'allows crawling when robots.txt returns unavailable HTTP %s',
    async (status) => {
      const result = await discoverSiteUrls({ startUrl: 'https://example.com/' }, async (url) =>
        url.endsWith('/robots.txt')
          ? response(url, status)
          : response(
              url,
              200,
              '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a</loc></url></urlset>',
            ),
      );
      expect(result.crawlReady).toBe(true);
      expect(result.urls.every((item) => item.robotsStatus === 'allowed')).toBe(true);
    },
  );

  it('pauses discovery when robots.txt is rate limited', async () => {
    const result = await discoverSiteUrls({ startUrl: 'https://example.com/' }, async (url) =>
      url.endsWith('/robots.txt')
        ? response(url, 429)
        : response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a</loc></url></urlset>',
          ),
    );
    expect(result.crawlReady).toBe(false);
    expect(result.urls.every((item) => item.robotsStatus === 'unknown')).toBe(true);
    expect(result.crawlBlockedReason).toContain('paused');
  });

  it('blocks candidate URLs when robots.txt is forbidden', async () => {
    const result = await discoverSiteUrls({ startUrl: 'https://example.com/' }, async (url) => {
      if (url.endsWith('/robots.txt')) return response(url, 403);
      return response(
        url,
        200,
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a</loc></url></urlset>',
      );
    });
    expect(result.crawlReady).toBe(false);
    expect(result.urls.every((item) => item.robotsStatus === 'blocked')).toBe(true);
  });

  it('allows crawling when robots.txt is missing', async () => {
    const result = await discoverSiteUrls({ startUrl: 'https://example.com/' }, async (url) =>
      url.endsWith('/robots.txt')
        ? response(url, 404)
        : response(
            url,
            200,
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a</loc></url></urlset>',
          ),
    );
    expect(result.crawlReady).toBe(true);
    expect(result.urls.every((item) => item.robotsStatus === 'allowed')).toBe(true);
  });

  it('does not report crawl readiness when robots.txt disallows every discovered URL', async () => {
    const result = await discoverSiteUrls({ startUrl: 'https://example.com/' }, async (url) =>
      url.endsWith('/robots.txt')
        ? response(url, 200, 'User-agent: *\nDisallow: /')
        : response(url, 404),
    );
    expect(result.crawlReady).toBe(false);
    expect(result.urls.every((item) => item.robotsStatus === 'blocked')).toBe(true);
    expect(result.crawlBlockedReason).toContain('disallows every discovered URL');
  });

  it('uses separate robots policies for the root and www origins', async () => {
    const calls: string[] = [];
    const result = await discoverSiteUrls({ startUrl: 'https://example.com/' }, async (url) => {
      calls.push(url);
      if (url === 'https://example.com/robots.txt') {
        return response(url, 200, 'User-agent: *\nDisallow: /private');
      }
      if (url === 'https://www.example.com/robots.txt') {
        return response(url, 200, 'User-agent: *\nAllow: /private');
      }
      if (url === 'https://example.com/sitemap.xml') {
        return response(
          url,
          200,
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
            '<url><loc>https://example.com/private/root</loc></url>' +
            '<url><loc>https://www.example.com/private/www</loc></url>' +
            '</urlset>',
        );
      }
      return response(url, 404);
    });

    expect(calls).toContain('https://www.example.com/robots.txt');
    expect(result.robotsByOrigin['https://www.example.com']?.status).toBe('available');
    expect(
      result.urls.find((item) => item.normalizedUrl === 'https://example.com/private/root')
        ?.robotsStatus,
    ).toBe('blocked');
    expect(
      result.urls.find((item) => item.normalizedUrl === 'https://www.example.com/private/www')
        ?.robotsStatus,
    ).toBe('allowed');
    expect(result.crawlReady).toBe(true);
  });

  it('starts sitemap discovery when less than one second remains', async () => {
    const deadlineAt = Date.now() + 990;
    const calls: string[] = [];
    const result = await discoverSiteUrls(
      { startUrl: 'https://example.com/', deadlineAt, timeoutMs: 900 },
      async (url) => {
        calls.push(url);
        return url.endsWith('/robots.txt')
          ? response(url, 404)
          : response(
              url,
              200,
              '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>',
            );
      },
    );

    expect(calls).toContain('https://example.com/sitemap.xml');
    expect(result.sitemap.documents).toHaveLength(1);
  });

  it('does not start robots lookup after the absolute deadline', async () => {
    const fetchDocument = vi.fn(async (url: string) => response(url, 404));

    await expect(
      discoverSiteUrls(
        { startUrl: 'https://example.com/', deadlineAt: Date.now() - 1 },
        fetchDocument,
      ),
    ).rejects.toThrow('execution_time_budget_reached');
    expect(fetchDocument).not.toHaveBeenCalled();
  });

  it('enforces the local discovery deadline within a later shared execution deadline', async () => {
    vi.useFakeTimers();
    try {
      const sharedDeadlineAt = Date.now() + 60_000;
      const fetchDocument = vi.fn(async (url: string, options: HttpFetcherOptions) => {
        if (url.endsWith('/robots.txt')) {
          expect(options.timeoutMs).toBe(1_000);
          await new Promise((resolve) => setTimeout(resolve, 1_500));
          return response(url, 404);
        }
        return response(
          url,
          200,
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>',
        );
      });

      const discovery = discoverSiteUrls(
        {
          startUrl: 'https://example.com/',
          deadlineAt: sharedDeadlineAt,
          maxDurationMs: 1_000,
        },
        fetchDocument,
      );
      const discoveryRejection = expect(discovery).rejects.toThrow(
        'execution_time_budget_reached',
      );
      await vi.advanceTimersByTimeAsync(1_500);
      await discoveryRejection;
      expect(fetchDocument).toHaveBeenCalledTimes(1);
      expect(fetchDocument.mock.calls[0]?.[0]).toBe('https://example.com/robots.txt');
    } finally {
      vi.useRealTimers();
    }
  });
});
