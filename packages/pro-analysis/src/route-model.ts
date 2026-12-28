import { isWithinCrawlScope, normalizeUrl, type ParsedPage } from '@seo-inspector/crawler';
import type {
  ProBreadcrumbFact,
  ProDeclaredBreadcrumb,
  ProPageFacts,
  ProRouteCandidate,
  ProRouteEvidence,
  ProRouteModel,
} from './types.js';

function safeNormalize(value: string): string | null {
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password) return null;
    return normalizeUrl(parsed.toString());
  } catch {
    return null;
  }
}

/**
 * Derives URL-path ancestors as hypotheses. The last path segment is treated as
 * the terminal resource; query parameters are deliberately not interpreted as
 * directory structure (for example, index.php?route=product/product).
 */
export function deriveUrlHierarchyCandidates(terminalUrl: string): string[] {
  const normalizedTerminal = safeNormalize(terminalUrl);
  if (!normalizedTerminal) return [];
  const parsed = new URL(normalizedTerminal);

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length === 0) return [];

  const parentSegments = segments.slice(0, -1);
  const candidates: string[] = [];
  const preserveTrailingSlash = parsed.pathname.endsWith('/');
  for (let depth = parentSegments.length; depth >= 0; depth -= 1) {
    const parent = new URL(parsed.origin);
    parent.pathname =
      depth === 0
        ? '/'
        : '/' + parentSegments.slice(0, depth).join('/') + (preserveTrailingSlash ? '/' : '');
    parent.search = '';
    parent.hash = '';
    const normalized = safeNormalize(parent.toString());
    if (
      normalized &&
      normalized !== safeNormalize(terminalUrl) &&
      !candidates.includes(normalized)
    ) {
      candidates.push(normalized);
    }
  }
  return candidates;
}

function normalizeBreadcrumbs(
  facts: readonly ProBreadcrumbFact[],
  terminalUrl: string,
): ProDeclaredBreadcrumb[] {
  const byUrl = new Map<string, ProDeclaredBreadcrumb>();
  facts.forEach((fact, index) => {
    const url = safeNormalize(fact.targetUrl);
    if (!url || url === terminalUrl || !isWithinCrawlScope(url, terminalUrl)) return;

    const position =
      Number.isFinite(fact.position) && fact.position !== null && fact.position > 0
        ? Math.floor(fact.position)
        : index + 1;
    const candidate: ProDeclaredBreadcrumb = {
      url,
      position,
      label: fact.label?.trim() || null,
      source: fact.source ?? 'unknown',
      ...(fact.confidence !== undefined ? { confidence: fact.confidence } : {}),
    };
    const previous = byUrl.get(url);
    if (!previous || candidate.position < previous.position) byUrl.set(url, candidate);
  });

  return [...byUrl.values()].sort(
    (a, b) => a.position - b.position || a.url.localeCompare(b.url),
  );
}

function addEvidence(
  candidates: Map<string, ProRouteCandidate>,
  url: string,
  relation: ProRouteCandidate['relation'],
  evidence: ProRouteEvidence,
): void {
  const key = relation + ':' + url;
  const existing = candidates.get(key);
  if (existing) {
    existing.evidence.push(evidence);
    return;
  }
  candidates.set(key, { url, relation, evidence: [evidence] });
}

/**
 * Builds the first-stage Pro route model from one parsed terminal page.
 *
 * Breadcrumbs describe the declared route. URL path ancestors are kept as
 * independent candidates and never silently fill a missing breadcrumb chain.
 */
export function buildProRouteModel(input: {
  terminalUrl: string;
  terminalPage: ProPageFacts;
}): ProRouteModel {
  const terminalUrl = safeNormalize(input.terminalUrl);
  if (!terminalUrl) throw new TypeError('terminalUrl must be an HTTP(S) URL without credentials');
  const pageUrl = safeNormalize(input.terminalPage.sourceUrl) ?? terminalUrl;
  const breadcrumbFacts = input.terminalPage.breadcrumbs ?? [];
  const declaredRoute = normalizeBreadcrumbs(breadcrumbFacts, pageUrl);
  const urlHierarchyCandidates = deriveUrlHierarchyCandidates(pageUrl);
  const candidates = new Map<string, ProRouteCandidate>();

  for (const breadcrumb of declaredRoute) {
    addEvidence(candidates, breadcrumb.url, 'parent_page', {
      source: 'breadcrumb',
      verification: 'declared',
      ...(breadcrumb.confidence !== undefined ? { confidence: breadcrumb.confidence } : {}),
      position: breadcrumb.position,
      label: breadcrumb.label,
    });
  }

  for (const [index, url] of urlHierarchyCandidates.entries()) {
    addEvidence(candidates, url, 'parent_page', {
      source: 'url_path',
      verification: 'candidate',
      position: index + 1,
    });
  }

  const terminalLanguageAlternates: ProRouteModel['terminalLanguageAlternates'] = [];
  for (const alternate of input.terminalPage.hreflang ?? []) {
    if (!alternate.resolvedUrl) continue;
    const url = safeNormalize(alternate.resolvedUrl);
    // hreflang is an explicit cross-language declaration and may legitimately
    // point to another registrable domain. Safe fetching validates each target
    // independently; breadcrumb parents remain restricted to this site.
    if (!url || url === pageUrl) continue;
    if (
      !terminalLanguageAlternates.some(
        (item) => item.url === url && item.lang === alternate.lang,
      )
    ) {
      terminalLanguageAlternates.push({ lang: alternate.lang.trim(), url });
    }
    addEvidence(candidates, url, 'language_alternate', {
      source: 'hreflang',
      verification: 'declared',
      language: alternate.lang.trim(),
    });
  }

  return {
    terminalUrl: pageUrl,
    requestedTerminalUrl: terminalUrl,
    breadcrumbStatus:
      declaredRoute.length === 0
        ? 'not_found'
        : declaredRoute.some((item) => new URL(item.url).pathname === '/')
          ? 'found'
          : 'partial',
    declaredRoute,
    urlHierarchyCandidates,
    candidates: [...candidates.values()],
    terminalLanguageAlternates,
  };
}

/** Adapts the crawler's parsed page facts to the Pro route model without re-parsing HTML. */
export function toProPageFacts(page: ParsedPage): ProPageFacts {
  return {
    sourceUrl: page.sourceUrl,
    title: page.title,
    canonical: page.canonical,
    htmlLang: page.htmlLang,
    metaRobots: page.metaRobots,
    metadataTraversalComplete: !page.semanticStructure.metadataTraversalTruncated,
    links: page.links.map((link) => ({
      href: link.href,
      resolvedUrl: link.resolvedUrl,
      text: link.text,
      isInternal: link.isInternal,
    })),
    breadcrumbs: page.structuredDataRelationships
      .filter((relationship) => relationship.kind === 'breadcrumb')
      .map((relationship) => ({
        targetUrl: relationship.targetUrl,
        position: relationship.position,
        label: relationship.label,
        source: relationship.source ?? 'json_ld',
        confidence: relationship.confidence,
      })),
    hreflang: page.hreflang.map((alternate) => ({
      lang: alternate.lang,
      href: alternate.href,
      resolvedUrl: alternate.resolvedUrl,
    })),
  };
}
