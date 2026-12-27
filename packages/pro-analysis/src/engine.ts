import {
  buildProRouteGraph,
  type ProRouteGraph,
  type ProRouteGraphCheckpoint,
} from './graph-traversal.js';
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
  });

  return { preflight, graph };
}
