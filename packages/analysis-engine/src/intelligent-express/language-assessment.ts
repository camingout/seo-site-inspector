import { isWithinCrawlScope, type ParsedPage } from '@seo-inspector/crawler';

export interface IeaLanguagePageInput {
  observationId: string;
  page: ParsedPage;
}

export type IeaLanguageAlternateStatus =
  | 'invalid_language'
  | 'invalid_target'
  | 'out_of_scope'
  | 'x_default'
  | 'target_not_observed'
  | 'target_language_unknown'
  | 'language_mismatch'
  | 'source_language_unknown'
  | 'reciprocal'
  | 'non_reciprocal';

export interface IeaLanguageAlternateAssessment {
  sourceObservationId: string;
  sourceUrl: string;
  language: string;
  targetUrl: string | null;
  targetObserved: boolean;
  targetHtmlLang: string | null;
  status: IeaLanguageAlternateStatus;
}

export type IeaMultilingualEvidenceStatus =
  | 'confirmed'
  | 'declared_only'
  | 'single_language_observed'
  | 'unknown';

export interface IeaLanguageAssessment {
  observedLanguages: string[];
  declaredAlternateLanguages: string[];
  multilingualEvidence: IeaMultilingualEvidenceStatus;
  alternates: IeaLanguageAlternateAssessment[];
  invalidHtmlLangUrls: string[];
  outOfScopePageUrls: string[];
}

function normalizeLanguageTag(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    return Intl.getCanonicalLocales(value.trim())[0] ?? null;
  } catch {
    return null;
  }
}

function normalizeHttpUrl(value: string | null | undefined, baseUrl?: string): string | null {
  if (!value?.trim()) return null;
  try {
    const url = baseUrl ? new URL(value.trim(), baseUrl) : new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

function languageTagsCompatible(left: string, right: string): boolean {
  if (left.toLowerCase() === right.toLowerCase()) return true;
  const leftParts = left.toLowerCase().split('-');
  const rightParts = right.toLowerCase().split('-');
  return leftParts.length === 1 && leftParts[0] === rightParts[0]
    || rightParts.length === 1 && rightParts[0] === leftParts[0];
}

function hasReciprocalAlternate(
  target: ParsedPage,
  sourceUrl: string,
  sourceLanguage: string,
): boolean {
  return target.hreflang.some((alternate) => {
    const language = normalizeLanguageTag(alternate.lang);
    const targetUrl = normalizeHttpUrl(alternate.resolvedUrl, target.sourceUrl)
      ?? normalizeHttpUrl(alternate.href, target.sourceUrl);
    return language !== null
      && language !== 'x-default'
      && languageTagsCompatible(language, sourceLanguage)
      && targetUrl === sourceUrl;
  });
}

/**
 * Assesses language declarations using only the supplied, already-observed page
 * snapshots. Unobserved hreflang targets remain unverified; this function never
 * requests or discovers additional pages.
 */
export function assessIeaLanguages(pages: IeaLanguagePageInput[], scopeStartUrl: string): IeaLanguageAssessment {
  const normalizedScopeStartUrl = normalizeHttpUrl(scopeStartUrl);
  const outOfScopePageUrls: string[] = [];
  const inScopePages = pages.filter((item) => {
    const pageUrl = normalizeHttpUrl(item.page.sourceUrl);
    if (!pageUrl || !normalizedScopeStartUrl) return false;
    if (isWithinCrawlScope(pageUrl, normalizedScopeStartUrl, false, true)) return true;
    outOfScopePageUrls.push(pageUrl);
    return false;
  });
  const orderedPages = [...inScopePages].sort((left, right) =>
    left.page.sourceUrl.localeCompare(right.page.sourceUrl),
  );
  const observedByUrl = new Map<string, IeaLanguagePageInput>();
  const pageLanguages = new Map<string, string | null>();
  const invalidHtmlLangUrls: string[] = [];

  for (const item of orderedPages) {
    const pageUrl = normalizeHttpUrl(item.page.sourceUrl);
    if (!pageUrl) continue;
    observedByUrl.set(pageUrl, item);
    const language = normalizeLanguageTag(item.page.htmlLang);
    pageLanguages.set(pageUrl, language);
    if (item.page.htmlLang?.trim() && !language) invalidHtmlLangUrls.push(pageUrl);
  }

  const observedLanguages = [...new Set(
    [...pageLanguages.values()].filter((language): language is string => language !== null),
  )].sort();

  const alternates: IeaLanguageAlternateAssessment[] = [];
  const declaredLanguages = new Set<string>();

  for (const item of orderedPages) {
    const sourceUrl = normalizeHttpUrl(item.page.sourceUrl);
    if (!sourceUrl) continue;
    const sourceLanguage = pageLanguages.get(sourceUrl) ?? null;

    for (const alternate of item.page.hreflang) {
      const isXDefault = alternate.lang.trim().toLowerCase() === 'x-default';
      const language = isXDefault ? 'x-default' : normalizeLanguageTag(alternate.lang);
      const targetUrl = normalizeHttpUrl(alternate.resolvedUrl, item.page.sourceUrl)
        ?? normalizeHttpUrl(alternate.href, item.page.sourceUrl);
      if (language && language !== 'x-default') declaredLanguages.add(language);

      const targetInScope = targetUrl !== null && isWithinCrawlScope(targetUrl, sourceUrl, false, true);
      const target = targetInScope && targetUrl ? observedByUrl.get(targetUrl) : undefined;
      const targetHtmlLang = targetInScope && targetUrl ? pageLanguages.get(targetUrl) ?? null : null;
      let status: IeaLanguageAlternateStatus;

      if (isXDefault) status = targetUrl ? 'x_default' : 'invalid_target';
      else if (!language) status = 'invalid_language';
      else if (!targetUrl) status = 'invalid_target';
      else if (!targetInScope) status = 'out_of_scope';
      else if (!target) status = 'target_not_observed';
      else if (!languageTagsCompatible(language, targetHtmlLang ?? '')) status = targetHtmlLang
        ? 'language_mismatch'
        : 'target_language_unknown';
      else if (!sourceLanguage) status = 'source_language_unknown';
      else if (hasReciprocalAlternate(target.page, sourceUrl, sourceLanguage)) status = 'reciprocal';
      else status = 'non_reciprocal';

      alternates.push({
        sourceObservationId: item.observationId,
        sourceUrl,
        language: language ?? alternate.lang.trim(),
        targetUrl,
        targetObserved: target !== undefined,
        targetHtmlLang,
        status,
      });
    }
  }

  const observedLanguageFamilies = new Set(observedLanguages.map((language) => language.split('-')[0]?.toLowerCase()));
  const declaredLanguageFamilies = new Set([...declaredLanguages].map((language) => language.split('-')[0]?.toLowerCase()));
  const multilingualEvidence: IeaMultilingualEvidenceStatus = observedLanguageFamilies.size >= 2
    ? 'confirmed'
    : declaredLanguageFamilies.size >= 2
      ? 'declared_only'
      : observedLanguageFamilies.size === 1
        ? 'single_language_observed'
        : 'unknown';

  alternates.sort((left, right) =>
    left.sourceUrl.localeCompare(right.sourceUrl)
    || left.language.localeCompare(right.language)
    || (left.targetUrl ?? '').localeCompare(right.targetUrl ?? ''),
  );

  return {
    observedLanguages,
    declaredAlternateLanguages: [...declaredLanguages].sort(),
    multilingualEvidence,
    alternates,
    invalidHtmlLangUrls: [...new Set(invalidHtmlLangUrls)].sort(),
    outOfScopePageUrls: [...new Set(outOfScopePageUrls)].sort(),
  };
}
