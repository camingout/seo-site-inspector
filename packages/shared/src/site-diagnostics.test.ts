import { describe, expect, it } from 'vitest';
import {
  deriveSiteDiagnosticInsights,
  googlePresenceSignalSchema,
  siteDiagnosticSignalSchema,
  type SiteDiagnosticSignal,
} from './site-diagnostics.js';

const at = '2026-12-21T10:00:00.000Z';

describe('site diagnostics', () => {
  it('does not turn unavailable or inconclusive sources into negative facts', () => {
    const signals: SiteDiagnosticSignal[] = [
      { kind: 'google_presence', status: 'unavailable', checkedAt: at, source: 'search', note: null, checkedUrlCount: null, indexedUrlCount: null, evidenceUrls: [], inspections: [] },
      { kind: 'domain_registration', status: 'inconclusive', checkedAt: at, source: 'rdap', note: null, registered: null, registrationAt: null, expirationAt: null, registrar: null },
      { kind: 'sitemap_freshness', status: 'unavailable', checkedAt: at, source: 'sitemap', note: null, documentCount: null, totalUrlCount: null, validLastmodCount: null, newestLastmodAt: null, oldestLastmodAt: null, fetchedAt: null },
    ];
    expect(signals.map((signal) => siteDiagnosticSignalSchema.parse(signal))).toHaveLength(3);
    expect(deriveSiteDiagnosticInsights(signals, at)).toEqual([]);
  });

  it('does not infer zero indexation when inspection evidence is missing', () => {
    const signal = googlePresenceSignalSchema.parse({
      kind: 'google_presence', status: 'available', checkedAt: at, source: 'sampled-query', note: null,
      checkedUrlCount: 8, indexedUrlCount: 0, evidenceUrls: [], inspections: [],
    });
    expect(deriveSiteDiagnosticInsights([signal], at)).toEqual([]);
  });

  it('reports zero confirmed Google URLs when every inspected URL explicitly fails', () => {
    const signal = googlePresenceSignalSchema.parse({
      kind: 'google_presence', status: 'available', checkedAt: at, source: 'search', note: null,
      checkedUrlCount: 2, indexedUrlCount: 0, evidenceUrls: [],
      inspections: ['https://example.com/', 'https://example.com/about'].map((url) => ({
        url, verdict: 'FAIL', coverageState: 'Crawled - currently not indexed',
        lastCrawlTime: null, googleCanonical: null, userCanonical: null, referringSitemaps: [],
      })),
    });
    const insights = deriveSiteDiagnosticInsights([signal], at);
    expect(insights).toHaveLength(1);
    expect(insights[0]).toMatchObject({
      code: 'google_presence_not_confirmed',
      severity: 'warning',
      confidence: 'medium',
    });
    expect(insights[0]?.message).toContain('не доводить');
  });

  it('does not infer zero indexation from neutral, partial, or missing inspection verdicts', () => {
    const base = {
      kind: 'google_presence' as const, status: 'available' as const,
      checkedAt: at, source: 'search', note: null,
      checkedUrlCount: 1, indexedUrlCount: 0, evidenceUrls: [],
    };
    const sitemap: SiteDiagnosticSignal = {
      kind: 'sitemap_freshness', status: 'available', checkedAt: at,
      source: 'crawler', note: null, documentCount: 1, totalUrlCount: 10,
      validLastmodCount: 5, newestLastmodAt: at, oldestLastmodAt: at, fetchedAt: at,
    };
    for (const verdict of ['NEUTRAL', 'PARTIAL', null]) {
      const signal = googlePresenceSignalSchema.parse({
        ...base,
        inspections: [{
          url: 'https://example.com/', verdict, coverageState: 'Unknown',
          lastCrawlTime: null, googleCanonical: null, userCanonical: null,
          referringSitemaps: [],
        }],
      });
      expect(deriveSiteDiagnosticInsights([signal, sitemap], at)).toEqual([]);
    }
  });

  it('correlates Google sample and sitemap without treating sitemap URLs as indexed', () => {
    const insights = deriveSiteDiagnosticInsights([
      { kind: 'google_presence', status: 'available', checkedAt: at, source: 'search', note: null, checkedUrlCount: 4, indexedUrlCount: 0, evidenceUrls: [], inspections: [] },
      { kind: 'sitemap_freshness', status: 'available', checkedAt: at, source: 'crawler', note: null, documentCount: 1, totalUrlCount: 20, validLastmodCount: 12, newestLastmodAt: at, oldestLastmodAt: at, fetchedAt: at },
    ], at);
    expect(insights).toEqual([]);
  });

  it('reports mixed indexed and unconfirmed URLs without extrapolating to the whole site', () => {
    const signal = googlePresenceSignalSchema.parse({
      kind: 'google_presence', status: 'available', checkedAt: at, source: 'search', note: null,
      checkedUrlCount: 3, indexedUrlCount: 1, evidenceUrls: [],
      inspections: [
        { url: 'https://example.com/', verdict: 'PASS', coverageState: 'Submitted and indexed', lastCrawlTime: at, googleCanonical: 'https://example.com/', userCanonical: 'https://example.com/', referringSitemaps: [] },
        { url: 'https://example.com/about', verdict: 'FAIL', coverageState: 'Crawled - currently not indexed', lastCrawlTime: at, googleCanonical: null, userCanonical: 'https://example.com/about', referringSitemaps: [] },
        { url: 'https://example.com/contact', verdict: 'NEUTRAL', coverageState: 'Unknown', lastCrawlTime: null, googleCanonical: null, userCanonical: null, referringSitemaps: [] },
      ],
    });
    expect(deriveSiteDiagnosticInsights([signal], at)).toContainEqual(expect.objectContaining({
      code: 'google_sample_has_unindexed_urls',
      severity: 'info',
      confidence: 'medium',
      evidence: expect.arrayContaining(['Підтверджено в індексі: 1', 'Не підтверджено в індексі: 1']),
    }));
  });

  it('flags a domain expiration within 30 days and avoids expired-date assumptions', () => {
    const domain = { kind: 'domain_registration' as const, status: 'available' as const, checkedAt: at, source: 'rdap', note: null, registered: true, registrationAt: '2020-01-05T00:00:00.000Z', expirationAt: '2027-01-05T00:00:00.000Z', registrar: 'Example Registrar' };
    expect(deriveSiteDiagnosticInsights([domain], at)[0]?.code).toBe('domain_expiration_approaching');
    expect(deriveSiteDiagnosticInsights([{ ...domain, expirationAt: '2026-12-20T00:00:00.000Z' }], at)).toEqual([]);
  });

  it('flags low but non-zero lastmod coverage as a low-confidence maintenance hint', () => {
    const signal: SiteDiagnosticSignal = {
      kind: 'sitemap_freshness', status: 'available', checkedAt: at,
      source: 'crawler', note: null, documentCount: 1, totalUrlCount: 20,
      validLastmodCount: 7, newestLastmodAt: at, oldestLastmodAt: at, fetchedAt: at,
    };
    expect(deriveSiteDiagnosticInsights([signal], at)).toContainEqual(expect.objectContaining({
      code: 'sitemap_lastmod_coverage_low',
      severity: 'info',
      confidence: 'low',
      evidence: expect.arrayContaining(['Покриття lastmod: 35%']),
    }));
  });

  it('notes absent lastmod without calling content stale', () => {
    const signal = { kind: 'sitemap_freshness' as const, status: 'available' as const, checkedAt: at, source: 'crawler', note: null, documentCount: 1, totalUrlCount: 15, validLastmodCount: 0, newestLastmodAt: null, oldestLastmodAt: null, fetchedAt: at };
    const insight = deriveSiteDiagnosticInsights([signal], at)[0];
    expect(insight?.code).toBe('sitemap_without_valid_lastmod');
    expect(insight?.message).toContain('не доводить застарілість');
  });

  it('flags old sitemap lastmod as a low-confidence maintenance hint, not stale content', () => {
    const signal: SiteDiagnosticSignal = {
      kind: 'sitemap_freshness', status: 'available', checkedAt: at,
      source: 'crawler', note: null, documentCount: 1, totalUrlCount: 12,
      validLastmodCount: 10, newestLastmodAt: '2026-01-01T00:00:00.000Z',
      oldestLastmodAt: '2025-12-01T00:00:00.000Z', fetchedAt: '2026-12-21T09:59:00.000Z',
    };
    const insight = deriveSiteDiagnosticInsights([signal], at)[0];
    expect(insight).toMatchObject({
      code: 'sitemap_lastmod_appears_old',
      severity: 'info',
      confidence: 'low',
    });
    expect(insight?.message).toContain('не доводить застарілість');
    expect(insight?.evidence).toContain('Інвентар sitemap отримано: 2026-12-21T09:59:00.000Z');
  });

  it('flags future sitemap lastmod as a low-confidence timestamp anomaly', () => {
    const signal: SiteDiagnosticSignal = {
      kind: 'sitemap_freshness', status: 'available', checkedAt: at,
      source: 'crawler', note: null, documentCount: 1, totalUrlCount: 2,
      validLastmodCount: 2, newestLastmodAt: '2026-12-25T00:00:00.000Z',
      oldestLastmodAt: '2026-12-20T00:00:00.000Z', fetchedAt: at,
    };
    expect(deriveSiteDiagnosticInsights([signal], at)[0]).toMatchObject({
      code: 'sitemap_lastmod_in_future',
      severity: 'warning',
      confidence: 'low',
    });
  });

  it('rejects inconsistent source counts', () => {
    expect(() => googlePresenceSignalSchema.parse({
      kind: 'google_presence', status: 'available', checkedAt: at, source: 'search', note: null,
      checkedUrlCount: 2, indexedUrlCount: 3,
    })).toThrow();
  });

  it('rejects indexed counts that disagree with successful inspection verdicts', () => {
    expect(() => googlePresenceSignalSchema.parse({
      kind: 'google_presence', status: 'available', checkedAt: at, source: 'search', note: null,
      checkedUrlCount: 2, indexedUrlCount: 2, evidenceUrls: [],
      inspections: ['https://example.com/', 'https://example.com/about'].map((url, index) => ({
        url, verdict: index === 0 ? 'PASS' : 'FAIL', coverageState: 'Unknown',
        lastCrawlTime: null, googleCanonical: null, userCanonical: null, referringSitemaps: [],
      })),
    })).toThrow();
  });
});
