import { runProRouteAnalysis, type ProRouteAnalysisResult } from '@seo-inspector/pro-analysis';
import { checkDomainVersions } from './domain-version-check.js';

/**
 * Runs the complete Pro route analysis using the same apex/www + HTTP/HTTPS
 * diagnostic as ordinary audits. This keeps redirect, duplicate-host and
 * path-preservation policy in one place.
 */
export async function runSiteProRouteAnalysis(
  submittedUrl: string,
  options: { signal?: AbortSignal; maxPages?: number; maxLanguagePages?: number } = {},
): Promise<ProRouteAnalysisResult> {
  return runProRouteAnalysis({
    submittedUrl,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.maxPages !== undefined ? { maxPages: options.maxPages } : {}),
    ...(options.maxLanguagePages !== undefined ? { maxLanguagePages: options.maxLanguagePages } : {}),
    checkRootVersions: async (variants, signal) => {
      const seed = variants[0];
      if (!seed) {
        return { ok: false, stopReason: 'root_variants_missing', variants: [] };
      }

      const check = await checkDomainVersions(seed, undefined, undefined, signal);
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

      return { ok: true, primaryOrigin: new URL(primaryUrl).origin, variants: outcomes };
    },
  });
}
