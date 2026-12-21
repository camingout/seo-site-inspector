import { describe, expect, it, vi } from 'vitest';
import { inspectGoogleUrlSample } from './google-search-console-batch.js';

describe('inspectGoogleUrlSample', () => {
  const sample = {
    siteUrl: 'https://example.com/',
    urls: ['https://example.com/', 'https://example.com/about', 'https://example.com/contact'],
    maxUrls: 50,
    selectionStrategy: 'homepage_then_priority_then_round_robin_sitemap_and_crawled' as const,
    consideredCount: 3,
    skipped: { invalid_url: 0, outside_property: 0, duplicate: 0, limit_reached: 0 },
  };

  it('inspects URLs sequentially and returns normalized results', async () => {
    const order: string[] = [];
    const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { inspectionUrl: string };
      order.push(body.inspectionUrl);
      return new Response(JSON.stringify({
        inspectionResult: { indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed' } },
      }), { status: 200 });
    });

    const result = await inspectGoogleUrlSample({ sample, accessToken: 'test-token' }, fetcher);

    expect(order).toEqual(sample.urls);
    expect(result).toMatchObject({
      selectedUrlCount: 3,
      attemptedUrlCount: 3,
      inspectedUrlCount: 3,
      remainingUrlCount: 0,
      stoppedReason: null,
      failures: [],
    });
    expect(result.results.map((item) => item.inspectionUrl)).toEqual(sample.urls);
  });

  it('stops immediately after authorization, permission or quota failures', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('quota', { status: 429 }));

    const result = await inspectGoogleUrlSample({ sample, accessToken: 'test-token' }, fetcher);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      attemptedUrlCount: 1,
      inspectedUrlCount: 0,
      remainingUrlCount: 2,
      stoppedReason: 'quota_exceeded',
      failures: [{ inspectionUrl: sample.urls[0], code: 'quota_exceeded', httpStatus: 429 }],
    });
  });

  it('continues after an isolated non-quota HTTP failure', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response('temporary', { status: 503 }))
      .mockImplementation(async () => new Response(JSON.stringify({
        inspectionResult: { indexStatusResult: { verdict: 'PASS' } },
      }), { status: 200 }));

    const result = await inspectGoogleUrlSample({ sample, accessToken: 'test-token' }, fetcher);

    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({
      attemptedUrlCount: 3,
      inspectedUrlCount: 2,
      remainingUrlCount: 0,
      stoppedReason: null,
      failures: [{ inspectionUrl: sample.urls[0], code: 'http_error', httpStatus: 503 }],
    });
  });

  it('rejects malformed Search Console properties before making requests, including empty samples', async () => {
    const fetcher = vi.fn();
    await expect(inspectGoogleUrlSample({
      sample: { ...sample, siteUrl: 'sc-domain:example..com', urls: [] },
      accessToken: 'test-token',
    }, fetcher)).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(inspectGoogleUrlSample({
      sample: { ...sample, siteUrl: 'https://example.com', urls: [] },
      accessToken: 'test-token',
    }, fetcher)).rejects.toMatchObject({ code: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('validates the complete sample before spending any API requests', async () => {
    const fetcher = vi.fn();
    const invalidSamples = [
      { ...sample, urls: [sample.urls[0]!, 'https://outside.example/about'] },
      { ...sample, urls: [sample.urls[0]!, sample.urls[0]!] },
      { ...sample, maxUrls: 2 },
      { ...sample, maxUrls: 51 },
    ];

    for (const invalidSample of invalidSamples) {
      await expect(inspectGoogleUrlSample({
        sample: invalidSample,
        accessToken: 'test-token',
      }, fetcher)).rejects.toMatchObject({ code: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects missing credentials and oversized samples before making requests', async () => {
    const fetcher = vi.fn();
    await expect(inspectGoogleUrlSample({ sample, accessToken: ' ' }, fetcher))
      .rejects.toMatchObject({ code: 'invalid_input' });
    await expect(inspectGoogleUrlSample({
      sample: { ...sample, urls: Array.from({ length: 51 }, (_, index) => 'https://example.com/' + index) },
      accessToken: 'test-token',
    }, fetcher)).rejects.toMatchObject({ code: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
