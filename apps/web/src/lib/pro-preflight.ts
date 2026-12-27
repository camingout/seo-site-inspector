import {
  runProRouteAnalysis,
  type ProRouteAnalysisResult,
  type ProRouteGraphCheckpoint,
} from '@seo-inspector/pro-analysis';
import { checkDomainVersions } from './domain-version-check.js';

/**
 * Runs the complete Pro route analysis using the same apex/www + HTTP/HTTPS
 * diagnostic as ordinary audits. This keeps redirect, duplicate-host and
 * path-preservation policy in one place.
 */
export async function runSiteProRouteAnalysis(
  submittedUrl: string,
  options: {
    signal?: AbortSignal;
    maxPages?: number;
    maxLanguagePages?: number;
    maxDurationMs?: number;
    checkpoint?: ProRouteGraphCheckpoint | null;
  } = {},
): Promise<ProRouteAnalysisResult> {
  return runProRouteAnalysis({
    submittedUrl,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.maxPages !== undefined ? { maxPages: options.maxPages } : {}),
    ...(options.maxLanguagePages !== undefined
      ? { maxLanguagePages: options.maxLanguagePages }
      : {}),
    ...(options.maxDurationMs !== undefined ? { maxDurationMs: options.maxDurationMs } : {}),
    ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}),
    checkRootVersions: async (variants, signal) => {
      const seed = variants[0];
      if (!seed) {
        return { ok: false, stopReason: 'root_variants_missing', variants: [] };
      }

      let check = await checkDomainVersions(seed, undefined, undefined, signal);
      // If only one HTTPS host independently answers 200, the submitted host
      // may be selected as primary. The existing checker still blocks this
      // fallback whenever apex and www both independently answer 200.
      if (!check.ready && !check.duplicateHosts) {
        const submittedHost = new URL(submittedUrl).hostname.toLowerCase();
        const submittedHttpsUrl = 'https://' + submittedHost + '/';
        const submittedProbe = check.probes.find((probe) => probe.url === submittedHttpsUrl);
        if (
          submittedProbe?.status === 200 &&
          submittedProbe.finalUrl &&
          new URL(submittedProbe.finalUrl).origin === new URL(submittedHttpsUrl).origin
        ) {
          check = await checkDomainVersions(seed, submittedHttpsUrl, undefined, signal);
        }
      }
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
