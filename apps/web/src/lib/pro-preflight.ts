import { createProRoutePageFetcher, runProPreflight } from '@seo-inspector/pro-analysis';
import { checkDomainVersions } from './domain-version-check.js';

/**
 * Wires Pro to the same apex/www + HTTP/HTTPS root diagnostic used by ordinary
 * audits. This deliberately reuses its convergence, duplicate-host, redirect,
 * and path-preservation policy instead of maintaining a second implementation.
 */
export async function runSiteProPreflight(
  submittedUrl: string,
  signal?: AbortSignal,
) {
  let primaryOrigin: string | null = null;

  return runProPreflight({
    submittedUrl,
    signal,
    checkRootVersions: async (variants, checkSignal) => {
      const seed = variants[0];
      if (!seed) {
        return { ok: false, stopReason: 'root_variants_missing', variants: [] };
      }

      const check = await checkDomainVersions(seed, undefined, undefined, checkSignal);
      const primaryUrl = check.primaryUrl ?? check.suggestedPrimaryUrl;
      const outcomes = check.probes.map((probe) => ({
        variantUrl: probe.url,
        finalUrl: probe.finalUrl,
        status: probe.status,
        redirectChain: probe.redirectChain,
        failureReason: probe.error,
      }));

      if (!check.ready || !primaryUrl) {
        return {
          ok: false,
          stopReason: check.issues.join(' ') || 'primary_origin_not_resolved',
          variants: outcomes,
        };
      }

      primaryOrigin = new URL(primaryUrl).origin;
      return { ok: true, primaryOrigin, variants: outcomes };
    },
    fetchTerminalPage: async (url, fetchSignal) => {
      if (!primaryOrigin) throw new Error('primary_origin_not_resolved');
      const fetchPage = createProRoutePageFetcher({ primaryOrigin, signal: fetchSignal });
      return fetchPage(url, fetchSignal);
    },
  });
}
