import { describe, expect, it, vi } from 'vitest';
import { collectSiteDiagnostics } from './site-diagnostics.js';
import type { GoogleInspectionBatchResult } from './google-search-console-batch.js';

describe('collectSiteDiagnostics', () => {
  it('collects RDAP registration evidence and keeps Google indexation inconclusive without authorization', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        services: [[['com'], ['https://rdap.example.test/v1/']]],
      }), { status: 200, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        objectClassName: 'domain',
        events: [
          { eventAction: 'registration', eventDate: '2020-01-10T00:00:00.000Z' },
          { eventAction: 'expiration', eventDate: '2027-01-10T00:00:00.000Z' },
        ],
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
      registrationAt: '2020-01-10T00:00:00.000Z',
      expirationAt: '2027-01-10T00:00:00.000Z',
      registrar: 'Example Registrar',
      source: 'rdap.example.test',
    });
    expect(google).toMatchObject({ kind: 'google_presence', status: 'inconclusive', checkedUrlCount: null, indexedUrlCount: null });
    expect(sitemap).toMatchObject({ kind: 'sitemap_freshness', status: 'available', inventoryStatus: 'complete', fetchFailureCount: 0, truncated: false, totalUrlCount: 12, validLastmodCount: 8, oldestLastmodAt: '2026-11-01T00:00:00.000Z', newestLastmodAt: '2026-12-15T00:00:00.000Z', fetchedAt: null });
    expect(result.insights.some((insight) => insight.code === 'domain_expiration_approaching')).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });


  it('preserves the actual sitemap inventory completion timestamp', async () => {
    const result = await collectSiteDiagnostics({
      siteUrl: 'https://sitemap-fetched-at-unique.com/',
      generatedAt: '2026-12-21T12:00:00.000Z',
      sitemapProfile: {
        inventory: 'complete', sampledUrlCount: 4, documentCount: 1,
        fetchFailureCount: 0, truncated: false,
        fetchedAt: '2026-12-21T11:58:30.000Z',
        lastmod: { validCount: 4, invalidCount: 0, missingCount: 0, validCoveragePercent: 100,
          oldestAt: '2026-12-01T00:00:00.000Z', newestAt: '2026-12-20T00:00:00.000Z' },
        pathDepthDistribution: [{ depth: 1, urlCount: 4 }], localePrefixHints: [],
      },
    }, vi.fn().mockRejectedValue(new Error('RDAP unavailable')));
    expect(result.signals.find((signal) => signal.kind === 'sitemap_freshness'))
      .toMatchObject({ fetchedAt: '2026-12-21T11:58:30.000Z' });
  });

  it('surfaces incomplete sitemap inventory as a separate diagnostic insight', async () => {
    const result = await collectSiteDiagnostics({
      siteUrl: 'https://partial-sitemap-inventory-unique.com/',
      generatedAt: '2026-12-21T12:00:00.000Z',
      sitemapProfile: {
        inventory: 'partial',
        sampledUrlCount: 7,
        documentCount: 2,
        fetchFailureCount: 1,
        truncated: true,
        lastmod: { validCount: 3, invalidCount: 0, missingCount: 4, validCoveragePercent: 42.9,
          oldestAt: '2026-12-01T00:00:00.000Z', newestAt: '2026-12-15T00:00:00.000Z' },
        pathDepthDistribution: [{ depth: 1, urlCount: 7 }],
        localePrefixHints: [],
      },
    }, vi.fn().mockRejectedValue(new Error('RDAP unavailable')));

    expect(result.signals.find((signal) => signal.kind === 'sitemap_freshness')).toMatchObject({
      status: 'available',
      inventoryStatus: 'partial',
      fetchFailureCount: 1,
      truncated: true,
    });
    expect(result.insights).toContainEqual(expect.objectContaining({
      code: 'sitemap_inventory_incomplete',
      severity: 'warning',
      confidence: 'high',
      evidence: expect.arrayContaining([
        'Документів sitemap: 2',
        'Помилок отримання: 1',
        'Обрізано за лімітом: так',
      ]),
    }));
  });

  it('refreshes checkedAt when reusing cached RDAP facts in a later audit', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        services: [[['com'], ['https://rdap.example.test/v1/']]],
      }), { status: 200, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        objectClassName: 'domain',
        events: [{ eventAction: 'expiration', eventDate: '2027-06-01T00:00:00.000Z' }],
      }), { status: 200, headers: { 'content-type': 'application/rdap+json' } }));

    const first = await collectSiteDiagnostics({
      siteUrl: 'https://rdap-cache-timestamp-unique.com/',
      generatedAt: '2026-12-21T12:00:00.000Z',
    }, fetcher);
    const second = await collectSiteDiagnostics({
      siteUrl: 'https://rdap-cache-timestamp-unique.com/',
      generatedAt: '2026-12-21T13:00:00.000Z',
    }, fetcher);

    expect(first.signals.find((signal) => signal.kind === 'domain_registration')?.checkedAt)
      .toBe('2026-12-21T12:00:00.000Z');
    expect(second.signals.find((signal) => signal.kind === 'domain_registration')?.checkedAt)
      .toBe('2026-12-21T13:00:00.000Z');
    // The IANA bootstrap is already cached by the preceding test; this
    // audit should perform one RDAP request, and the second audit none.
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('maps successful GSC batch results into Google Presence evidence without counting failed requests', async () => {
    const batch: GoogleInspectionBatchResult = {
      siteUrl: 'sc-domain:example.com', selectedUrlCount: 3, attemptedUrlCount: 3,
      inspectedUrlCount: 2, remainingUrlCount: 0,
      results: [
        { inspectionUrl: 'https://example.com/', siteUrl: 'sc-domain:example.com', verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: '2026-12-20T10:00:00.000Z', googleCanonical: 'https://example.com/', userCanonical: 'https://example.com/', referringSitemaps: ['https://example.com/sitemap.xml'] },
        { inspectionUrl: 'https://example.com/about/', siteUrl: 'sc-domain:example.com', verdict: 'FAIL', coverageState: 'Crawled - currently not indexed', lastCrawlTime: null, googleCanonical: null, userCanonical: 'https://example.com/about/', referringSitemaps: [] },
      ],
      failures: [{ inspectionUrl: 'https://example.com/contact/', code: 'http_error', httpStatus: 503 }],
      stoppedReason: null,
    };
    const result = await collectSiteDiagnostics({
      siteUrl: 'https://example.com/', generatedAt: '2026-12-21T12:00:00.000Z', googleInspectionBatch: batch,
    }, vi.fn().mockRejectedValue(new Error('RDAP unavailable')));
    expect(result.signals.find((signal) => signal.kind === 'google_presence')).toMatchObject({
      kind: 'google_presence', status: 'available', checkedUrlCount: 2, indexedUrlCount: 1,
      evidenceUrls: ['https://example.com/', 'https://example.com/about/'],
      inspections: [
        { verdict: 'PASS', googleCanonical: 'https://example.com/', lastCrawlTime: '2026-12-20T10:00:00.000Z' },
        { verdict: 'FAIL', coverageState: 'Crawled - currently not indexed', userCanonical: 'https://example.com/about/' },
      ],
      note: expect.stringContaining('Помилок: 1.'),
    });
  });

  it('rejects GSC evidence when the batch belongs to a different Search Console property', async () => {
    const batch: GoogleInspectionBatchResult = {
      siteUrl: 'sc-domain:other-example.com', selectedUrlCount: 1, attemptedUrlCount: 1,
      inspectedUrlCount: 1, remainingUrlCount: 0,
      results: [{
        inspectionUrl: 'https://other-example.com/',
        siteUrl: 'sc-domain:other-example.com',
        verdict: 'PASS',
        coverageState: 'Submitted and indexed',
        lastCrawlTime: null,
        googleCanonical: null,
        userCanonical: null,
        referringSitemaps: [],
      }],
      failures: [],
      stoppedReason: null,
    };
    const result = await collectSiteDiagnostics({
      siteUrl: 'https://audited-example.com/',
      generatedAt: '2026-12-21T12:00:00.000Z',
      googleInspectionBatch: batch,
    }, vi.fn().mockRejectedValue(new Error('RDAP unavailable')));

    expect(result.signals.find((signal) => signal.kind === 'google_presence')).toMatchObject({
      kind: 'google_presence',
      status: 'inconclusive',
      checkedUrlCount: null,
      indexedUrlCount: null,
      evidenceUrls: [],
      inspections: [],
      note: expect.stringContaining('іншій властивості'),
    });
    expect(result.insights.some((insight) => insight.code === 'google_presence_not_confirmed')).toBe(false);
  });

  it('rejects GSC batches containing an inspection result outside the declared property', async () => {
    const batch: GoogleInspectionBatchResult = {
      siteUrl: 'sc-domain:example.com', selectedUrlCount: 1, attemptedUrlCount: 1,
      inspectedUrlCount: 1, remainingUrlCount: 0,
      results: [{
        inspectionUrl: 'https://unrelated.example.net/',
        siteUrl: 'sc-domain:example.com',
        verdict: 'PASS',
        coverageState: 'Submitted and indexed',
        lastCrawlTime: null,
        googleCanonical: null,
        userCanonical: null,
        referringSitemaps: [],
      }],
      failures: [],
      stoppedReason: null,
    };
    const result = await collectSiteDiagnostics({
      siteUrl: 'https://example.com/',
      generatedAt: '2026-12-21T12:00:00.000Z',
      googleInspectionBatch: batch,
    }, vi.fn().mockRejectedValue(new Error('RDAP unavailable')));

    expect(result.signals.find((signal) => signal.kind === 'google_presence')).toMatchObject({
      kind: 'google_presence',
      status: 'inconclusive',
      checkedUrlCount: null,
      indexedUrlCount: null,
      evidenceUrls: [],
      inspections: [],
      note: expect.stringContaining('іншій властивості'),
    });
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
