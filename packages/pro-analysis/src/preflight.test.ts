import { describe, expect, it, vi } from 'vitest';
import { runProPreflight, type ProRootVariantOutcome } from './preflight.js';
import type { ProFetchedRoutePage } from './graph-traversal.js';

const primaryOrigin = 'https://www.example.com';
const submittedUrl = 'https://www.example.com/catalog/product?color=red#details';

function terminalPage(
  url: string,
  overrides: Partial<ProFetchedRoutePage> = {},
): ProFetchedRoutePage {
  return {
    requestedUrl: url,
    finalUrl: url,
    status: 200,
    contentType: 'text/html; charset=utf-8',
    pageFacts: { sourceUrl: url, title: 'Product' },
    internalLinks: [],
    indexable: true,
    canonicalUrl: url,
    redirectChain: [],
    ...overrides,
  };
}

function convergedVariants(variants: readonly string[]): ProRootVariantOutcome[] {
  return variants.map((variantUrl) => ({
    variantUrl,
    finalUrl: primaryOrigin + '/',
    status: 200,
    redirectChain:
      variantUrl === primaryOrigin + '/'
        ? []
        : [{ from: variantUrl, to: primaryOrigin + '/', status: 301 }],
    failureReason: null,
  }));
}

describe('runProPreflight', () => {
  it('checks root variants and preserves the submitted www path and query on the primary origin', async () => {
    const checkRootVersions = vi.fn(async (variants: readonly string[]) => ({
      ok: true as const,
      primaryOrigin,
      variants: convergedVariants(variants),
    }));
    const fetchTerminalPage = vi.fn(async (url: string) => terminalPage(url));

    const result = await runProPreflight({
      submittedUrl,
      checkRootVersions,
      fetchTerminalPage,
    });

    expect(checkRootVersions).toHaveBeenCalledOnce();
    expect(checkRootVersions.mock.calls[0]?.[0]).toEqual([
      'http://example.com/',
      'http://www.example.com/',
      'https://example.com/',
      'https://www.example.com/',
    ]);
    expect(fetchTerminalPage).toHaveBeenCalledWith(
      'https://www.example.com/catalog/product?color=red',
      undefined,
      undefined,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.primaryOrigin).toBe(primaryOrigin);
      expect(result.normalizedTerminalUrl).toBe(
        'https://www.example.com/catalog/product?color=red',
      );
      expect(result.finalTerminalUrl).toBe(result.normalizedTerminalUrl);
      expect(result.rootVariants).toHaveLength(4);
    }
  });

  it('stops on ambiguous root configuration before fetching the terminal URL', async () => {
    const fetchTerminalPage = vi.fn();
    const result = await runProPreflight({
      submittedUrl,
      checkRootVersions: async (variants) => ({
        ok: false,
        stopReason: 'ambiguous_host_configuration',
        variants: convergedVariants(variants).map((item, index) => ({
          ...item,
          finalUrl: index < 2 ? 'https://example.com/' : 'https://www.example.com/',
        })),
      }),
      fetchTerminalPage,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.stopReason).toBe('ambiguous_host_configuration');
    expect(fetchTerminalPage).not.toHaveBeenCalled();
  });

  it('rejects credentials and unsupported ports before root resolution', async () => {
    const checkRootVersions = vi.fn();
    const result = await runProPreflight({
      submittedUrl: 'https://user:secret@www.example.com:8443/catalog/product',
      checkRootVersions,
      fetchTerminalPage: async (url) => terminalPage(url),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.stopReason).toBe('submitted_url_credentials_not_allowed');
    expect(checkRootVersions).not.toHaveBeenCalled();
  });

  it('stops when the submitted terminal page does not return HTML 200', async () => {
    const result = await runProPreflight({
      submittedUrl,
      checkRootVersions: async (variants) => ({
        ok: true,
        primaryOrigin,
        variants: convergedVariants(variants),
      }),
      fetchTerminalPage: async (url) =>
        terminalPage(url, {
          status: 404,
          pageFacts: null,
          failureReason: 'HTTP status 404',
        } as Partial<ProFetchedRoutePage>),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.stopReason).toBe('HTTP status 404');
  });

  it('does not start root checks or terminal fetch after the absolute deadline', async () => {
    const checkRootVersions = vi.fn();
    const fetchTerminalPage = vi.fn();
    const result = await runProPreflight({
      submittedUrl,
      deadlineAt: Date.now() - 1,
      checkRootVersions,
      fetchTerminalPage,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.stopReason).toBe('execution_time_budget_reached');
    expect(checkRootVersions).not.toHaveBeenCalled();
    expect(fetchTerminalPage).not.toHaveBeenCalled();
  });

  it('stops an in-flight root-version check when the deadline expires', async () => {
    const fetchTerminalPage = vi.fn();
    const pending = runProPreflight({
      submittedUrl,
      deadlineAt: Date.now() + 20,
      checkRootVersions: vi.fn(() => new Promise<never>(() => {})),
      fetchTerminalPage,
    });

    await new Promise((resolve) => setTimeout(resolve, 30));
    const result = await pending;

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.stopReason).toBe('execution_time_budget_reached');
    expect(fetchTerminalPage).not.toHaveBeenCalled();
  });

  it('stops an in-flight terminal fetch when the deadline expires', async () => {
    const fetchTerminalPage = vi.fn(() => new Promise<never>(() => {}));
    const pending = runProPreflight({
      submittedUrl,
      deadlineAt: Date.now() + 20,
      checkRootVersions: async (variants) => ({
        ok: true,
        primaryOrigin,
        variants: convergedVariants(variants),
      }),
      fetchTerminalPage,
    });

    await new Promise((resolve) => setTimeout(resolve, 30));
    const result = await pending;

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.stopReason).toBe('execution_time_budget_reached');
    expect(fetchTerminalPage).toHaveBeenCalledOnce();
  });

  it('reuses a compatible cached terminal page after revalidating the root origin', async () => {
    const normalizedUrl = 'https://www.example.com/catalog/product?color=red';
    const cached = terminalPage(normalizedUrl, {
      pageAnalysis: {
        context: {
          url: normalizedUrl,
          page: {
            title: 'Cached Product',
            metaDescription: null,
            canonical: normalizedUrl,
            metaRobots: null,
            htmlLang: 'uk',
            hreflang: [],
            headings: [],
            images: [],
            diagnostics: {
              duplicateTitleElements: 0,
              duplicateMetaDescriptions: 0,
              duplicateCanonicals: 0,
              duplicateH1: 0,
            },
          },
        },
        checkResults: [],
      },
    });
    const checkpoint = {
      version: 3 as const,
      primaryOrigin,
      requestedTerminalUrl: normalizedUrl,
      terminalUrl: cached.finalUrl,
      nodes: [],
      edges: [],
      findings: [],
      queue: [],
      fetchedUrls: [normalizedUrl],
      fetchedPages: [cached],
      failedPages: 0,
      skippedDuplicates: 0,
      languagePages: 0,
      stopReasons: [],
      resumable: true,
      crossPageContext: {
        sitemapEntries: [],
        sitemapInventoryComplete: true,
        robotsByOrigin: {},
      },
    };
    const fetchTerminalPage = vi.fn();

    const result = await runProPreflight({
      submittedUrl,
      checkpoint,
      checkRootVersions: async (variants) => ({
        ok: true,
        primaryOrigin,
        variants: convergedVariants(variants),
      }),
      fetchTerminalPage,
    });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.terminalPage).toBe(cached);
    expect(fetchTerminalPage).not.toHaveBeenCalled();
  });

  it('keeps user cancellation distinct from deadline exhaustion', async () => {
    const controller = new AbortController();
    const pending = runProPreflight({
      submittedUrl,
      deadlineAt: Date.now() + 10_000,
      signal: controller.signal,
      checkRootVersions: vi.fn(() => new Promise<never>(() => {})),
      fetchTerminalPage: vi.fn(),
    });

    controller.abort(new Error('user_cancelled'));
    await expect(pending).rejects.toThrow('user_cancelled');
  });
});
