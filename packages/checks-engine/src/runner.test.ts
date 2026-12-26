import { describe, expect, it } from 'vitest';
import { CHECK_REGISTRY, getCheck, listChecks, runPageChecks, type CheckContext } from './index.js';

const context: CheckContext = {
  url: 'https://example.com/',
  page: {
    title: null,
    metaDescription: null,
    canonical: null,
    metaRobots: null,
    hreflang: [],
    headings: [],
    images: [{ alt: null, hasAlt: false }, { alt: '', hasAlt: true }],
    semanticStructure: {
      elementCounts: { main: 1, section: 1 },
      landmarkCounts: { main: 1 },
      nestingIssues: [],
      sectionsWithoutHeading: 0,
      articlesWithoutHeading: 0,
    },
    diagnostics: {
      duplicateTitleElements: 0,
      duplicateMetaDescriptions: 0,
      duplicateCanonicals: 0,
      duplicateH1: 0,
      duplicateIds: 0,
    },
  },
};

describe('Checks Engine registry and runner', () => {
  it('exposes unique check definitions with required metadata', () => {
    const checks = listChecks();
    expect(checks.length).toBeGreaterThan(0);
    expect(new Set(checks.map((check) => check.id)).size).toBe(checks.length);
    for (const check of checks) {
      expect(check.id).toBeTruthy();
      expect(check.name).toBeTruthy();
      expect(check.version).toBeTruthy();
      expect(typeof check.run).toBe('function');
    }
    expect(CHECK_REGISTRY).toBe(checks);
    expect(getCheck('missing_title')?.severity).toBe('error');
    expect(getCheck('unknown_check')).toBeUndefined();
  });

  it('reports missing metadata, H1 and canonical with actionable results', () => {
    const results = runPageChecks(context);
    expect(results).toHaveLength(CHECK_REGISTRY.length);
    expect(results.find((item) => item.check === 'missing_title')).toMatchObject({
      status: 'failed', severity: 'error', message: 'Відсутній Title',
    });
    expect(results.find((item) => item.check === 'missing_meta_description')?.status).toBe('failed');
    expect(results.find((item) => item.check === 'missing_h1')?.status).toBe('failed');
    expect(results.find((item) => item.check === 'missing_canonical')?.status).toBe('failed');
  });

  it('provides advisory quality checks for title and meta description', () => {
    const good = runPageChecks({
      ...context,
      page: {
        ...context.page,
        title: 'Мотошкола у Києві — навчання',
        metaDescription: 'Практичне навчання їзди на мотоциклі у Києві з досвідченими інструкторами.',
        headings: [{ level: 1, text: 'Навчання їзди на мотоциклі у Києві' }],
        canonical: 'https://example.com/',
      },
    });
    expect(good.find((item) => item.check === 'title_quality')?.status).toBe('passed');
    expect(good.find((item) => item.check === 'meta_description_quality')?.status).toBe('passed');
    expect(good.find((item) => item.check === 'missing_title')?.message).toBe('Title наявний');
    expect(good.find((item) => item.check === 'missing_meta_description')?.message).toBe('Meta description наявний');
    expect(good.find((item) => item.check === 'missing_h1')?.message).toBe('H1 наявний');
    expect(good.find((item) => item.check === 'missing_canonical')?.message).toBe('Canonical наявний');

    const poor = runPageChecks({
      ...context,
      page: { ...context.page, title: 'Головна', metaDescription: 'Welcome' },
    });
    expect(poor.find((item) => item.check === 'title_quality')).toMatchObject({
      status: 'failed', severity: 'recommendation',
      evidence: { reasons: ['unusually_short', 'generic_label'] },
    });
    expect(poor.find((item) => item.check === 'meta_description_quality')).toMatchObject({
      status: 'failed', severity: 'recommendation',
      evidence: { reasons: ['unusually_short', 'generic_label'] },
    });
  });

  it('does not penalize absent metadata twice and respects incomplete head extraction', () => {
    const absent = runPageChecks(context);
    expect(absent.find((item) => item.check === 'title_quality')?.status).toBe('skipped');
    expect(absent.find((item) => item.check === 'meta_description_quality')?.status).toBe('skipped');

    const truncated = runPageChecks({
      ...context,
      page: { ...context.page, diagnostics: { ...context.page.diagnostics, metadataTraversalTruncated: true } },
    });
    expect(truncated.find((item) => item.check === 'title_quality')?.status).toBe('insufficient_data');
    expect(truncated.find((item) => item.check === 'meta_description_quality')?.status).toBe('insufficient_data');
  });

  it('reports duplicate metadata and canonical declarations from parser diagnostics', () => {
    const duplicateContext: CheckContext = {
      ...context,
      page: {
        ...context.page,
        metaDescription: 'First description',
        canonical: 'https://example.com/first',
        diagnostics: {
          ...context.page.diagnostics,
          duplicateMetaDescriptions: 2,
          duplicateCanonicals: 1,
        },
      },
    };
    const results = runPageChecks(duplicateContext);
    expect(results.find((item) => item.check === 'duplicate_meta_description')).toMatchObject({
      status: 'failed',
      severity: 'warning',
      evidence: { duplicateCount: 2 },
    });
    expect(results.find((item) => item.check === 'duplicate_canonical')).toMatchObject({
      status: 'failed',
      severity: 'warning',
      evidence: { duplicateCount: 1 },
    });
  });

  it('passes duplicate declaration checks when parser diagnostics are clear', () => {
    const results = runPageChecks(context);
    expect(results.find((item) => item.check === 'duplicate_meta_description')?.status).toBe('passed');
    expect(results.find((item) => item.check === 'duplicate_canonical')?.status).toBe('passed');
  });

  it('reports incomplete HTML extraction when parser diagnostics indicate truncation or parse errors', () => {
    const result = runPageChecks({
      ...context,
      page: {
        ...context.page,
        diagnostics: {
          ...context.page.diagnostics,
          htmlParseErrorCount: 2,
          traversalTruncated: true,
          metadataTraversalTruncated: false,
          textExtractionTruncated: false,
        },
      },
    }).find((item) => item.check === 'html_extraction_incomplete');

    expect(result).toMatchObject({
      status: 'failed',
      severity: 'warning',
      evidence: { parseErrorCount: 2, traversalTruncated: true, metadataTraversalTruncated: false, textExtractionTruncated: false },
    });
  });

  it('marks HTML extraction incomplete when only head metadata traversal is truncated', () => {
    const result = runPageChecks({
      ...context,
      page: {
        ...context.page,
        diagnostics: {
          ...context.page.diagnostics,
          traversalTruncated: false,
          metadataTraversalTruncated: true,
          textExtractionTruncated: false,
        },
      },
    }).find((item) => item.check === 'html_extraction_incomplete');

    expect(result).toMatchObject({
      status: 'failed',
      evidence: {
        traversalTruncated: false,
        metadataTraversalTruncated: true,
        textExtractionTruncated: false,
      },
    });
  });

  it('does not let body text truncation make a fully inspected title appear inconclusive', () => {
    const results = runPageChecks({
      ...context,
      page: {
        ...context.page,
        diagnostics: {
          ...context.page.diagnostics,
          traversalTruncated: false,
          metadataTraversalTruncated: false,
          textExtractionTruncated: true,
        },
      },
    });

    expect(results.find((item) => item.check === 'missing_title')).toMatchObject({
      status: 'failed',
      message: 'Відсутній Title',
    });
  });

  it('treats empty alt as intentional and reports only missing attributes', () => {
    const result = runPageChecks(context).find((item) => item.check === 'images_missing_alt');
    expect(result).toMatchObject({ status: 'failed', evidence: { missingAltCount: 1, totalImages: 2 } });
  });

  it('uses the parser H1 duplicate diagnostic as the authoritative signal', () => {
    const result = runPageChecks({
      ...context,
      page: {
        ...context.page,
        headings: [{ level: 1, text: 'Main heading' }],
        diagnostics: { ...context.page.diagnostics, duplicateH1: 1 },
      },
    }).find((item) => item.check === 'multiple_h1');

    expect(result).toMatchObject({
      status: 'failed',
      message: 'На сторінці декілька заголовків H1',
      evidence: { h1Count: 1, duplicateCount: 1, headings: ['Main heading'] },
    });

    const noDuplicates = runPageChecks(context).find((item) => item.check === 'multiple_h1');
    expect(noDuplicates?.message).toBe('Знайдено один або жодного заголовка H1');
  });

  it('does not pass absence and duplicate checks when DOM traversal was truncated', () => {
    const truncatedContext: CheckContext = {
      ...context,
      page: {
        ...context.page,
        diagnostics: {
          ...context.page.diagnostics,
          traversalTruncated: true,
          metadataTraversalTruncated: true,
          textExtractionTruncated: true,
        },
      },
    };
    const results = runPageChecks(truncatedContext);
    for (const check of [
      'missing_title',
      'missing_meta_description',
      'missing_h1',
      'multiple_h1',
      'missing_canonical',
      'duplicate_title',
      'duplicate_meta_description',
      'duplicate_canonical',
    ]) {
      expect(results.find((item) => item.check === check)?.status).toBe('insufficient_data');
    }
    expect(results.find((item) => item.check === 'images_missing_alt')?.status).toBe('failed');
    expect(results.find((item) => item.check === 'html_extraction_incomplete')?.status).toBe('failed');
  });


  it('keeps head metadata checks conclusive when only body traversal is truncated', () => {
    const bodyTruncatedContext: CheckContext = {
      ...context,
      page: {
        ...context.page,
        diagnostics: {
          ...context.page.diagnostics,
          traversalTruncated: true,
          metadataTraversalTruncated: false,
          textExtractionTruncated: false,
        },
      },
    };
    const results = runPageChecks(bodyTruncatedContext);
    for (const check of [
      'missing_title',
      'missing_meta_description',
      'missing_canonical',
    ]) {
      expect(results.find((item) => item.check === check)?.status).toBe('failed');
    }
    for (const check of [
      'duplicate_title',
      'duplicate_meta_description',
      'duplicate_canonical',
    ]) {
      expect(results.find((item) => item.check === check)?.status).toBe('passed');
    }
    expect(results.find((item) => item.check === 'missing_h1')?.status).toBe('insufficient_data');
    expect(results.find((item) => item.check === 'multiple_h1')?.status).toBe('insufficient_data');
  });

  it('keeps positively detected issues failed even when DOM traversal was truncated', () => {
    const truncatedContext: CheckContext = {
      ...context,
      page: {
        ...context.page,
        title: null,
        diagnostics: {
          ...context.page.diagnostics,
          duplicateH1: 1,
          traversalTruncated: true,
        },
      },
    };
    const results = runPageChecks(truncatedContext);
    expect(results.find((item) => item.check === 'multiple_h1')?.status).toBe('failed');
  });

  it('accepts question-form H1 text and flags generic, very short, or very long headings', () => {
    const question = runPageChecks({
      ...context,
      page: { ...context.page, headings: [{ level: 1, text: 'Як вибрати мотошколу в Києві?' }] },
    }).find((item) => item.check === 'h1_quality');
    expect(question?.status).toBe('passed');

    const generic = runPageChecks({
      ...context,
      page: { ...context.page, headings: [{ level: 1, text: 'Головна сторінка' }] },
    }).find((item) => item.check === 'h1_quality');
    expect(generic).toMatchObject({ status: 'failed', severity: 'recommendation', evidence: { assessments: [{ reasons: ['generic_label'] }] } });

    const spacedGeneric = runPageChecks({
      ...context,
      page: { ...context.page, headings: [{ level: 1, text: '  ГОЛОВНА   сторінка  ' }] },
    }).find((item) => item.check === 'h1_quality');
    expect(spacedGeneric).toMatchObject({ status: 'failed', evidence: { assessments: [{ reasons: ['generic_label'] }] } });

    const short = runPageChecks({
      ...context,
      page: { ...context.page, headings: [{ level: 1, text: 'A' }] },
    }).find((item) => item.check === 'h1_quality');
    expect(short).toMatchObject({ status: 'failed', evidence: { assessments: [{ reasons: ['very_short'] }] } });

    const long = runPageChecks({
      ...context,
      page: { ...context.page, headings: [{ level: 1, text: 'x'.repeat(121) }] },
    }).find((item) => item.check === 'h1_quality');
    expect(long).toMatchObject({ status: 'failed', evidence: { assessments: [{ reasons: ['very_long'] }] } });
  });

  it('skips H1 quality when H1 is absent and reports insufficient data when traversal is truncated', () => {
    const absent = runPageChecks(context).find((item) => item.check === 'h1_quality');
    expect(absent).toMatchObject({ status: 'skipped', severity: 'recommendation' });

    const truncated = runPageChecks({
      ...context,
      page: { ...context.page, diagnostics: { ...context.page.diagnostics, traversalTruncated: true } },
    }).find((item) => item.check === 'h1_quality');
    expect(truncated).toMatchObject({ status: 'insufficient_data', severity: 'recommendation' });
  });

  it('detects skipped heading levels, an outline that starts below H1, and empty headings', () => {
    const result = runPageChecks({
      ...context,
      page: {
        ...context.page,
        headings: [
          { level: 2, text: 'Section' },
          { level: 1, text: 'Main title' },
          { level: 3, text: 'Skipped level' },
          { level: 2, text: '' },
        ],
      },
    }).find((item) => item.check === 'heading_hierarchy');
    expect(result).toMatchObject({
      status: 'failed',
      recommendation: 'Для кожного зазначеного переходу додайте пропущений рівень або змініть рівень наступного заголовка, якщо він має бути безпосереднім підрозділом попереднього. Почніть основну ієрархію змістовним H1. Заповніть порожні заголовки змістовним текстом або замініть їх відповідним не-заголовковим елементом.',
      evidence: {
        startsBelowH1: true,
        emptyHeadingIndexes: [3],
        levelJumps: [{ from: 1, to: 3, previous: 'Main title', current: 'Skipped level' }],
      },
    });
  });

  it('does not duplicate the missing H1 finding as a hierarchy violation', () => {
    const results = runPageChecks({
      ...context,
      page: { ...context.page, headings: [
        { level: 2, text: 'Section' },
        { level: 3, text: 'Subsection' },
      ] },
    });
    expect(results.find((item) => item.check === 'missing_h1')?.status).toBe('failed');
    expect(results.find((item) => item.check === 'heading_hierarchy')).toMatchObject({
      status: 'passed',
      evidence: { startsBelowH1: false, levelJumps: [], emptyHeadingIndexes: [] },
    });
  });

  it('passes a consistent heading outline and marks truncated hierarchy data inconclusive', () => {
    const good = runPageChecks({
      ...context,
      page: { ...context.page, headings: [
        { level: 1, text: 'Home' }, { level: 2, text: 'About' },
        { level: 3, text: 'Team' }, { level: 2, text: 'Services' },
      ] },
    }).find((item) => item.check === 'heading_hierarchy');
    expect(good?.status).toBe('passed');

    const truncated = runPageChecks({
      ...context,
      page: {
        ...context.page,
        headings: [{ level: 1, text: 'Home' }],
        diagnostics: { ...context.page.diagnostics, traversalTruncated: true },
      },
    }).find((item) => item.check === 'heading_hierarchy');
    expect(truncated?.status).toBe('insufficient_data');
  });

  it('requires one main landmark and detects nested main elements', () => {
    const missing = runPageChecks({
      ...context,
      page: { ...context.page, semanticStructure: {
        elementCounts: { section: 1 }, landmarkCounts: {}, nestingIssues: [],
      } },
    }).find((item) => item.check === 'missing_main_landmark');
    expect(missing).toMatchObject({ status: 'failed', severity: 'recommendation', evidence: { mainCount: 0 } });

    const nested = runPageChecks({
      ...context,
      page: { ...context.page, semanticStructure: {
        elementCounts: { main: 2 }, landmarkCounts: { main: 2 },
        nestingIssues: [{ code: 'nested-main', element: 'main', ancestor: 'main' }],
      } },
    }).find((item) => item.check === 'semantic_structure');
    expect(nested).toMatchObject({ status: 'failed', evidence: { mainCount: 2, nestedMainCount: 1 } });
  });

  it('flags main landmarks nested inside prohibited semantic containers', () => {
    const result = runPageChecks({
      ...context,
      page: { ...context.page, semanticStructure: {
        elementCounts: { main: 1, article: 1 },
        landmarkCounts: { main: 1 },
        nestingIssues: [{ code: 'main-inside-article', element: 'main', ancestor: 'article' }],
      } },
    }).find((item) => item.check === 'semantic_structure');

    expect(result).toMatchObject({
      status: 'failed',
      severity: 'warning',
      evidence: {
        mainCount: 1,
        mainPlacementIssueCount: 1,
        mainPlacementIssues: [{ code: 'main-inside-article', element: 'main', ancestor: 'article' }],
      },
    });
  });

  it('recommends headings or accessible names for semantic sections', () => {
    const result = runPageChecks({
      ...context,
      page: {
        ...context.page,
        semanticStructure: {
          elementCounts: { section: 3 },
          landmarkCounts: {},
          nestingIssues: [],
          sectionsWithoutHeading: 2,
        },
      },
    }).find((item) => item.check === 'semantic_section_headings');

    expect(result).toMatchObject({
      status: 'failed',
      severity: 'recommendation',
      evidence: { sectionsWithoutHeading: 2, sectionCount: 3 },
    });
  });

  it('recommends headings or accessible names for semantic articles', () => {
    const result = runPageChecks({
      ...context,
      page: {
        ...context.page,
        semanticStructure: {
          elementCounts: { article: 3 },
          landmarkCounts: {},
          nestingIssues: [],
          articlesWithoutHeading: 2,
        },
      },
    }).find((item) => item.check === 'semantic_article_headings');

    expect(result).toMatchObject({
      status: 'failed',
      severity: 'recommendation',
      evidence: { articlesWithoutHeading: 2, articleCount: 3 },
    });
  });

  it('skips semantic article heading checks when the page has no article elements', () => {
    const result = runPageChecks({
      ...context,
      page: {
        ...context.page,
        semanticStructure: {
          elementCounts: { main: 1 },
          landmarkCounts: { main: 1 },
          nestingIssues: [],
          articlesWithoutHeading: 0,
        },
      },
    }).find((item) => item.check === 'semantic_article_headings');

    expect(result).toMatchObject({ status: 'skipped', severity: 'recommendation' });
  });

  it('passes a confirmed main landmark even when unrelated DOM traversal is truncated', () => {
    const result = runPageChecks({
      ...context,
      page: {
        ...context.page,
        semanticStructure: {
          elementCounts: { main: 1 },
          landmarkCounts: { main: 1 },
          nestingIssues: [],
        },
        diagnostics: { ...context.page.diagnostics, traversalTruncated: true },
      },
    }).find((item) => item.check === 'missing_main_landmark');

    expect(result).toMatchObject({
      status: 'passed',
      severity: 'recommendation',
      evidence: { mainCount: 1 },
    });
  });

  it('marks missing semantic landmarks inconclusive when DOM traversal is truncated', () => {
    const result = runPageChecks({
      ...context,
      page: {
        ...context.page,
        semanticStructure: { elementCounts: {}, landmarkCounts: {}, nestingIssues: [] },
        diagnostics: { ...context.page.diagnostics, traversalTruncated: true },
      },
    }).find((item) => item.check === 'semantic_structure');
    expect(result?.status).toBe('insufficient_data');
  });

  it('supports explicit enable and disable filters', () => {
    expect(runPageChecks(context, { enabledChecks: ['missing_title', 'missing_h1'] })).toHaveLength(2);
    expect(runPageChecks(context, { disabledChecks: ['missing_title'] }).some((item) => item.check === 'missing_title')).toBe(false);
  });

  it('returns passing results when page facts satisfy checks', () => {
    const complete: CheckContext = {
      ...context,
      page: {
        ...context.page,
        title: 'Example page with a descriptive title',
        metaDescription: 'A sufficiently descriptive page summary for the SEO quality heuristic test.',
        canonical: 'https://example.com/',
        htmlLang: 'en',
        headings: [{ level: 1, text: 'Example' }],
        hreflang: [{ lang: 'en', href: 'https://example.com/', resolvedUrl: 'https://example.com/' }],
        images: [{ alt: 'Example image', hasAlt: true }],
        semanticStructure: {
          elementCounts: {
            ...(context.page.semanticStructure?.elementCounts ?? {}),
            article: 1,
          },
          landmarkCounts: context.page.semanticStructure?.landmarkCounts ?? {},
          nestingIssues: context.page.semanticStructure?.nestingIssues ?? [],
          sectionsWithoutHeading: context.page.semanticStructure?.sectionsWithoutHeading ?? 0,
          articlesWithoutHeading: 0,
        },
      },
    };
    expect(runPageChecks(complete).every((item) => item.status === 'passed')).toBe(true);
  });
  it('reports duplicate IDs and treats missing diagnostics as incomplete data', () => {
    const duplicate = runPageChecks({
      ...context,
      page: { ...context.page, diagnostics: {
        ...context.page.diagnostics,
        duplicateIds: 2,
        duplicateIdSamples: [{ id: 'content', count: 3 }, { id: 'menu', count: 2 }],
      } },
    });
    expect(duplicate.find((item) => item.check === 'duplicate_ids')).toMatchObject({
      status: 'failed',
      severity: 'warning',
      evidence: { duplicateIdCount: 2, duplicateIds: [{ id: 'content', count: 3 }, { id: 'menu', count: 2 }] },
    });

    const incomplete = runPageChecks({
      ...context,
      page: {
        ...context.page,
        diagnostics: {
          duplicateTitleElements: context.page.diagnostics.duplicateTitleElements,
          duplicateMetaDescriptions: context.page.diagnostics.duplicateMetaDescriptions,
          duplicateCanonicals: context.page.diagnostics.duplicateCanonicals,
          duplicateH1: context.page.diagnostics.duplicateH1,
          traversalTruncated: true,
        },
      },
    });
    expect(incomplete.find((item) => item.check === 'duplicate_ids')).toMatchObject({
      status: 'insufficient_data',
      evidence: { duplicateIdCount: null },
    });
  });



  it('validates hreflang self-reference, duplicate languages, and resolved targets', () => {
    const consistent = runPageChecks({
      ...context,
      page: {
        ...context.page,
        hreflang: [
          { lang: 'uk', href: 'https://example.com/', resolvedUrl: 'https://example.com/' },
          { lang: 'ru', href: 'https://example.com/ru/', resolvedUrl: 'https://example.com/ru/' },
          { lang: 'x-default', href: 'https://example.com/', resolvedUrl: 'https://example.com/' },
        ],
      },
    }).find((item) => item.check === 'hreflang_consistency');
    expect(consistent).toMatchObject({
      status: 'passed',
      severity: 'warning',
      evidence: { declarationCount: 3, hasSelfReference: true, missingSelfReference: false, crossPageReciprocityChecked: false },
    });

    const inconsistent = runPageChecks({
      ...context,
      page: {
        ...context.page,
        hreflang: [
          { lang: 'uk', href: 'https://example.com/uk/', resolvedUrl: 'https://example.com/uk/' },
          { lang: 'UK', href: 'https://example.com/uk-2/', resolvedUrl: 'https://example.com/uk-2/' },
          { lang: 'ru', href: 'not a valid url', resolvedUrl: null },
        ],
      },
    }).find((item) => item.check === 'hreflang_consistency');
    expect(inconsistent).toMatchObject({
      status: 'failed',
      evidence: {
        hasSelfReference: false,
        missingSelfReference: true,
        invalidTargets: [{ lang: 'ru', href: 'not a valid url' }],
        duplicateLanguages: [{ lang: 'uk', count: 2 }],
      },
    });
  });

  it('reports when HTML lang differs from its hreflang self-reference', () => {
    const result = runPageChecks({
      ...context, url: 'https://example.com/en/download',
      page: { ...context.page, htmlLang: 'uk', hreflang: [
        { lang: 'uk', href: 'https://example.com/download', resolvedUrl: 'https://example.com/download' },
        { lang: 'en', href: 'https://example.com/en/download', resolvedUrl: 'https://example.com/en/download' },
      ] },
    }).find((item) => item.check === 'html_lang_consistency');
    expect(result).toMatchObject({ status: 'failed',
      message: 'Мова HTML lang="uk" не відповідає self-reference hreflang="en"',
      recommendation: expect.stringContaining('lang="en"'),
      evidence: { htmlLang: 'uk', actualLanguage: 'uk', expectedLanguage: 'en', selfReferenceLanguages: ['en'] } });
  });

  it('identifies self-reference URLs that differ only by a trailing slash', () => {
    const result = runPageChecks({
      ...context, url: 'https://example.com/download',
      page: { ...context.page, hreflang: [
        { lang: 'uk', href: 'https://example.com/download/', resolvedUrl: 'https://example.com/download/' },
        { lang: 'en', href: 'https://example.com/en/download/', resolvedUrl: 'https://example.com/en/download/' },
      ] },
    }).find((item) => item.check === 'hreflang_consistency');
    expect(result).toMatchObject({ status: 'failed',
      message: 'Self-reference hreflang не збігається з кінцевою URL сторінки',
      evidence: { sourceUrl: 'https://example.com/download', hasSelfReference: false,
        selfReferenceCandidates: [expect.objectContaining({ lang: 'uk', resolvedUrl: 'https://example.com/download/',
          pageUrl: 'https://example.com/download', reason: 'trailing_slash_mismatch' })] } });
  });

  it('skips hreflang checks when no alternatives are declared, unless head extraction was truncated', () => {
    const absent = runPageChecks(context).find((item) => item.check === 'hreflang_consistency');
    expect(absent?.status).toBe('skipped');

    const truncated = runPageChecks({
      ...context,
      page: {
        ...context.page,
        diagnostics: { ...context.page.diagnostics, metadataTraversalTruncated: true },
      },
    }).find((item) => item.check === 'hreflang_consistency');
    expect(truncated?.status).toBe('insufficient_data');
  });

  it('reports all invalid semantic nesting, including nested header and footer elements', () => {
    const result = runPageChecks({
      ...context,
      page: {
        ...context.page,
        semanticStructure: {
          elementCounts: { main: 1, header: 3, footer: 2 },
          landmarkCounts: { main: 1, header: 1, footer: 1 },
          nestingIssues: [
            { code: 'nested-header', element: 'header', ancestor: 'header' },
            { code: 'footer-inside-header', element: 'footer', ancestor: 'header' },
          ],
        },
      },
    }).find((item) => item.check === 'semantic_structure');

    expect(result).toMatchObject({
      status: 'failed',
      severity: 'warning',
      evidence: {
        mainCount: 1,
        mainPlacementIssueCount: 0,
        invalidNestingIssueCount: 2,
        invalidNestingIssues: [
          { code: 'nested-header', element: 'header', ancestor: 'header' },
          { code: 'footer-inside-header', element: 'footer', ancestor: 'header' },
        ],
      },
    });
  });

});
