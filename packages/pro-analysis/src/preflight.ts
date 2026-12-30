import {
  isCompatibleProRouteGraphCheckpoint,
  type ProFetchedRoutePage,
  type ProPreflightResult,
  type ProPreflightSuccess,
  type ProRouteGraphCheckpoint,
} from './graph-traversal.js';

export interface ProRootVariantOutcome {
  variantUrl: string;
  finalUrl: string | null;
  status: number | null;
  redirectChain: readonly { from: string; to: string; status: number }[];
  failureReason: string | null;
}

export type ProRootVersionResolution =
  | {
      ok: true;
      primaryOrigin: string;
      variants: readonly ProRootVariantOutcome[];
    }
  | {
      ok: false;
      stopReason: string;
      variants: readonly ProRootVariantOutcome[];
    };

export interface ProPreflightExecutionSuccess extends ProPreflightSuccess {
  submittedUrl: string;
  derivedRoot: string;
  rootVariants: readonly ProRootVariantOutcome[];
  terminalRedirectChain: ProFetchedRoutePage['redirectChain'];
  finalTerminalUrl: string;
  terminalPage: ProFetchedRoutePage;
}

export type ProPreflightExecutionResult =
  | ProPreflightExecutionSuccess
  | {
      ok: false;
      submittedUrl: string;
      stopReason: string;
      derivedRoot: string | null;
      rootVariants: readonly ProRootVariantOutcome[];
      terminalPage?: null;
    };

export interface ProPreflightOptions {
  submittedUrl: string;
  /**
   * Adapter over the existing root-version diagnostic; Pro does not duplicate
   * its redirect policy.
   */
  checkRootVersions: (
    variants: readonly string[],
    signal?: AbortSignal,
    timeoutMs?: number,
  ) => Promise<ProRootVersionResolution>;
  /** Must use the safe crawler-backed Pro page fetcher. */
  fetchTerminalPage: (
    url: string,
    signal?: AbortSignal,
    timeoutMs?: number,
  ) => Promise<ProFetchedRoutePage>;
  /** Absolute wall-clock deadline shared with every later Pro stage. */
  deadlineAt?: number;
  signal?: AbortSignal;
  /** A compatible checkpoint may supply the already fetched terminal page on resume. */
  checkpoint?: ProRouteGraphCheckpoint | null;
}

async function runWithinDeadline<T>(
  deadlineAt: number | undefined,
  externalSignal: AbortSignal | undefined,
  operation: (signal: AbortSignal | undefined, timeoutMs: number | undefined) => Promise<T>,
): Promise<T> {
  if (externalSignal?.aborted) throw externalSignal.reason ?? new Error('Pro preflight cancelled');
  const remainingMs = deadlineAt === undefined ? undefined : deadlineAt - Date.now();
  if (remainingMs !== undefined && remainingMs <= 0) {
    throw new Error('execution_time_budget_reached');
  }
  if (remainingMs === undefined) return operation(externalSignal, undefined);

  const controller = new AbortController();
  const forwardAbort = () =>
    controller.abort(externalSignal?.reason ?? new Error('Pro preflight cancelled'));
  externalSignal?.addEventListener('abort', forwardAbort, { once: true });
  const timer = setTimeout(
    () => controller.abort(new Error('execution_time_budget_reached')),
    remainingMs,
  );
  const aborted = new Promise<never>((_, reject) => {
    if (controller.signal.aborted) reject(controller.signal.reason);
    else {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), {
        once: true,
      });
    }
  });
  try {
    return await Promise.race([operation(controller.signal, remainingMs), aborted]);
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', forwardAbort);
  }
}

function parseSubmittedUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError('submitted_url_invalid');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new TypeError('submitted_url_unsupported_protocol');
  }
  if (url.username || url.password) throw new TypeError('submitted_url_credentials_not_allowed');
  if (url.port && url.port !== (url.protocol === 'https:' ? '443' : '80')) {
    throw new TypeError('submitted_url_unsupported_port');
  }
  if (!url.hostname || url.hostname.endsWith('.')) {
    throw new TypeError('submitted_url_invalid_host');
  }
  return url;
}

function siteHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./u, '');
}

function deriveRootVariants(submitted: URL): { derivedRoot: string; variants: string[] } {
  const apex = siteHost(submitted.hostname);
  const hosts = [...new Set([apex, 'www.' + apex])];
  const variants = ['http:', 'https:'].flatMap((protocol) =>
    hosts.map((host) => new URL('/', protocol + '//' + host).origin + '/'),
  );
  return {
    derivedRoot: submitted.origin + '/',
    variants,
  };
}

function validatePrimaryOrigin(value: string, submitted: URL): string {
  let primary: URL;
  try {
    primary = new URL(value);
  } catch {
    throw new TypeError('primary_origin_invalid');
  }
  if (
    primary.protocol !== 'https:' ||
    primary.username ||
    primary.password ||
    primary.pathname !== '/' ||
    primary.search ||
    primary.hash ||
    (primary.port && primary.port !== '443') ||
    siteHost(primary.hostname) !== siteHost(submitted.hostname)
  ) {
    throw new TypeError('primary_origin_not_validated');
  }
  return primary.origin;
}

function failure(
  submittedUrl: string,
  stopReason: string,
  derivedRoot: string | null,
  rootVariants: readonly ProRootVariantOutcome[] = [],
): ProPreflightExecutionResult {
  return { ok: false, submittedUrl, stopReason, derivedRoot, rootVariants, terminalPage: null };
}

/**
 * Mandatory Pro gate: resolve the site origin first, then fetch the submitted
 * terminal path on that origin. No route parsing or expansion happens here.
 */
export async function runProPreflight(
  options: ProPreflightOptions,
): Promise<ProPreflightExecutionResult> {
  options.signal?.throwIfAborted();
  let submitted: URL;
  try {
    submitted = parseSubmittedUrl(options.submittedUrl);
  } catch (error) {
    return failure(
      options.submittedUrl,
      error instanceof Error ? error.message : 'submitted_url_invalid',
      null,
    );
  }

  const { derivedRoot, variants } = deriveRootVariants(submitted);
  let resolution: ProRootVersionResolution;
  try {
    resolution = await runWithinDeadline(options.deadlineAt, options.signal, (signal, timeoutMs) =>
      options.checkRootVersions(variants, signal, timeoutMs),
    );
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason ?? error;
    if (options.deadlineAt !== undefined && Date.now() >= options.deadlineAt) {
      return failure(options.submittedUrl, 'execution_time_budget_reached', derivedRoot);
    }
    return failure(
      options.submittedUrl,
      error instanceof Error ? error.message : 'root_version_check_failed',
      derivedRoot,
    );
  }

  if (!resolution.ok) {
    return failure(options.submittedUrl, resolution.stopReason, derivedRoot, resolution.variants);
  }

  let primaryOrigin: string;
  try {
    primaryOrigin = validatePrimaryOrigin(resolution.primaryOrigin, submitted);
  } catch (error) {
    return failure(
      options.submittedUrl,
      error instanceof Error ? error.message : 'primary_origin_invalid',
      derivedRoot,
      resolution.variants,
    );
  }

  const terminalUrl = new URL(primaryOrigin);
  terminalUrl.pathname = submitted.pathname;
  terminalUrl.search = submitted.search;
  terminalUrl.hash = '';

  const normalizedTerminalUrl = terminalUrl.toString();
  const cachedTerminalPage = options.checkpoint?.fetchedPages.find(
    (page) => page.requestedUrl === normalizedTerminalUrl,
  );
  const canReuseCachedTerminal =
    cachedTerminalPage !== undefined &&
    cachedTerminalPage.pageAnalysis != null &&
    cachedTerminalPage.pageFacts != null &&
    cachedTerminalPage.status === 200 &&
    cachedTerminalPage.contentType !== null &&
    (cachedTerminalPage.contentType.toLowerCase().includes('text/html') ||
      cachedTerminalPage.contentType.toLowerCase().includes('application/xhtml+xml')) &&
    isCompatibleProRouteGraphCheckpoint(options.checkpoint, {
      primaryOrigin,
      requestedTerminalUrl: normalizedTerminalUrl,
      terminalUrl: cachedTerminalPage.finalUrl,
    });

  let terminalPage: ProFetchedRoutePage;
  if (canReuseCachedTerminal) {
    terminalPage = cachedTerminalPage;
  } else {
    try {
      terminalPage = await runWithinDeadline(
        options.deadlineAt,
        options.signal,
        (signal, timeoutMs) => options.fetchTerminalPage(normalizedTerminalUrl, signal, timeoutMs),
      );
    } catch (error) {
      if (options.signal?.aborted) throw options.signal.reason ?? error;
      if (options.deadlineAt !== undefined && Date.now() >= options.deadlineAt) {
        return failure(
          options.submittedUrl,
          'execution_time_budget_reached',
          derivedRoot,
          resolution.variants,
        );
      }
      return failure(
        options.submittedUrl,
        error instanceof Error ? error.message : 'terminal_fetch_failed',
        derivedRoot,
        resolution.variants,
      );
    }
  }

  if (
    terminalPage.status !== 200 ||
    !terminalPage.pageFacts ||
    !terminalPage.contentType ||
    !/(?:text\/html|application\/xhtml\+xml)/i.test(terminalPage.contentType)
  ) {
    return failure(
      options.submittedUrl,
      terminalPage.failureReason ??
        (terminalPage.status !== 200
          ? 'terminal_http_' + terminalPage.status
          : 'terminal_not_html'),
      derivedRoot,
      resolution.variants,
    );
  }

  let finalTerminalUrl: URL;
  try {
    finalTerminalUrl = new URL(terminalPage.finalUrl);
  } catch {
    return failure(
      options.submittedUrl,
      'terminal_final_url_invalid',
      derivedRoot,
      resolution.variants,
    );
  }
  if (finalTerminalUrl.origin !== primaryOrigin) {
    return failure(
      options.submittedUrl,
      'terminal_redirect_left_primary_origin',
      derivedRoot,
      resolution.variants,
    );
  }

  return {
    ok: true,
    submittedUrl: options.submittedUrl,
    derivedRoot,
    rootVariants: resolution.variants,
    primaryOrigin,
    normalizedTerminalUrl: terminalUrl.toString(),
    terminalStatus: 200,
    terminalRedirectChain: terminalPage.redirectChain,
    finalTerminalUrl: terminalPage.finalUrl,
    terminalPage,
  };
}

/** Structural type guard for consumers that only need the shared graph gate. */
export function toProPreflightResult(result: ProPreflightExecutionResult): ProPreflightResult {
  if (!result.ok) return result;
  return {
    ok: true,
    primaryOrigin: result.primaryOrigin,
    normalizedTerminalUrl: result.normalizedTerminalUrl,
    terminalStatus: 200,
  };
}
