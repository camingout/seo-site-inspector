export interface LanguageAssessmentCalibrationPage {
  id: string;
  sourceUrl: string;
  htmlLang: string | null;
  hreflang: Array<{
    lang: string;
    href: string;
    resolvedUrl: string;
  }>;
}

export interface LanguageAssessmentCalibrationFixture {
  id: string;
  purpose: string;
  scopeStartUrl: string;
  pages: LanguageAssessmentCalibrationPage[];
  expected: {
    observedLanguages: string[];
    declaredAlternateLanguages: string[];
    multilingualEvidence: 'confirmed' | 'declared_only' | 'single_language_observed' | 'unknown';
    alternateStatuses: string[];
    invalidHtmlLangUrls: string[];
    outOfScopePageUrls: string[];
  };
}

/**
 * Human-reviewed language-assessment scenarios. These describe expected
 * outcomes from stored page snapshots; they do not trigger fetching or
 * influence classifier scoring.
 */
export const languageAssessmentCalibrationFixtures: LanguageAssessmentCalibrationFixture[] = [
  {
    id: 'language-observed-reciprocal-counterparts',
    purpose: 'Observed English and Ukrainian pages declare compatible, reciprocal hreflang alternates.',
    scopeStartUrl: 'https://example.test/',
    pages: [
      {
        id: 'en',
        sourceUrl: 'https://example.test/en/about',
        htmlLang: 'en',
        hreflang: [
          { lang: 'en', href: '/en/about', resolvedUrl: 'https://example.test/en/about' },
          { lang: 'uk', href: '/uk/about', resolvedUrl: 'https://example.test/uk/about' },
        ],
      },
      {
        id: 'uk',
        sourceUrl: 'https://example.test/uk/about',
        htmlLang: 'uk-UA',
        hreflang: [
          { lang: 'uk', href: '/uk/about', resolvedUrl: 'https://example.test/uk/about' },
          { lang: 'en', href: '/en/about', resolvedUrl: 'https://example.test/en/about' },
        ],
      },
    ],
    expected: {
      observedLanguages: ['en', 'uk-UA'],
      declaredAlternateLanguages: ['en', 'uk'],
      multilingualEvidence: 'confirmed',
      alternateStatuses: ['reciprocal', 'reciprocal', 'reciprocal', 'reciprocal'],
      invalidHtmlLangUrls: [],
      outOfScopePageUrls: [],
    },
  },
  {
    id: 'language-declared-unobserved-counterpart',
    purpose: 'An hreflang target absent from the supplied snapshot remains unverified, not broken.',
    scopeStartUrl: 'https://example.test/',
    pages: [{
      id: 'en',
      sourceUrl: 'https://example.test/en/about',
      htmlLang: 'en',
      hreflang: [
        { lang: 'en', href: '/en/about', resolvedUrl: 'https://example.test/en/about' },
        { lang: 'uk', href: '/uk/about', resolvedUrl: 'https://example.test/uk/about' },
      ],
    }],
    expected: {
      observedLanguages: ['en'],
      declaredAlternateLanguages: ['en', 'uk'],
      multilingualEvidence: 'declared_only',
      alternateStatuses: ['reciprocal', 'target_not_observed'],
      invalidHtmlLangUrls: [],
      outOfScopePageUrls: [],
    },
  },
  {
    id: 'language-observed-non-reciprocal-counterpart',
    purpose: 'A compatible observed target without a return alternate is non-reciprocal.',
    scopeStartUrl: 'https://example.test/',
    pages: [
      {
        id: 'en',
        sourceUrl: 'https://example.test/en/about',
        htmlLang: 'en',
        hreflang: [{ lang: 'uk', href: '/uk/about', resolvedUrl: 'https://example.test/uk/about' }],
      },
      {
        id: 'uk',
        sourceUrl: 'https://example.test/uk/about',
        htmlLang: 'uk',
        hreflang: [],
      },
    ],
    expected: {
      observedLanguages: ['en', 'uk'],
      declaredAlternateLanguages: ['uk'],
      multilingualEvidence: 'confirmed',
      alternateStatuses: ['non_reciprocal'],
      invalidHtmlLangUrls: [],
      outOfScopePageUrls: [],
    },
  },
  {
    id: 'language-observed-target-mismatch',
    purpose: 'An observed target whose html lang conflicts with the declared alternate language is a mismatch.',
    scopeStartUrl: 'https://example.test/',
    pages: [
      {
        id: 'en',
        sourceUrl: 'https://example.test/en/about',
        htmlLang: 'en',
        hreflang: [{ lang: 'uk', href: '/uk/about', resolvedUrl: 'https://example.test/uk/about' }],
      },
      {
        id: 'ru',
        sourceUrl: 'https://example.test/uk/about',
        htmlLang: 'ru',
        hreflang: [],
      },
    ],
    expected: {
      observedLanguages: ['en', 'ru'],
      declaredAlternateLanguages: ['uk'],
      multilingualEvidence: 'confirmed',
      alternateStatuses: ['language_mismatch'],
      invalidHtmlLangUrls: [],
      outOfScopePageUrls: [],
    },
  },
  {
    id: 'language-invalid-html-lang-and-hreflang',
    purpose: 'Invalid html lang and hreflang values are reported; x-default is not a language.',
    scopeStartUrl: 'https://example.test/',
    pages: [{
      id: 'invalid',
      sourceUrl: 'https://example.test/page',
      htmlLang: 'not_a_valid_tag_!',
      hreflang: [
        { lang: 'x-default', href: '/global', resolvedUrl: 'https://example.test/global' },
        { lang: 'not_a_valid_tag_!', href: '/invalid', resolvedUrl: 'https://example.test/invalid' },
      ],
    }],
    expected: {
      observedLanguages: [],
      declaredAlternateLanguages: [],
      multilingualEvidence: 'unknown',
      alternateStatuses: ['invalid_language', 'x_default'],
      invalidHtmlLangUrls: ['https://example.test/page'],
      outOfScopePageUrls: [],
    },
  },
  {
    id: 'language-out-of-scope-alternate',
    purpose: 'An alternate on an arbitrary subdomain is out of scope and is not counted as observed language evidence.',
    scopeStartUrl: 'https://example.test/',
    pages: [{
      id: 'en',
      sourceUrl: 'https://example.test/en/about',
      htmlLang: 'en',
      hreflang: [{
        lang: 'uk',
        href: 'https://shop.example.test/uk/about',
        resolvedUrl: 'https://shop.example.test/uk/about',
      }],
    }],
    expected: {
      observedLanguages: ['en'],
      declaredAlternateLanguages: [],
      multilingualEvidence: 'single_language_observed',
      alternateStatuses: ['out_of_scope'],
      invalidHtmlLangUrls: [],
      outOfScopePageUrls: [],
    },
  },
  {
    id: 'language-regional-variants-single-family',
    purpose: 'Regional variants of English do not count as two distinct language families.',
    scopeStartUrl: 'https://example.test/',
    pages: [
      { id: 'en', sourceUrl: 'https://example.test/en/', htmlLang: 'en', hreflang: [] },
      { id: 'us', sourceUrl: 'https://example.test/en-us/', htmlLang: 'en-US', hreflang: [] },
    ],
    expected: {
      observedLanguages: ['en', 'en-US'],
      declaredAlternateLanguages: [],
      multilingualEvidence: 'single_language_observed',
      alternateStatuses: [],
      invalidHtmlLangUrls: [],
      outOfScopePageUrls: [],
    },
  },
];
