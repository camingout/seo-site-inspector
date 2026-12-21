import { describe, expect, it, vi } from 'vitest';
import { collectSiteDiagnostics } from './site-diagnostics.js';

describe('collectSiteDiagnostics', () => {
  it('collects RDAP registration evidence and keeps Google indexation inconclusive without authorization', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        services: [[['com'], ['https://rdap.example.test/v1/']]],
      }), { status: 200, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        objectClassName: 'domain',
        events: [{ eventAction: 'expiration', eventDate: '2027-01-10T00:00:00.000Z' }],
        entities: [{
          roles: ['registrar'],
          vcardArray: ['vcard', [['fn', {}, 'text', 'Example Registrar']]],
        }],
      }), { status: 200, headers: { 'content-type': 'application/rdap+json' } }));

    const result = await collectSiteDiagnostics({
      siteUrl: 'https://rdap-fixture-unique.com/',
      generatedAt: '2026-12-21T12:00:00.000Z',
      sitemapProfile: {
        inventory: 'complete',
        sampledUrlCount: 12,
        documentCount: 2,
        fetchFailureCount: 0,
        truncated: false,
        lastmod: { validCount: 8, invalidCount: 0, missingCount: 4, validCoveragePercent: 66.7, oldestAt: '2026-11-01T00:00:00.000Z', newestAt: '2026-12-15T00:00:00.000Z' },
        pathDepthDistribution: [{ depth: 1, urlCount: 12 }],
        localePrefixHints: [],
      },
    }, fetcher);

    const domain = result.signals.find((signal) => signal.kind === 'domain_registration');
    const google = result.signals.find((signal) => signal.kind === 'google_presence');
    const sitemap = result.signals.find((signal) => signal.kind === 'sitemap_freshness');

    expect(domain).toMatchObject({
      kind: 'domain_registration',
      status: 'available',
      registered: true,
      expirationAt: '2027-01-10T00:00:00.000Z',
      registrar: 'Example Registrar',
      source: 'rdap.example.test',
    });
    expect(google).toMatchObject({ kind: 'google_presence', status: 'inconclusive', checkedUrlCount: null, indexedUrlCount: null });
    expect(sitemap).toMatchObject({ kind: 'sitemap_freshness', status: 'available', totalUrlCount: 12, validLastmodCount: 8, oldestLastmodAt: '2026-11-01T00:00:00.000Z', newestLastmodAt: '2026-12-15T00:00:00.000Z', fetchedAt: null });
    expect(result.insights.some((insight) => insight.code === 'domain_expiration_approaching')).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('returns an unavailable RDAP signal instead of failing report generation when the provider errors', async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error('network unavailable'));
    const result = await collectSiteDiagnostics({
      siteUrl: 'https://rdap-failure-unique.com/',
      generatedAt: '2026-12-21T12:00:00.000Z',
    }, fetcher);

    expect(result.signals.find((signal) => signal.kind === 'domain_registration')).toMatchObject({
      kind: 'domain_registration',
      status: 'unavailable',
      registered: null,
      expirationAt: null,
    });
    expect(result.signals.find((signal) => signal.kind === 'sitemap_freshness')).toMatchObject({
      kind: 'sitemap_freshness',
      status: 'inconclusive',
    });
  });
});
