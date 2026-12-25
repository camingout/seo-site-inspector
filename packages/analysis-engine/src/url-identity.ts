import { normalizeUrl } from '@seo-inspector/crawler';

export interface UrlIdentityPage {
  requestedUrl: string;
  finalUrl: string | null;
  redirectChain: readonly { from: string; to: string; status: number }[];
}

export interface UrlIdentityIndex<TObservedPage extends UrlIdentityPage, TParsedPage extends TObservedPage> {
  normalize(value: string): string | null;
  resolve(value: string, base: string): string | null;
  getObserved(value: string, base?: string): TObservedPage | undefined;
  getParsed(value: string, base?: string): TParsedPage | undefined;
  getFinal(value: string, base?: string): string | undefined;
  identity(value: string, observedPage?: TObservedPage): string;
}

export function normalizeUrlIdentity(value: string): string | null {
  try { return normalizeUrl(value); } catch { return null; }
}

export function resolveUrlIdentity(value: string, base: string): string | null {
  try { return normalizeUrl(new URL(value, base).toString()); } catch { return null; }
}

/**
 * A crawl-scoped identity index. Requested URLs, final URLs and observed
 * redirect hops are aliases; canonical declarations never establish identity.
 */
export function createUrlIdentityIndex<
  TObservedPage extends UrlIdentityPage,
  TParsedPage extends TObservedPage = TObservedPage,
>(
  observedPages: readonly TObservedPage[],
  parsedPages: readonly TParsedPage[] = observedPages as readonly TParsedPage[],
): UrlIdentityIndex<TObservedPage, TParsedPage> {
  const observedByAlias = new Map<string, TObservedPage>();
  const parsedByAlias = new Map<string, TParsedPage>();
  const finalByAlias = new Map<string, string>();
  const aliasesFor = (page: UrlIdentityPage): Set<string> => new Set([
    page.requestedUrl, page.finalUrl ?? page.requestedUrl,
    ...page.redirectChain.flatMap((hop) => [hop.from, hop.to]),
  ]);

  for (const page of observedPages) for (const alias of aliasesFor(page)) {
    const key = normalizeUrlIdentity(alias);
    if (key) observedByAlias.set(key, page);
  }
  for (const page of parsedPages) {
    const finalUrl = page.finalUrl ?? page.requestedUrl;
    const normalizedFinal = normalizeUrlIdentity(finalUrl) ?? finalUrl;
    for (const alias of aliasesFor(page)) {
      const key = normalizeUrlIdentity(alias);
      if (key) { parsedByAlias.set(key, page); finalByAlias.set(key, normalizedFinal); }
    }
  }

  const lookupKey = (value: string, base?: string) =>
    base === undefined ? normalizeUrlIdentity(value) : resolveUrlIdentity(value, base);

  return {
    normalize: normalizeUrlIdentity,
    resolve: resolveUrlIdentity,
    getObserved(value, base) { const key = lookupKey(value, base); return key ? observedByAlias.get(key) : undefined; },
    getParsed(value, base) { const key = lookupKey(value, base); return key ? parsedByAlias.get(key) : undefined; },
    getFinal(value, base) { const key = lookupKey(value, base); return key ? finalByAlias.get(key) : undefined; },
    identity(value, observedPage) {
      const key = normalizeUrlIdentity(value);
      if (!key) return value;
      const observed = observedPage ?? observedByAlias.get(key);
      const finalUrl = observed?.finalUrl ?? finalByAlias.get(key) ?? key;
      return normalizeUrlIdentity(finalUrl) ?? finalUrl;
    },
  };
}
