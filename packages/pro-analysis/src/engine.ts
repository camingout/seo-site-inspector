import {
  buildProRouteGraph,
  isCompatibleProRouteGraphCheckpoint,
  type ProRouteGraph,
  type ProRouteGraphCheckpoint,
  type ProDiscoverySeed,
  type ProCrossPageContext,
} from './graph-traversal.js';
import { discoverSiteUrls, isWithinCrawlScope } from '@seo-inspector/crawler';
import {
  analyzeProCrossPageRelationships,
  type ProCrossPageAnalysisResult,
} from './cross-page-analysis.js';
import { analyzeProDeepPatterns, type ProDeepAnalysisResult } from './deep-analysis.js';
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

export interface ProRouteAnalysisOptions extends Omit<
  ProPreflightOptions,
  'fetchTerminalPage' | 'deadlineAt'
> {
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
  crossPageAnalysis?: ProCrossPageAnalysisResult;
  deepAnalysis?: ProDeepAnalysisResult;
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
  const totalBudgetMs = Math.max(
    1,
    Math.min(270_000, Math.floor(options.maxDurationMs ?? 240_000)),
  );
  const deadlineAt = startedAt + totalBudgetMs;
  const remainingMs = (): number => Math.max(0, deadlineAt - Date.now());
  let primaryOrigin: string | null = null;

  const preflight = await runProPreflight({
    submittedUrl: options.submittedUrl,
    deadlineAt,
    ...(options.checkpoint ? { checkpoint: options.checkpoint } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    checkRootVersions: async (variants, signal, timeoutMs) => {
      const result = await options.checkRootVersions(variants, signal, timeoutMs);
      if (result.ok) primaryOrigin = result.primaryOrigin;
      return result;
    },
    fetchTerminalPage: async (url, signal, timeoutMs) => {
      if (!primaryOrigin) throw new Error('primary_origin_not_resolved');
      const fetchPage = createProRoutePageFetcher(
        {
          ...options.fetcher,
          primaryOrigin,
          deadlineAt,
          timeoutMs: Math.max(
            1,
            Math.min(options.fetcher?.timeoutMs ?? 15_000, timeoutMs ?? 15_000),
          ),
          ...(signal ? { signal } : {}),
        },
        options.fetchDocument,
      );
      return fetchPage(url, signal);
    },
  });

  if (!preflight.ok) return { preflight, graph: null };

  const discoverySeeds: ProDiscoverySeed[] = [];
  const availableDiscoveryMs = remainingMs();
  const checkpointCanResume = isCompatibleProRouteGraphCheckpoint(options.checkpoint, {
    primaryOrigin: preflight.primaryOrigin,
    requestedTerminalUrl: preflight.normalizedTerminalUrl,
    terminalUrl: preflight.terminalPage.finalUrl,
  });
  let crossPageContext: ProCrossPageContext;
  if (checkpointCanResume) {
    crossPageContext = options.checkpoint!.crossPageContext!;
  } else {
    crossPageContext = {
      sitemapEntries: [],
      sitemapInventoryComplete: false,
      robotsByOrigin: {},
    };
  }
  if (!checkpointCanResume && availableDiscoveryMs > 0) {
    const siteDiscovery = await discoverSiteUrls(
      {
        startUrl: preflight.primaryOrigin,
        maxSitemapDocuments: 12,
        deadlineAt,
        maxDurationMs: Math.min(30_000, availableDiscoveryMs),
        timeoutMs: Math.max(
          1,
          Math.min(options.fetcher?.timeoutMs ?? 15_000, availableDiscoveryMs),
        ),
        ...(options.fetcher?.userAgent === undefined
          ? {}
          : { userAgent: options.fetcher.userAgent }),
        ...(options.signal ? { signal: options.signal } : {}),
      },
      options.fetchDocument,
    ).catch((error: unknown) => {
      const discoveryDeadlineReached =
        error instanceof Error && error.message === 'execution_time_budget_reached';
      if (!options.signal?.aborted && (remainingMs() === 0 || discoveryDeadlineReached)) {
        return null;
      }
      throw error;
    });
    const discoveredUrls = siteDiscovery?.urls ?? [];
    const sitemapEntries = siteDiscovery?.sitemap.entries ?? [];
    crossPageContext = {
      sitemapEntries: sitemapEntries
        .filter((entry) => isWithinCrawlScope(entry.loc, preflight.primaryOrigin))
        .map((entry) => ({
          loc: entry.loc,
          sourceSitemap: entry.sourceSitemap,
          ...(entry.alternates?.length ? { alternates: entry.alternates } : {}),
        })),
      sitemapInventoryComplete:
        siteDiscovery !== null &&
        !siteDiscovery.sitemap.truncated &&
        siteDiscovery.sitemap.failures.length === 0,
      robotsByOrigin: siteDiscovery?.robotsByOrigin ?? {},
      userAgent: options.fetcher?.userAgent ?? 'SEO-Site-Inspector',
    };
    const sitemapDocuments = siteDiscovery?.sitemap.documents ?? [];
    for (const candidate of discoveredUrls) {
      if (!candidate.sources.includes('sitemap')) continue;
      const entry = sitemapEntries.find((item) => {
        try {
          return new URL(item.loc).toString() === candidate.normalizedUrl;
        } catch {
          return false;
        }
      });
      const sourceSitemap = entry?.sourceSitemap ?? sitemapDocuments[0]?.url;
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
    for (const entry of sitemapEntries) {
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
  const fetchPage = createProRoutePageFetcher(
    {
      ...options.fetcher,
      primaryOrigin: preflight.primaryOrigin,
      deadlineAt,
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
    maxDurationMs: remainingMs(),
    deadlineAt,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(checkpointCanResume && options.checkpoint ? { checkpoint: options.checkpoint } : {}),
    discoverySeeds,
    crossPageContext,
  });

  const crossPageAnalysis = analyzeProCrossPageRelationships(graph);
  const deepAnalysis = analyzeProDeepPatterns(graph, crossPageAnalysis);
  return { preflight, graph, crossPageAnalysis, deepAnalysis };
}
