import { normalizeUrl, type CrawledPageResult } from '@seo-inspector/crawler';
import type { CheckResult } from '@seo-inspector/checks-engine';

export interface AnalyzeUrlRelationshipsInput {
  startUrl: string;
  pages: readonly CrawledPageResult[];
  sitemapEntries: readonly { loc: string; sourceSitemap: string }[];
}

interface RedirectObservation {
  requestedUrl: string;
  finalUrl: string;
  chain: Array<{ from: string; to: string; status: number }>;
}

interface RelationshipReference {
  sourceUrl: string;
  signalType: 'canonical' | 'hreflang' | 'sitemap';
  declaredUrl: string;
  language?: string;
}

interface RedirectGroup {
  redirect: RedirectObservation;
  redirectedUrl: string;
  references: RelationshipReference[];
}

function normalized(value: string): string | null {
  try {
    return normalizeUrl(value);
  } catch {
    return null;
  }
}

function resolveUrl(value: string, base: string): string | null {
  try {
    return normalizeUrl(new URL(value, base).toString());
  } catch {
    return null;
  }
}

/**
 * Correlates SEO URL declarations with redirect observations already collected
 * by the crawler. It deliberately does not fetch URLs or infer equivalence
 * from cosmetic path differences: an alias exists only when a redirect was
 * observed for that exact normalized URL.
 */
export function analyzeUrlRelationships(input: AnalyzeUrlRelationshipsInput): CheckResult[] {
  const redirectsByAlias = new Map<string, RedirectObservation>();

  for (const page of input.pages) {
    if (!page.finalUrl || page.redirectChain.length === 0) continue;
    const observation: RedirectObservation = {
      requestedUrl: page.requestedUrl,
      finalUrl: page.finalUrl,
      chain: page.redirectChain.map((hop) => ({ from: hop.from, to: hop.to, status: hop.status })),
    };
    const aliases = new Set<string>([
      page.requestedUrl,
      ...page.redirectChain.flatMap((hop) => [hop.from, hop.to]),
    ]);
    for (const alias of aliases) {
      const key = normalized(alias);
      if (key) redirectsByAlias.set(key, observation);
    }
  }

  const groups = new Map<string, RedirectGroup>();
  const addReference = (
    rawTarget: string,
    reference: RelationshipReference,
    baseUrl: string,
  ) => {
    const target = resolveUrl(rawTarget, baseUrl);
    if (!target) return;
    const redirect = redirectsByAlias.get(target);
    if (!redirect) return;
    const finalKey = normalized(redirect.finalUrl);
    if (!finalKey || finalKey === target) return;

    const rootCauseId = `redirect:${target}->${finalKey}`;
    const group = groups.get(rootCauseId) ?? { redirect, redirectedUrl: target, references: [] };
    const duplicate = group.references.some((item) =>
      item.sourceUrl === reference.sourceUrl &&
      item.signalType === reference.signalType &&
      item.declaredUrl === reference.declaredUrl &&
      item.language === reference.language,
    );
    if (!duplicate) group.references.push(reference);
    groups.set(rootCauseId, group);
  };

  for (const page of input.pages) {
    if (!page.parsed) continue;
    const sourceUrl = page.finalUrl ?? page.requestedUrl;
    const baseUrl = page.finalUrl ?? page.requestedUrl;

    if (page.parsed.canonical) {
      addReference(page.parsed.canonical, {
        sourceUrl,
        signalType: 'canonical',
        declaredUrl: page.parsed.canonical,
      }, baseUrl);
    }

    for (const alternate of page.parsed.hreflang) {
      addReference(alternate.href, {
        sourceUrl,
        signalType: 'hreflang',
        declaredUrl: alternate.href,
        language: alternate.lang,
      }, baseUrl);
    }
  }

  for (const entry of input.sitemapEntries) {
    addReference(entry.loc, {
      sourceUrl: entry.sourceSitemap,
      signalType: 'sitemap',
      declaredUrl: entry.loc,
    }, input.startUrl);
  }

  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([rootCauseId, group]) => {
      const references = group.references.sort((a, b) =>
        a.signalType.localeCompare(b.signalType) || a.sourceUrl.localeCompare(b.sourceUrl),
      );
      const signalTypes = [...new Set(references.map((reference) => reference.signalType))];
      return {
        check: 'seo_relationship_redirected_url',
        category: 'url relationships',
        scope: 'site',
        severity: 'warning',
        status: 'failed',
        url: group.redirectedUrl,
        message: `SEO-сигнали використовують URL, що перенаправляється: ${group.redirectedUrl}`,
        recommendation: 'Замініть URL у canonical, hreflang та sitemap на кінцеву адресу після редиректу. Переконайтеся, що ці SEO-сигнали ведуть безпосередньо на потрібну сторінку без проміжних перенаправлень.',
        evidence: {
          rootCauseId,
          redirectedUrl: group.redirectedUrl,
          requestedUrl: group.redirect.requestedUrl,
          finalUrl: group.redirect.finalUrl,
          redirectChain: group.redirect.chain,
          signalTypes,
          referenceCount: references.length,
          references,
          confidence: 'confirmed',
        },
        ruleVersion: '1.0',
      } satisfies CheckResult;
    });
}
