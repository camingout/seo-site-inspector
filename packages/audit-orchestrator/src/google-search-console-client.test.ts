import { describe, expect, it, vi } from 'vitest';
import { GoogleSearchConsoleError, inspectGoogleIndexedUrl } from './google-search-console-client.js';
describe('inspectGoogleIndexedUrl', () => {
  const input = { inspectionUrl: 'https://example.com/page', siteUrl: 'https://example.com/', accessToken: 'server-test-token' };
  const success = () => new Response(JSON.stringify({ inspectionResult: { indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed' } } }), { status: 200 });
  it('posts inspection and normalizes indexed evidence', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ inspectionResult: { indexStatusResult: { verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: '2026-12-20T08:00:00Z', googleCanonical: 'https://example.com/page', userCanonical: 'https://example.com/page', sitemap: ['https://example.com/sitemap.xml', 5] } } }), { status: 200 }));
    await expect(inspectGoogleIndexedUrl(input, fetcher)).resolves.toMatchObject({ verdict: 'PASS', coverageState: 'Submitted and indexed', referringSitemaps: ['https://example.com/sitemap.xml'] });
    expect(fetcher).toHaveBeenCalledWith('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ authorization: 'Bearer server-test-token' }), body: JSON.stringify({ inspectionUrl: input.inspectionUrl, siteUrl: input.siteUrl, languageCode: 'uk-UA' }) }));
  });
  it('enforces URL-prefix and domain property boundaries before making requests', async () => {
    const fetcher = vi.fn().mockImplementation(() => success());
    await expect(inspectGoogleIndexedUrl({ ...input, inspectionUrl: 'https://example.com/blog/a', siteUrl: 'https://example.com/blog/' }, fetcher)).resolves.toMatchObject({ inspectionUrl: 'https://example.com/blog/a' });
    await expect(inspectGoogleIndexedUrl({ ...input, siteUrl: 'https://example.com/blog/', inspectionUrl: 'https://example.com/blogger/a' }, fetcher)).rejects.toMatchObject({ code: 'outside_property' });
    await expect(inspectGoogleIndexedUrl({ ...input, siteUrl: 'sc-domain:example.com', inspectionUrl: 'https://example.org/a' }, fetcher)).rejects.toMatchObject({ code: 'outside_property' });
    await expect(inspectGoogleIndexedUrl({ ...input, siteUrl: 'sc-domain:example.com', inspectionUrl: 'https://shop.example.com/a' }, fetcher)).resolves.toMatchObject({ inspectionUrl: 'https://shop.example.com/a' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('maps auth, permission, and quota errors without leaking provider bodies', async () => {
    for (const [status, code] of [[401, 'unauthorized'], [403, 'forbidden'], [429, 'quota_exceeded']] as const) {
      const fetcher = vi.fn().mockResolvedValue(new Response('sensitive body', { status }));
      await expect(inspectGoogleIndexedUrl(input, fetcher)).rejects.toMatchObject({ code, message: expect.not.stringContaining('sensitive') });
    }
  });
  it('rejects malformed successful responses', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    await expect(inspectGoogleIndexedUrl(input, fetcher)).rejects.toBeInstanceOf(GoogleSearchConsoleError);
  });
});
