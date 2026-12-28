import {
  buildProRouteGraph,
  type ProRouteGraph,
  type ProRouteGraphCheckpoint,
  type ProDiscoverySeed,
} from './graph-traversal.js';
import { discoverSiteUrls, isWithinCrawlScope } from '@seo-inspector/crawler';
import {
  createProRoutePageFetcher,
  type ProRouteDocumentFetcher,
  type ProRoutePageFetcherOptions,
} from './page-fetcher.js';
import {
  runProPreflight,
  toProPreflightResult,
  type ProPreflightExecutionResult,
  type ProPreflightOptions,
} from './preflight.js';

export interface ProRouteAnalysisOptions extends Omit<ProPreflightOptions, 'fetchTerminalPage'> {
  maxPages?: number;
  maxLanguagePages?: number;
  maxDurationMs?: number;
  fetcher?: Omit<ProRoutePageFetcherOptions, 'primaryOrigin' | 'signal'>;
  fetchDocument?: ProRouteDocumentFetcher;
  checkpoint?: ProRouteGraphCheckpoint | null;
}

export interface ProRouteAnalysisResult {
  preflight: ProPreflightExecutionResult;
  graph: ProRouteGraph | null;
}

/**
 * Complete Pro execution sequence: mandatory root/terminal preflight first,
 * followed by bounded route-graph traversal. A failed preflight never invokes
 * the graph engine.
 */
export async function runProRouteAnalysis(
  options: ProRouteAnalysisOptions,
): Promise<ProRouteAnalysisResult> {
  const startedAt = Date.now();
  let primaryOrigin: string | null = null;

  const preflight = await runProPreflight({
    submittedUrl: options.submittedUrl,
    ...(options.signal ? { signal: options.signal } : {}),
    checkRootVersions: async (variants, signal) => {
      const result = await options.checkRootVersions(variants, signal);
      if (result.ok) primaryOrigin = result.primaryOrigin;
      return result;
    },
    fetchTerminalPage: async (url, signal) => {
      if (!primaryOrigin) throw new Error('primary_origin_not_resolved');
      const fetchPage = createProRoutePageFetcher(
        {
          ...options.fetcher,
          primaryOrigin,
          ...(signal ? { signal } : {}),
        },
        options.fetchDocument,
      );
      return fetchPage(url, signal);
    },
  });

  if (!preflight.ok) return { preflight, graph: null };

  const discoverySeeds: ProDiscoverySeed[] = [];
  const availableDiscoveryMs =
    options.maxDurationMs === undefined ? 30_000 : options.maxDurationMs - (Date.now() - startedAt);
  if (!options.checkpoint && availableDiscoveryMs >= 1_000) {
    const siteDiscovery = await discoverSiteUrls(
      {
        startUrl: preflight.primaryOrigin,
        maxSitemapDocuments: 12,
        maxDurationMs: Math.min(30_000, availableDiscoveryMs),
        ...(options.fetcher?.timeoutMs === undefined
          ? {}
          : { timeoutMs: options.fetcher.timeoutMs }),
        ...(options.fetcher?.userAgent === undefined
          ? {}
          : { userAgent: options.fetcher.userAgent }),
        ...(options.signal ? { signal: options.signal } : {}),
      },
      options.fetchDocument,
    );
    for (const candidate of siteDiscovery.urls) {
      if (!candidate.sources.includes('sitemap')) continue;
      const entry = siteDiscovery.sitemap.entries.find((item) => {
        try {
          return new URL(item.loc).toString() === candidate.normalizedUrl;
        } catch {
          return false;
        }
      });
      const sourceSitemap = entry?.sourceSitemap ?? siteDiscovery.sitemap.documents[0]?.url;
      const languageGroupUrls = entry
        ? [entry.loc, ...(entry.alternates ?? []).map((alternate) => alternate.href)]
            .filter((url) => isWithinCrawlScope(url, preflight.primaryOrigin))
            .map((url) => new URL(url).toString())
        : undefined;
      if (sourceSitemap) {
        discoverySeeds.push({
          url: candidate.normalizedUrl,
          from: sourceSitemap,
          relation: 'sitemap_entry',
          source: 'sitemap',
          ...(languageGroupUrls?.length ? { languageGroupUrls } : {}),
        });
      }
    }
    for (const entry of siteDiscovery.sitemap.entries) {
      const languageGroupUrls = [
        entry.loc,
        ...(entry.alternates ?? []).map((alternate) => alternate.href),
      ]
        .filter((url) => isWithinCrawlScope(url, preflight.primaryOrigin))
        .map((url) => new URL(url).toString());
      for (const alternate of entry.alternates ?? []) {
        discoverySeeds.push({
          url: alternate.href,
          from: entry.loc,
          relation: 'hreflang',
          source: 'hreflang',
          language: alternate.lang,
          ...(languageGroupUrls.length ? { languageGroupUrls } : {}),
        });
      }
    }
  }
  const remainingDurationMs =
    options.maxDurationMs === undefined
      ? undefined
      : Math.max(1_000, options.maxDurationMs - (Date.now() - startedAt));
  const fetchPage = createProRoutePageFetcher(
    {
      ...options.fetcher,
      primaryOrigin: preflight.primaryOrigin,
      ...(options.signal ? { signal: options.signal } : {}),
    },
    options.fetchDocument,
  );
  const graph = await buildProRouteGraph({
    preflight: toProPreflightResult(preflight),
    terminalPage: preflight.terminalPage,
    fetchPage,
    ...(options.maxPages !== undefined ? { maxPages: options.maxPages } : {}),
    ...(options.maxLanguagePages !== undefined
      ? { maxLanguagePages: options.maxLanguagePages }
      : {}),
    ...(remainingDurationMs !== undefined ? { maxDurationMs: remainingDurationMs } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}),
    discoverySeeds,
  });

  return { preflight, graph };
}
