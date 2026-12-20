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


function statusForDetectedIssue(
  context: CheckContext,
  issueDetected: boolean,
  textSensitive = false,
  metadataSensitive = false,
): CheckResult['status'] {
  if (issueDetected) return 'failed';
  const traversalTruncated = metadataSensitive
    ? context.page.diagnostics.metadataTraversalTruncated
    : context.page.diagnostics.traversalTruncated;
  if (traversalTruncated || (textSensitive && context.page.diagnostics.textExtractionTruncated)) {
    return 'insufficient_data';
  }
  return 'passed';
}

function statusForAbsence(
  context: CheckContext,
  absenceDetected: boolean,
  textSensitive = false,
  metadataSensitive = false,
): CheckResult['status'] {
  const traversalTruncated = metadataSensitive
    ? context.page.diagnostics.metadataTraversalTruncated
    : context.page.diagnostics.traversalTruncated;
  if (traversalTruncated || (textSensitive && context.page.diagnostics.textExtractionTruncated)) {
    return 'insufficient_data';
  }
  return absenceDetected ? 'failed' : 'passed';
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
      const status = value ? 'passed' : statusForAbsence(context, true, false, true);
      return result(context, 'missing_title', 'metadata', 'error', status,
        value ? 'Title is present' : status === 'insufficient_data' ? 'Недостатньо даних для перевірки Title' : 'Відсутній Title',
        value ? null : status === 'insufficient_data' ? 'Повторіть аналіз зі збільшеними лімітами витягування HTML.' : 'Додайте унікальний і змістовний заголовок сторінки.',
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
      const status = value ? 'passed' : statusForAbsence(context, true, false, true);
      return result(context, 'missing_meta_description', 'metadata', 'warning', status,
        value ? 'Meta description is present' : status === 'insufficient_data' ? 'Недостатньо даних для перевірки meta description' : 'Відсутній meta description',
        value ? null : status === 'insufficient_data' ? 'Повторіть аналіз зі збільшеними лімітами витягування HTML.' : 'Додайте унікальний опис сторінки.',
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
      const status = h1.length ? 'passed' : statusForAbsence(context, true, true);
      return result(context, 'missing_h1', 'headings', 'warning', status,
        h1.length ? 'H1 is present' : status === 'insufficient_data' ? 'Недостатньо даних для перевірки H1' : 'Відсутній H1',
        h1.length ? null : status === 'insufficient_data' ? 'Повторіть аналіз зі збільшеними лімітами витягування HTML.' : 'Додайте на сторінку основний заголовок H1.',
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
      const status = statusForDetectedIssue(context, duplicateCount > 0, true);
      return result(context, 'multiple_h1', 'headings', 'notice', status,
        duplicateCount > 0 ? 'На сторінці декілька заголовків H1' : status === 'insufficient_data' ? 'Недостатньо даних для перевірки кількості H1' : 'One or zero H1 headings found',
        duplicateCount > 0 ? 'Перевірте ієрархію заголовків та залиште один основний H1.' : status === 'insufficient_data' ? 'Повторіть аналіз зі збільшеними лімітами витягування HTML.' : null,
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
      const status = value ? 'passed' : statusForAbsence(context, true, false, true);
      return result(context, 'missing_canonical', 'canonical', 'warning', status,
        value ? 'Canonical is present' : status === 'insufficient_data' ? 'Недостатньо даних для перевірки canonical' : 'Відсутній canonical',
        value ? null : status === 'insufficient_data' ? 'Повторіть аналіз зі збільшеними лімітами витягування HTML.' : 'Додайте canonical URL або перевірте, чи його відсутність є навмисною.',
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
      const status = statusForDetectedIssue(context, missing.length > 0);
      return result(context, 'images_missing_alt', 'images', 'warning', status,
        missing.length ? 'Зображення без атрибута alt' : status === 'insufficient_data' ? 'Недостатньо даних для перевірки alt зображень' : 'Усі зображення мають атрибут alt',
        missing.length ? 'Додайте змістовний alt для інформативних зображень; декоративним зображенням задайте порожній alt="".' : status === 'insufficient_data' ? 'Повторіть аналіз зі збільшеними лімітами витягування HTML.' : null,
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
      const metadataTraversalTruncated = context.page.diagnostics.metadataTraversalTruncated ?? false;
      const textExtractionTruncated = context.page.diagnostics.textExtractionTruncated ?? false;
      const incomplete = parseErrorCount > 0 || traversalTruncated || metadataTraversalTruncated || textExtractionTruncated;
      return result(context, 'html_extraction_incomplete', 'crawl', 'warning', incomplete ? 'failed' : 'passed',
        incomplete ? 'HTML розібрано не повністю або з помилками' : 'HTML витягнуто без помилок парсингу чи обмежень',
        incomplete ? 'Перевірте вихідний HTML і результати витягування; частина SEO-даних могла бути пропущена.' : null,
        { parseErrorCount, traversalTruncated, metadataTraversalTruncated, textExtractionTruncated });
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
      const status = statusForDetectedIssue(context, count > 0, false, true);
      return result(context, 'duplicate_title', 'metadata', 'warning', status,
        count ? 'На сторінці декілька елементів title' : status === 'insufficient_data' ? 'Недостатньо даних для перевірки кількості title' : 'Знайдено один або жодного елемента title',
        count ? 'Залиште один елемент title у документі.' : status === 'insufficient_data' ? 'Повторіть аналіз зі збільшеними лімітами витягування HTML.' : null,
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
      const status = statusForDetectedIssue(context, count > 0, false, true);
      return result(context, 'duplicate_meta_description', 'metadata', 'warning', status,
        count ? 'На сторінці декілька meta description' : status === 'insufficient_data' ? 'Недостатньо даних для перевірки кількості meta description' : 'Знайдено не більше одного meta description',
        count ? 'Залиште один meta description та переконайтеся, що він містить релевантний опис сторінки.' : status === 'insufficient_data' ? 'Повторіть аналіз зі збільшеними лімітами витягування HTML.' : null,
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
      const status = statusForDetectedIssue(context, count > 0, false, true);
      return result(context, 'duplicate_canonical', 'canonical', 'warning', status,
        count ? 'На сторінці декілька canonical-посилань' : status === 'insufficient_data' ? 'Недостатньо даних для перевірки кількості canonical' : 'Знайдено не більше одного canonical-посилання',
        count ? 'Залиште одне canonical-посилання з правильним абсолютним URL.' : status === 'insufficient_data' ? 'Повторіть аналіз зі збільшеними лімітами витягування HTML.' : null,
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
