import { describe, expect, it, vi } from 'vitest';
import { buildAllowedRedirectOrigins, checkDomainVersions } from './domain-version-check.js';
import { describePathProbe, shouldShowPathProbe } from './domain-path-probe-label.js';
import { HttpFetcherError, type HttpFetchResult } from '@seo-inspector/crawler';

function response(
  url: string,
  finalUrl: string,
  status = 200,
  redirects: HttpFetchResult['redirectChain'] = [],
): HttpFetchResult {
  return {
    requestedUrl: url,
    finalUrl,
    status,
    headers: {},
    body: Buffer.alloc(0),
    text: '',
    redirectChain: redirects,
  };
}

const primary = 'https://example.com/';
const markerPath = '/__seo_site_inspector_redirect_check__';
const markerQuery = '?__seo_inspector=1';

function redirectResponse(url: string, status = 301): HttpFetchResult {
  const source = new URL(url);
  const target = new URL('https://example.com/');
  target.pathname = source.pathname;
  target.search = source.search;
  return response(url, target.toString(), 200, [{ from: url, to: target.toString(), status }]);
}

describe('shouldShowPathProbe', () => {
  it('hides the expected 404 when the synthetic URL was preserved', () => {
    expect(shouldShowPathProbe({ pathPreserved: true, pathProbeStatus: 404 })).toBe(false);
  });

  it('keeps visible unexpected or inconclusive path-preservation results', () => {
    expect(shouldShowPathProbe({ pathPreserved: false, pathProbeStatus: 404 })).toBe(true);
    expect(shouldShowPathProbe({ pathPreserved: null, pathProbeStatus: null })).toBe(true);
    expect(shouldShowPathProbe({ pathPreserved: true, pathProbeStatus: 200 })).toBe(true);
  });
});

describe('describePathProbe', () => {
  it('explains that HTTP 404 belongs to the synthetic test URL when path and query are preserved', () => {
    expect(describePathProbe({ pathPreserved: true, pathProbeStatus: 404 })).toBe(
      'URL не змінено під час редіректу · тестовий URL: HTTP 404 (тестовий шлях не має відповідного ресурсу; це не помилка головної сторінки)',
    );
  });

  it('keeps path preservation distinct from a successful synthetic URL response', () => {
    expect(describePathProbe({ pathPreserved: true, pathProbeStatus: 200 })).toBe(
      'URL не змінено під час редіректу · тестовий URL: HTTP 200',
    );
    expect(describePathProbe({ pathPreserved: false, pathProbeStatus: 404 })).toBe(
      'Шлях або query змінено під час перенаправлення',
    );
    expect(describePathProbe({ pathPreserved: null, pathProbeStatus: null })).toBe(
      'Збереження шляху/query не підтверджено',
    );
  });
});

describe('buildAllowedRedirectOrigins', () => {
  it('normalizes www hosts to the same apex and www redirect allowlist', () => {
    const expected = [
      'http://example.com',
      'https://example.com',
      'http://www.example.com',
      'https://www.example.com',
    ];
    expect(buildAllowedRedirectOrigins('example.com')).toEqual(expected);
    expect(buildAllowedRedirectOrigins('www.example.com')).toEqual(expected);
  });

  it('does not create a doubled www prefix and normalizes a trailing dot', () => {
    expect(buildAllowedRedirectOrigins('www.example.com.')).toEqual([
      'http://example.com',
      'https://example.com',
      'http://www.example.com',
      'https://www.example.com',
    ]);
  });
});

describe('checkDomainVersions', () => {
  it('detects two independently accessible hosts and asks for a primary choice', async () => {
    const probe = vi.fn(async (url: string) => response(url, url));
    const result = await checkDomainVersions(primary, undefined, probe);
    expect(probe).toHaveBeenCalledTimes(8);
    expect(result.duplicateHosts).toBe(true);
    expect(result.requiresPrimaryChoice).toBe(true);
    expect(result.ready).toBe(false);
    expect(result.issues.join(' ')).toContain(
      'Не вдалося автоматично визначити єдину HTTPS-адресу',
    );
    expect(result.warnings[0]).toContain('незалежно повертають 200 OK');
  });

  it('allows explicit selection when apex and www both return 200', async () => {
    const probe = vi.fn(async (url: string) => response(url, url));
    const result = await checkDomainVersions(primary, primary, probe);
    expect(result.duplicateHosts).toBe(true);
    expect(result.ready).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.warnings[0]).toContain('Аудит продовжиться за обраною адресою');
  });

  it('accepts variants permanently converging on one HTTPS host with path and query preserved', async () => {
    const probe = vi.fn(async (url: string, _startUrl: string) => {
      const parsed = new URL(url);
      if (parsed.origin === 'https://example.com') return response(url, url);
      return redirectResponse(url);
    });
    const result = await checkDomainVersions(primary, primary, probe);
    expect(result.ready).toBe(true);
    expect(result.duplicateHosts).toBe(false);
    expect(result.probes.every((item) => item.pathPreserved)).toBe(true);
    expect(result.issues).toEqual([]);
    expect(probe).toHaveBeenCalledWith(
      expect.stringContaining(markerPath),
      expect.any(String),
      undefined,
    );
    expect(probe).toHaveBeenCalledWith(
      expect.stringContaining(markerQuery),
      expect.any(String),
      undefined,
    );
    // Every initial and path-preservation request must establish its own scope,
    // including HTTP and www variants; no global crawler scope relaxation is needed.
    for (const [requestedUrl, startUrl] of probe.mock.calls) {
      expect(startUrl).toBe(requestedUrl);
    }
    expect(probe.mock.calls.slice(0, 4).map(([url]) => url)).toEqual([
      'http://example.com/',
      'https://example.com/',
      'http://www.example.com/',
      'https://www.example.com/',
    ]);
  });

  it('allows a permanent two-hop HTTP www redirect when it converges on the selected canonical host', async () => {
    const probe = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.origin === 'https://example.com') return response(url, url);
      if (parsed.origin === 'http://www.example.com') {
        const intermediate = new URL(url);
        intermediate.protocol = 'https:';
        const final = new URL(intermediate);
        final.hostname = 'example.com';
        return response(url, final.toString(), 200, [
          { from: url, to: intermediate.toString(), status: 308 },
          { from: intermediate.toString(), to: final.toString(), status: 308 },
        ]);
      }
      return redirectResponse(url, 308);
    });
    const result = await checkDomainVersions(primary, primary, probe);
    expect(result.ready).toBe(true);
    expect(result.duplicateHosts).toBe(false);
    expect(result.issues).toEqual([]);
    expect(result.warnings.join(' ')).toContain('ланцюжок містить 2 перенаправлення');
  });

  it('does not misclassify an unreachable www host as duplicate content', async () => {
    const probe = vi.fn(async (url: string) => {
      if (url.includes('www.')) throw new Error('DNS resolution failed');
      const parsed = new URL(url);
      return parsed.origin === 'https://example.com' ? response(url, url) : redirectResponse(url);
    });
    const result = await checkDomainVersions(primary, primary, probe);
    expect(result.duplicateHosts).toBe(false);
    expect(result.warnings.some((warning) => warning.includes('окрема проблема доступності'))).toBe(
      true,
    );
    expect(result.ready).toBe(true);
  });

  it('allows temporary redirects when every variant converges on the selected host', async () => {
    const probe = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      return parsed.origin === 'https://example.com'
        ? response(url, url)
        : redirectResponse(url, 302);
    });
    const result = await checkDomainVersions(primary, primary, probe);
    expect(result.ready).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.warnings.join(' ')).toContain('тимчасове перенаправлення');
  });

  it('rejects a primary host that does not return 200', async () => {
    const probe = vi.fn(async (url: string) =>
      response(url, url, url.startsWith(primary) ? 503 : 404),
    );
    const result = await checkDomainVersions(primary, primary, probe);
    expect(result.ready).toBe(false);
    expect(result.issues.join(' ')).toContain('не повертає 200 OK');
  });

  it('blocks redirect loops instead of treating them as an unreachable alternate host', async () => {
    const probe = vi.fn(async (url: string) => {
      if (url.includes('www.'))
        throw new HttpFetcherError('Maximum redirect count exceeded', 'too_many_redirects', url);
      const parsed = new URL(url);
      return parsed.origin === 'https://example.com' ? response(url, url) : redirectResponse(url);
    });
    const result = await checkDomainVersions(primary, primary, probe);
    expect(result.ready).toBe(false);
    expect(result.issues.join(' ')).toContain('цикл або некоректне перенаправлення');
  });

  it('rejects redirects that discard the requested path or query', async () => {
    const probe = vi.fn(async (url: string) => {
      if (url.includes(markerPath)) return response(url, primary);
      const parsed = new URL(url);
      return parsed.origin === 'https://example.com' ? response(url, url) : redirectResponse(url);
    });
    const result = await checkDomainVersions(primary, primary, probe);
    expect(result.ready).toBe(false);
    expect(result.issues.join(' ')).toContain('змінює шлях або query-параметри');
  });

  it('blocks readiness when path and query preservation cannot be verified', async () => {
    const probe = vi.fn(async (url: string) => {
      if (url.includes(markerPath)) throw new Error('Connection reset');
      const parsed = new URL(url);
      return parsed.origin === 'https://example.com' ? response(url, url) : redirectResponse(url);
    });
    const result = await checkDomainVersions(primary, primary, probe);
    expect(result.ready).toBe(false);
    expect(result.issues.join(' ')).toContain('не вдалося підтвердити збереження шляху');
  });

  it('rejects invalid primary addresses', async () => {
    await expect(checkDomainVersions(primary, 'http://example.com/')).rejects.toThrow(
      'лише https://',
    );
    await expect(
      checkDomainVersions(primary, 'https://example.com/' + 'a'.repeat(2_050)),
    ).rejects.toThrow('2048 символів');
  });

  it('exposes DNS failure stage and machine-readable error code for unavailable hosts', async () => {
    const probe = vi.fn(async (url: string) => {
      if (url.includes('www.'))
        throw new HttpFetcherError('DNS resolution failed', 'dns_resolution_failed', url);
      const parsed = new URL(url);
      return parsed.origin === 'https://example.com' ? response(url, url) : redirectResponse(url);
    });
    const result = await checkDomainVersions(primary, primary, probe);
    const failed = result.probes.filter((item) => item.errorCode === 'dns_resolution_failed');
    expect(failed).toHaveLength(2);
    expect(failed.every((item) => item.stage === 'dns')).toBe(true);
    expect(failed.every((item) => item.pathProbeErrorCode === 'dns_resolution_failed')).toBe(true);
  });

  it('reports path-test HTTP status separately from path preservation', async () => {
    const probe = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.pathname === markerPath) return response(url, url, 404);
      return parsed.origin === 'https://example.com' ? response(url, url) : redirectResponse(url);
    });
    const result = await checkDomainVersions(primary, primary, probe);
    expect(result.probes.every((item) => item.pathPreserved === true)).toBe(true);
    expect(result.probes.every((item) => item.pathProbeStatus === 404)).toBe(true);
    expect(result.probes.every((item) => item.pathProbeFinalUrl?.includes(markerPath))).toBe(true);
  });

  it('exposes redirect-loop diagnostics from the HTTP transport', async () => {
    const probe = vi.fn(async (url: string) => {
      throw new HttpFetcherError(
        'Redirect loop detected: URL repeated in redirect chain',
        'redirect_loop',
        url,
        {
          status: 302,
          responseHeaders: { location: '/ua/' },
          bytesReceived: 0,
          responseComplete: false,
          redirectChain: [
            { from: url, to: 'https://example.com/ua/', status: 302 },
            { from: 'https://example.com/ua/', to: 'https://example.com/ua/', status: 302 },
          ],
        },
      );
    });
    const result = await checkDomainVersions(primary, primary, probe);
    const failed = result.probes.filter((item) => item.errorCode === 'redirect_loop');
    expect(failed).toHaveLength(4);
    expect(failed.every((item) => item.stage === 'redirect')).toBe(true);
    expect(failed.every((item) => item.diagnostics?.status === 302)).toBe(true);
    expect(failed.every((item) => item.diagnostics?.redirectChain?.length === 2)).toBe(true);
  });
});
