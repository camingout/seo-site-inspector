import type { CheckDefinition, CheckContext, CheckResult } from './types.js';

function result(
  context: CheckContext,
  check: string,
  category: string,
  severity: CheckResult['severity'],
  status: CheckResult['status'],
  message: string,
  recommendation: string | null,
  evidence: Record<string, unknown> = {},
): CheckResult {
  return {
    check, category, scope: 'page', severity, status, url: context.url,
    message, recommendation, evidence, ruleVersion: '1.0',
  };
}

export const CHECK_REGISTRY: readonly CheckDefinition[] = [
  {
    id: 'missing_title',
    name: 'Missing title',
    description: 'Checks whether the page has a non-empty title element.',
    category: 'metadata',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'error',
    run: (context) => {
      const value = context.page.title?.trim() ?? '';
      return result(context, 'missing_title', 'metadata', 'error', value ? 'passed' : 'failed',
        value ? 'Title is present' : 'Відсутній Title',
        value ? null : 'Додайте унікальний і змістовний заголовок сторінки.',
        { title: context.page.title });
    },
  },
  {
    id: 'missing_meta_description',
    name: 'Missing meta description',
    description: 'Checks whether the page has a non-empty meta description.',
    category: 'metadata',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'warning',
    run: (context) => {
      const value = context.page.metaDescription?.trim() ?? '';
      return result(context, 'missing_meta_description', 'metadata', 'warning', value ? 'passed' : 'failed',
        value ? 'Meta description is present' : 'Відсутній meta description',
        value ? null : 'Додайте унікальний опис сторінки.',
        { metaDescription: context.page.metaDescription });
    },
  },
  {
    id: 'missing_h1',
    name: 'Missing H1',
    description: 'Checks whether the page has at least one non-empty H1 heading.',
    category: 'headings',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'warning',
    run: (context) => {
      const h1 = context.page.headings.filter((heading) => heading.level === 1 && heading.text.trim());
      return result(context, 'missing_h1', 'headings', 'warning', h1.length ? 'passed' : 'failed',
        h1.length ? 'H1 is present' : 'Відсутній H1',
        h1.length ? null : 'Додайте на сторінку основний заголовок H1.',
        { h1Count: h1.length });
    },
  },
  {
    id: 'multiple_h1',
    name: 'Multiple H1 headings',
    description: 'Reports pages with more than one non-empty H1 heading.',
    category: 'headings',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'notice',
    run: (context) => {
      const h1 = context.page.headings.filter((heading) => heading.level === 1 && heading.text.trim());
      const duplicateCount = context.page.diagnostics.duplicateH1;
      return result(context, 'multiple_h1', 'headings', 'notice', duplicateCount > 0 ? 'failed' : 'passed',
        duplicateCount > 0 ? 'На сторінці декілька заголовків H1' : 'One or zero H1 headings found',
        duplicateCount > 0 ? 'Перевірте ієрархію заголовків та залиште один основний H1.' : null,
        { h1Count: h1.length, duplicateCount, headings: h1.map((heading) => heading.text) });
    },
  },
  {
    id: 'missing_canonical',
    name: 'Missing canonical',
    description: 'Checks whether a canonical URL was extracted.',
    category: 'canonical',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'warning',
    run: (context) => {
      const value = context.page.canonical?.trim() ?? '';
      return result(context, 'missing_canonical', 'canonical', 'warning', value ? 'passed' : 'failed',
        value ? 'Canonical is present' : 'Відсутній canonical',
        value ? null : 'Додайте canonical URL або перевірте, чи його відсутність є навмисною.',
        { canonical: context.page.canonical });
    },
  },
  {
    id: 'images_missing_alt',
    name: 'Images missing alt',
    description: 'Counts images without an alt attribute; empty alt is treated as intentional decorative content.',
    category: 'images',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'warning',
    run: (context) => {
      const missing = context.page.images.filter((image) => !image.hasAlt);
      return result(context, 'images_missing_alt', 'images', 'warning', missing.length ? 'failed' : 'passed',
        missing.length ? 'Зображення без атрибута alt' : 'Усі зображення мають атрибут alt',
        missing.length ? 'Додайте змістовний alt для інформативних зображень; декоративним зображенням задайте порожній alt="".' : null,
        { missingAltCount: missing.length, totalImages: context.page.images.length });
    },
  },
  {
    id: 'html_extraction_incomplete',
    name: 'Incomplete HTML extraction',
    description: 'Reports parser errors or bounded extraction that may leave page facts incomplete.',
    category: 'crawl',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'warning',
    run: (context) => {
      const parseErrorCount = context.page.diagnostics.htmlParseErrorCount ?? 0;
      const traversalTruncated = context.page.diagnostics.traversalTruncated ?? false;
      const textExtractionTruncated = context.page.diagnostics.textExtractionTruncated ?? false;
      const incomplete = parseErrorCount > 0 || traversalTruncated || textExtractionTruncated;
      return result(context, 'html_extraction_incomplete', 'crawl', 'warning', incomplete ? 'failed' : 'passed',
        incomplete ? 'HTML розібрано не повністю або з помилками' : 'HTML витягнуто без помилок парсингу чи обмежень',
        incomplete ? 'Перевірте вихідний HTML і результати витягування; частина SEO-даних могла бути пропущена.' : null,
        { parseErrorCount, traversalTruncated, textExtractionTruncated });
    },
  },
  {
    id: 'duplicate_title',
    name: 'Duplicate title elements',
    description: 'Uses parser diagnostics to detect more than one title element.',
    category: 'metadata',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'warning',
    run: (context) => {
      const count = context.page.diagnostics.duplicateTitleElements;
      return result(context, 'duplicate_title', 'metadata', 'warning', count ? 'failed' : 'passed',
        count ? 'На сторінці декілька елементів title' : 'Знайдено один або жодного елемента title',
        count ? 'Залиште один елемент title у документі.' : null,
        { duplicateCount: count });
    },
  },
  {
    id: 'duplicate_meta_description',
    name: 'Duplicate meta descriptions',
    description: 'Uses parser diagnostics to detect multiple meta description declarations, including empty declarations.',
    category: 'metadata',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'warning',
    run: (context) => {
      const count = context.page.diagnostics.duplicateMetaDescriptions;
      return result(context, 'duplicate_meta_description', 'metadata', 'warning', count ? 'failed' : 'passed',
        count ? 'На сторінці декілька meta description' : 'Знайдено не більше одного meta description',
        count ? 'Залиште один meta description та переконайтеся, що він містить релевантний опис сторінки.' : null,
        { duplicateCount: count });
    },
  },
  {
    id: 'duplicate_canonical',
    name: 'Multiple canonical declarations',
    description: 'Uses parser diagnostics to detect more than one canonical link declaration.',
    category: 'canonical',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'warning',
    run: (context) => {
      const count = context.page.diagnostics.duplicateCanonicals;
      return result(context, 'duplicate_canonical', 'canonical', 'warning', count ? 'failed' : 'passed',
        count ? 'На сторінці декілька canonical-посилань' : 'Знайдено не більше одного canonical-посилання',
        count ? 'Залиште одне canonical-посилання з правильним абсолютним URL.' : null,
        { duplicateCount: count });
    },
  },
];

const registryById = new Map(CHECK_REGISTRY.map((check) => [check.id, check]));

export function getCheck(id: string): CheckDefinition | undefined {
  return registryById.get(id);
}

export function listChecks(): readonly CheckDefinition[] {
  return CHECK_REGISTRY;
}
