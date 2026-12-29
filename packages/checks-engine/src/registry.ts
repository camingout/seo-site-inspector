import type { CheckDefinition, CheckContext, CheckResult } from './types.js';

type ResultClass = CheckResult['classification'];

/**
 * Explicit presentation policy for every registered page check.
 * These classes describe the nature of a finding, not its Health Score weight.
 */
const CHECK_CLASSIFICATIONS: Record<string, NonNullable<ResultClass>> = {
  missing_title: { resultClass: 'serious_problem', confidence: 'high', visibility: 'details', guidance: { source: 'google', reference: 'Search Central: title links' } },
  missing_meta_description: { resultClass: 'recommendation', confidence: 'medium', visibility: 'details', guidance: { source: 'google', reference: 'Search Central: snippets' } },
  title_quality: { resultClass: 'heuristic_signal', confidence: 'low', visibility: 'details', guidance: { source: 'internal' } },
  meta_description_quality: { resultClass: 'heuristic_signal', confidence: 'low', visibility: 'details', guidance: { source: 'internal' } },
  missing_h1: { resultClass: 'recommendation', confidence: 'medium', visibility: 'details', guidance: { source: 'web_standard' } },
  multiple_h1: { resultClass: 'heuristic_signal', confidence: 'low', visibility: 'details', guidance: { source: 'web_standard' } },
  missing_canonical: { resultClass: 'recommendation', confidence: 'medium', visibility: 'details', guidance: { source: 'google', reference: 'Search Central: canonical URLs' } },
  images_missing_alt: { resultClass: 'recommendation', confidence: 'medium', visibility: 'details', guidance: { source: 'google', reference: 'Search Central: image SEO' } },
  html_extraction_incomplete: { resultClass: 'coverage_note', confidence: 'low', visibility: 'details', guidance: { source: 'internal' } },
  duplicate_title: { resultClass: 'recommendation', confidence: 'medium', visibility: 'details', guidance: { source: 'web_standard' } },
  duplicate_meta_description: { resultClass: 'heuristic_signal', confidence: 'low', visibility: 'details', guidance: { source: 'internal' } },
  duplicate_canonical: { resultClass: 'serious_problem', confidence: 'high', visibility: 'details', guidance: { source: 'google', reference: 'Search Central: canonical URLs' } },
  duplicate_ids: { resultClass: 'recommendation', confidence: 'medium', visibility: 'details', guidance: { source: 'web_standard' } },
  heading_hierarchy: { resultClass: 'heuristic_signal', confidence: 'low', visibility: 'details', guidance: { source: 'web_standard' } },
  semantic_structure: { resultClass: 'heuristic_signal', confidence: 'low', visibility: 'details', guidance: { source: 'web_standard' } },
  missing_main_landmark: { resultClass: 'recommendation', confidence: 'medium', visibility: 'details', guidance: { source: 'web_standard' } },
  semantic_section_headings: { resultClass: 'recommendation', confidence: 'medium', visibility: 'details', guidance: { source: 'web_standard' } },
  semantic_article_headings: { resultClass: 'recommendation', confidence: 'medium', visibility: 'details', guidance: { source: 'web_standard' } },
  h1_quality: { resultClass: 'heuristic_signal', confidence: 'low', visibility: 'details', guidance: { source: 'internal' } },
  hreflang_consistency: { resultClass: 'serious_problem', confidence: 'high', visibility: 'details', guidance: { source: 'google', reference: 'Search Central: localized versions' } },
  html_lang_consistency: { resultClass: 'recommendation', confidence: 'medium', visibility: 'details', guidance: { source: 'web_standard' } },
};

function result(
  context: CheckContext,
  check: string,
  category: string,
  severity: CheckResult['severity'],
  status: CheckResult['status'],
  message: string,
  recommendation: string | null,
  evidence: Record<string, unknown> = {},
  classification: ResultClass = CHECK_CLASSIFICATIONS[check],
): CheckResult {
  const explicitClassification = classification ?? CHECK_CLASSIFICATIONS[check];
  return {
    check, category, scope: 'page', severity, status, url: context.url,
    message, recommendation, evidence, ruleVersion: '1.0',
    ...(explicitClassification ? { classification: explicitClassification } : {}),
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
  // Confirmed presence is conclusive even when unrelated parts of the document were truncated.
  if (!absenceDetected) return 'passed';
  const traversalTruncated = metadataSensitive
    ? context.page.diagnostics.metadataTraversalTruncated
    : context.page.diagnostics.traversalTruncated;
  if (traversalTruncated || (textSensitive && context.page.diagnostics.textExtractionTruncated)) {
    return 'insufficient_data';
  }
  return 'failed';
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
        value ? 'Title наявний' : status === 'insufficient_data' ? 'Недостатньо даних для перевірки Title' : 'Відсутній Title',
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
        value ? 'Meta description наявний' : status === 'insufficient_data' ? 'Недостатньо даних для перевірки meta description' : 'Відсутній meta description',
        value ? null : status === 'insufficient_data' ? 'Повторіть аналіз зі збільшеними лімітами витягування HTML.' : 'Додайте унікальний опис сторінки.',
        { metaDescription: context.page.metaDescription });
    },
  },
  {
    id: 'title_quality',
    name: 'Title quality heuristic',
    description: 'Suggests reviewing unusually short, long, or generic title text; length is advisory, not a ranking threshold.',
    category: 'metadata',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'recommendation',
    run: (context) => {
      const value = context.page.title?.replace(/\s+/g, ' ').trim() ?? '';
      if (!value) {
        const status = context.page.diagnostics.metadataTraversalTruncated ? 'insufficient_data' : 'skipped';
        return result(context, 'title_quality', 'metadata', 'recommendation', status,
          status === 'insufficient_data' ? 'Недостатньо даних для оцінки Title' : 'Оцінку якості Title пропущено: значення відсутнє',
          null, { title: context.page.title, length: 0, reasons: [] });
      }
      const normalized = value.toLocaleLowerCase();
      const genericLabels = new Set([
        'home', 'homepage', 'welcome', 'welcome to our website',
        'головна', 'головна сторінка', 'главная', 'главная страница',
      ]);
      const reasons: string[] = [];
      if (value.length < 15) reasons.push('unusually_short');
      if (value.length > 70) reasons.push('unusually_long');
      if (genericLabels.has(normalized)) reasons.push('generic_label');
      const status = reasons.length ? 'failed' : 'passed';
      return result(context, 'title_quality', 'metadata', 'recommendation', status,
        reasons.length ? 'Title варто переглянути: він може бути надто коротким, довгим або шаблонним' : 'Title пройшов базову евристичну перевірку',
        reasons.length ? 'Зробіть Title конкретним і зрозумілим. Орієнтовна довжина — лише підказка: оцінюйте також зміст і відображення у пошуку.' : null,
        { title: value, length: value.length, reasons });
    },
  },
  {
    id: 'meta_description_quality',
    name: 'Meta description quality heuristic',
    description: 'Suggests reviewing unusually short, long, or generic descriptions; length is advisory, not a ranking threshold.',
    category: 'metadata',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'recommendation',
    run: (context) => {
      const value = context.page.metaDescription?.replace(/\s+/g, ' ').trim() ?? '';
      if (!value) {
        const status = context.page.diagnostics.metadataTraversalTruncated ? 'insufficient_data' : 'skipped';
        return result(context, 'meta_description_quality', 'metadata', 'recommendation', status,
          status === 'insufficient_data' ? 'Недостатньо даних для оцінки meta description' : 'Оцінку якості meta description пропущено: значення відсутнє',
          null, { metaDescription: context.page.metaDescription, length: 0, reasons: [] });
      }
      const normalized = value.toLocaleLowerCase();
      const genericLabels = new Set([
        'home', 'homepage', 'welcome', 'welcome to our website',
        'головна', 'головна сторінка', 'главная', 'главная страница',
      ]);
      const reasons: string[] = [];
      if (value.length < 50) reasons.push('unusually_short');
      if (value.length > 160) reasons.push('unusually_long');
      if (genericLabels.has(normalized)) reasons.push('generic_label');
      const status = reasons.length ? 'failed' : 'passed';
      return result(context, 'meta_description_quality', 'metadata', 'recommendation', status,
        reasons.length ? 'Meta description варто переглянути: опис може бути надто коротким, довгим або шаблонним' : 'Meta description пройшов базову евристичну перевірку',
        reasons.length ? 'Додайте конкретний опис змісту сторінки. Довжина — орієнтир, а не жорстка вимога пошукової системи.' : null,
        { metaDescription: value, length: value.length, reasons });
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
        h1.length ? 'H1 наявний' : status === 'insufficient_data' ? 'Недостатньо даних для перевірки H1' : 'Відсутній H1',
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
        duplicateCount > 0 ? 'На сторінці декілька заголовків H1' : status === 'insufficient_data' ? 'Недостатньо даних для перевірки кількості H1' : 'Знайдено один або жодного заголовка H1',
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
        value ? 'Canonical наявний' : status === 'insufficient_data' ? 'Недостатньо даних для перевірки canonical' : 'Відсутній canonical',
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

  {
    id: 'duplicate_ids',
    name: 'Duplicate HTML IDs',
    description: 'Detects repeated non-empty id attributes that make fragment and ARIA references ambiguous.',
    category: 'semantic structure',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'warning',
    run: (context) => {
      const count = context.page.diagnostics.duplicateIds;
      const status = count === undefined
        ? 'insufficient_data'
        : statusForDetectedIssue(context, count > 0, false, true);
      return result(context, 'duplicate_ids', 'semantic structure', 'warning', status,
        count !== undefined && count > 0
          ? 'На сторінці знайдено дубльовані HTML id'
          : status === 'insufficient_data'
            ? 'Недостатньо даних для перевірки унікальності HTML id'
            : 'Усі HTML id унікальні',
        count !== undefined && count > 0
          ? 'Зробіть кожен атрибут id унікальним у межах документа. Дублікати можуть порушувати роботу фрагментних посилань, CSS та ARIA.'
          : status === 'insufficient_data'
            ? 'Повторіть аналіз після усунення обмежень DOM-витягування.'
            : null,
        { duplicateIdCount: count ?? null, duplicateIds: context.page.diagnostics.duplicateIdSamples?.slice(0, 100) ?? [] },
      );
    },
  },

  {
    id: 'heading_hierarchy',
    name: 'Heading hierarchy',
    description: 'Checks heading order, skipped levels, and empty heading elements.',
    category: 'headings',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'warning',
    run: (context) => {
      const headings = context.page.headings;
      const meaningful = headings.filter((heading) => heading.text.trim().length > 0);
      const emptyIndexes = headings.flatMap((heading, index) => heading.text.trim() ? [] : [index]);
      const levelJumps = meaningful.slice(1).flatMap((heading, index) => {
        const previous = meaningful[index];
        if (!previous || heading.level <= previous.level + 1) return [];
        return [{
          from: previous.level,
          to: heading.level,
          previous: previous.text,
          current: heading.text,
          previousIndex: headings.indexOf(previous),
          currentIndex: headings.indexOf(heading),
          missingLevels: Array.from(
            { length: heading.level - previous.level - 1 },
            (_, missingIndex) => previous.level + missingIndex + 1,
          ),
        }];
      });
      const hasH1 = meaningful.some((heading) => heading.level === 1);
      const startsBelowH1 = hasH1 && meaningful.length > 0 && meaningful[0]!.level > 1;
      const issueDetected = emptyIndexes.length > 0 || levelJumps.length > 0 || startsBelowH1;
      const status = statusForDetectedIssue(context, issueDetected, true);
      const jumpLabels = levelJumps.map(({ from, to }) => `H${from} → H${to}`);
      const issueMessages = [
        levelJumps.length > 0 ? `Пропущено рівні заголовків: ${jumpLabels.join(', ')}` : null,
        startsBelowH1 ? 'Перший змістовний заголовок починається нижче H1' : null,
        emptyIndexes.length > 0 ? `Знайдено порожні заголовки: ${emptyIndexes.length}` : null,
      ].filter((message): message is string => message !== null);
      const recommendations = [
        levelJumps.length > 0
          ? 'Для кожного зазначеного переходу додайте пропущений рівень або змініть рівень наступного заголовка, якщо він має бути безпосереднім підрозділом попереднього.'
          : null,
        startsBelowH1 ? 'Почніть основну ієрархію змістовним H1.' : null,
        emptyIndexes.length > 0 ? 'Заповніть порожні заголовки змістовним текстом або замініть їх відповідним не-заголовковим елементом.' : null,
      ].filter((recommendation): recommendation is string => recommendation !== null);
      return result(context, 'heading_hierarchy', 'headings', 'warning', status,
        issueDetected
          ? issueMessages.join('; ')
          : status === 'insufficient_data'
            ? 'Недостатньо даних для перевірки ієрархії заголовків'
            : 'Ієрархія заголовків послідовна',
        issueDetected
          ? recommendations.join(' ')
          : status === 'insufficient_data'
            ? 'Повторіть аналіз після усунення обмежень витягування HTML.'
            : null,
        {
          headingCount: headings.length,
          meaningfulHeadingCount: meaningful.length,
          startsBelowH1,
          emptyHeadingIndexes: emptyIndexes,
          levelJumps,
        },
      );
    },
  },
  {
    id: 'semantic_structure',
    name: 'Semantic structure',
    description: 'Checks main landmark count and prohibited nesting of main, header, and footer elements.',
    category: 'semantic structure',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'warning',
    run: (context) => {
      const structure = context.page.semanticStructure;
      if (!structure) {
        return result(context, 'semantic_structure', 'semantic structure', 'warning', 'insufficient_data',
          'Недостатньо даних для перевірки семантичної структури',
          'Повторіть аналіз із доступними даними DOM.',
          {});
      }
      const mainCount = structure.landmarkCounts.main ?? structure.elementCounts.main ?? 0;
      const mainPlacementIssues = structure.nestingIssues.filter((issue) => issue.element === 'main');
      const invalidNestingIssues = structure.nestingIssues;
      const confirmedIssue = mainCount > 1 || invalidNestingIssues.length > 0;
      const status = confirmedIssue
        ? 'failed'
        : statusForDetectedIssue(context, false);
      return result(context, 'semantic_structure', 'semantic structure', 'warning', status,
        confirmedIssue
          ? 'Виявлено порушення вкладеності семантичних елементів або дублювання main'
          : status === 'insufficient_data'
            ? 'Недостатньо даних для перевірки семантичної структури'
            : 'Критичних порушень вкладеності семантичних елементів не знайдено',
        confirmedIssue
          ? 'Використовуйте один main поза article, aside, footer, header та nav. Не вкладайте header або footer в інший header/footer.'
          : status === 'insufficient_data'
            ? 'Повторіть аналіз після усунення обмежень DOM-витягування.'
            : null,
        {
          mainCount,
          nestedMainCount: mainPlacementIssues.filter((issue) => issue.code === 'nested-main').length,
          nestingIssues: invalidNestingIssues,
          mainPlacementIssueCount: mainPlacementIssues.length,
          mainPlacementIssues,
          invalidNestingIssueCount: invalidNestingIssues.length,
          invalidNestingIssues,
          semanticElementCounts: structure.elementCounts,
          landmarkCounts: structure.landmarkCounts,
        },
      );
    },
  },
  {
    id: 'missing_main_landmark',
    name: 'Missing main landmark',
    description: 'Recommends a main landmark for the primary page content.',
    category: 'semantic structure',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'recommendation',
    run: (context) => {
      const structure = context.page.semanticStructure;
      if (!structure) {
        return result(context, 'missing_main_landmark', 'semantic structure', 'recommendation', 'insufficient_data',
          'Недостатньо даних для перевірки основного landmark',
          'Повторіть аналіз із доступними даними DOM.',
          {});
      }
      const mainCount = structure.landmarkCounts.main ?? structure.elementCounts.main ?? 0;
      const missingMain = mainCount === 0;
      const status = statusForAbsence(context, missingMain);
      return result(context, 'missing_main_landmark', 'semantic structure', 'recommendation', status,
        missingMain
          ? 'Не знайдено основний landmark main'
          : status === 'insufficient_data'
            ? 'Недостатньо даних для перевірки основного landmark'
            : 'Основний landmark main наявний',
        missingMain
          ? 'За можливості позначте головний вміст сторінки одним елементом main. Це семантична рекомендація, а не самостійна SEO-помилка.'
          : null,
        { mainCount },
      );
    },
  },

  {
    id: 'semantic_section_headings',
    name: 'Semantic section headings',
    description: 'Suggests adding a heading or accessible name to section elements.',
    category: 'semantic structure',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'recommendation',
    run: (context) => {
      const structure = context.page.semanticStructure;
      if (!structure || structure.sectionsWithoutHeading === undefined) {
        return result(context, 'semantic_section_headings', 'semantic structure', 'recommendation', 'insufficient_data',
          'Недостатньо даних для перевірки заголовків section',
          'Повторіть аналіз із повним витягуванням DOM.',
          {});
      }
      const count = structure.sectionsWithoutHeading;
      const status = statusForDetectedIssue(context, count > 0);
      return result(context, 'semantic_section_headings', 'semantic structure', 'recommendation', status,
        count > 0
          ? 'Знайдено section без заголовка або доступної назви'
          : status === 'insufficient_data'
            ? 'Недостатньо даних для перевірки семантичних секцій'
            : 'Усі section мають заголовок або доступну назву',
        count > 0
          ? 'Додайте до section змістовний заголовок або aria-label/aria-labelledby. Якщо контейнер не є окремим тематичним розділом, використайте звичайний div.'
          : status === 'insufficient_data'
            ? 'Повторіть аналіз після усунення обмежень DOM-витягування.'
            : null,
        { sectionsWithoutHeading: count, sectionCount: structure.elementCounts.section ?? 0 },
      );
    },
  },

  {
    id: 'semantic_article_headings',
    name: 'Semantic article headings',
    description: 'Recommends a heading or accessible name for each article element.',
    category: 'semantic structure',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'recommendation',
    run: (context) => {
      const structure = context.page.semanticStructure;
      if (!structure || structure.articlesWithoutHeading === undefined) {
        return result(context, 'semantic_article_headings', 'semantic structure', 'recommendation', 'insufficient_data',
          'Недостатньо даних для перевірки заголовків article',
          'Повторіть аналіз із повним витягуванням DOM.',
          {});
      }
      const articleCount = structure.elementCounts.article ?? 0;
      if (articleCount === 0) {
        const status = context.page.diagnostics.traversalTruncated ? 'insufficient_data' : 'skipped';
        return result(context, 'semantic_article_headings', 'semantic structure', 'recommendation', status,
          status === 'insufficient_data'
            ? 'Недостатньо даних для перевірки article через обмежене DOM-витягування'
            : 'Перевірку article пропущено: елементи відсутні',
          null,
          { articleCount, articlesWithoutHeading: 0 });
      }
      const count = structure.articlesWithoutHeading;
      const status = statusForDetectedIssue(context, count > 0);
      return result(context, 'semantic_article_headings', 'semantic structure', 'recommendation', status,
        count > 0
          ? 'Знайдено article без заголовка або доступної назви'
          : status === 'insufficient_data'
            ? 'Недостатньо даних для перевірки заголовків article'
            : 'Усі article мають заголовок або доступну назву',
        count > 0
          ? 'Додайте до article змістовний заголовок або aria-label/aria-labelledby. Кожна самостійна публікація чи матеріал має бути зрозумілим окремо від сусіднього вмісту.'
          : status === 'insufficient_data'
            ? 'Повторіть аналіз після усунення обмежень DOM-витягування.'
            : null,
        { articlesWithoutHeading: count, articleCount },
      );
    },
  },
  {
    id: 'h1_quality',
    name: 'H1 quality heuristic',
    description: 'Flags generic, unusually short, or unusually long H1 text without prescribing a statement or question format.',
    category: 'headings',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'recommendation',
    run: (context) => {
      const h1 = context.page.headings
        .filter((heading) => heading.level === 1)
        .map((heading) => heading.text.trim())
        .filter(Boolean);
      if (h1.length === 0) {
        const status = context.page.diagnostics.traversalTruncated ? 'insufficient_data' : 'skipped';
        return result(context, 'h1_quality', 'headings', 'recommendation', status,
          status === 'insufficient_data'
            ? 'Недостатньо даних для евристичної оцінки H1'
            : 'Евристичну оцінку H1 пропущено: заголовок відсутній',
          null,
          { h1Count: 0, reasons: [] });
      }

      const genericLabels = new Set([
        'home', 'homepage', 'welcome', 'welcome to our website',
        'головна', 'головна сторінка', 'главная', 'главная страница',
      ]);
      const assessments = h1.map((text) => {
        const normalized = text.toLocaleLowerCase().replace(/\s+/g, ' ').trim();
        const reasons: string[] = [];
        if (normalized.length <= 2) reasons.push('very_short');
        if (normalized.length > 120) reasons.push('very_long');
        if (genericLabels.has(normalized)) reasons.push('generic_label');
        return { text, length: text.length, reasons };
      }).filter((item) => item.reasons.length > 0);
      const issueDetected = assessments.length > 0;
      const status = statusForDetectedIssue(context, issueDetected, true);
      return result(context, 'h1_quality', 'headings', 'recommendation', status,
        issueDetected
          ? 'H1 може бути недостатньо описовим або надто довгим'
          : status === 'insufficient_data'
            ? 'Недостатньо даних для евристичної оцінки H1'
            : 'H1 пройшов базову евристичну перевірку',
        issueDetected
          ? 'Сформулюйте H1 так, щоб він коротко й конкретно передавав тему сторінки. Запитальна форма цілком допустима.'
          : status === 'insufficient_data'
            ? 'Повторіть аналіз після усунення обмежень витягування HTML.'
            : null,
        { h1Count: h1.length, assessments },
      );
    },
  },
  {
    id: 'hreflang_consistency',
    name: 'Hreflang declarations consistency',
    description: 'Checks declared hreflang targets, duplicate language annotations, and the page self-reference. Cross-page reciprocity is evaluated separately when all counterpart pages are available.',
    category: 'internationalization',
    scope: 'page',
    defaultEnabled: true,
    version: '1.0',
    severity: 'warning',
    run: (context) => {
      const declarations = context.page.hreflang ?? [];
      if (declarations.length === 0) {
        const status = context.page.diagnostics.metadataTraversalTruncated ? 'insufficient_data' : 'skipped';
        return result(context, 'hreflang_consistency', 'internationalization', 'warning', status,
          status === 'insufficient_data'
            ? 'Недостатньо даних для перевірки hreflang'
            : 'Перевірку hreflang пропущено: мовні альтернативи не оголошені',
          null,
          { declarationCount: 0, invalidTargets: [], duplicateLanguages: [], hasSelfReference: false });
      }

      const normalizeUrl = (value: string): string | null => {
        try {
          const url = new URL(value);
          url.hash = '';
          return url.toString();
        } catch {
          return null;
        }
      };
      const sourceUrl = normalizeUrl(context.url);
      const invalidTargets = declarations.flatMap((entry) =>
        entry.resolvedUrl ? [] : [{ lang: entry.lang, href: entry.href }]);
      const languageCounts = new Map<string, number>();
      for (const entry of declarations) {
        const language = entry.lang.trim().toLowerCase();
        languageCounts.set(language, (languageCounts.get(language) ?? 0) + 1);
      }
      const duplicateLanguages = [...languageCounts.entries()]
        .filter(([, count]) => count > 1)
        .map(([lang, count]) => ({ lang, count }));
      const hasSelfReference = declarations.some((entry) =>
        entry.resolvedUrl !== null && normalizeUrl(entry.resolvedUrl) === sourceUrl);
      const selfReferenceCandidates = declarations.flatMap((entry) => {
        if (!entry.resolvedUrl || !sourceUrl) return [];
        const declared = normalizeUrl(entry.resolvedUrl);
        if (!declared || declared === sourceUrl) return [];
        try {
          const declaredUrl = new URL(declared);
          const pageUrl = new URL(sourceUrl);
          const trimSlash = (path: string) => path.endsWith('/') && path !== '/' ? path.slice(0, -1) : path;
          return declaredUrl.origin === pageUrl.origin
            && trimSlash(declaredUrl.pathname) === trimSlash(pageUrl.pathname)
            && declaredUrl.search === pageUrl.search
            ? [{ lang: entry.lang, href: entry.href, resolvedUrl: declared, pageUrl: sourceUrl, reason: 'trailing_slash_mismatch' }]
            : [];
        } catch { return []; }
      });
      const missingSelfReference = !hasSelfReference;
      const issuesDetected = invalidTargets.length > 0 || duplicateLanguages.length > 0 || missingSelfReference;
      const status = issuesDetected ? 'failed'
        : context.page.diagnostics.metadataTraversalTruncated ? 'insufficient_data' : 'passed';
      const message = selfReferenceCandidates.length > 0
        ? 'Self-reference hreflang не збігається з кінцевою URL сторінки'
        : missingSelfReference
          ? 'Відсутнє self-reference у hreflang-деклараціях'
          : invalidTargets.length > 0
            ? 'Hreflang містить некоректні або нерозв’язані URL'
            : duplicateLanguages.length > 0
              ? 'У hreflang повторюються мовні позначки'
              : status === 'insufficient_data'
                ? 'Недостатньо даних для повної перевірки hreflang'
                : 'Hreflang-декларації містять self-reference та унікальні мовні позначки';
      const recommendation = issuesDetected
        ? selfReferenceCandidates.length > 0
          ? 'Замініть адресу self-reference на кінцеву URL цієї сторінки без перенаправлення. Узгодьте це значення з canonical та sitemap.'
          : 'Перевірте кожну декларацію окремо: URL має бути абсолютним і доступним, мовний код — унікальним, а одна з декларацій має посилатися на кінцеву URL цієї сторінки.'
        : status === 'insufficient_data' ? 'Повторіть аналіз після усунення обмежень витягування HTML.' : null;
      return result(context, 'hreflang_consistency', 'internationalization', 'warning', status,
        message, recommendation, {
          sourceUrl: context.url, declarationCount: declarations.length,
          declarations: declarations.map(({ lang, href, resolvedUrl }) => ({ lang, href, resolvedUrl })),
          invalidTargets, duplicateLanguages, hasSelfReference, missingSelfReference,
          selfReferenceCandidates, crossPageReciprocityChecked: false,
        },
        issuesDetected && invalidTargets.length === 0 && duplicateLanguages.length === 0
          ? { resultClass: 'recommendation', confidence: 'medium', visibility: 'details', guidance: { source: 'google', reference: 'Search Central: localized versions' } }
          : undefined,
      );
    },
  },
  {
    id: 'html_lang_consistency',
    name: 'HTML language matches hreflang self-reference',
    description: 'Compares the document language with the language declared for the page itself in hreflang.',
    category: 'internationalization', scope: 'page', defaultEnabled: true, version: '1.0', severity: 'warning',
    run: (context) => {
      const normalizeUrl = (value: string): string | null => {
        try { const url = new URL(value); url.hash = ''; return url.toString(); } catch { return null; }
      };
      const sourceUrl = normalizeUrl(context.url);
      const selfDeclarations = (context.page.hreflang ?? []).filter((entry) => {
        if (!entry.resolvedUrl || entry.lang.trim().toLowerCase() === 'x-default') return false;
        const target = normalizeUrl(entry.resolvedUrl);
        if (target === sourceUrl) return true;
        if (!target || !sourceUrl) return false;
        try {
          const targetUrl = new URL(target), pageUrl = new URL(sourceUrl);
          const trimSlash = (path: string) => path.endsWith('/') && path !== '/' ? path.slice(0, -1) : path;
          return targetUrl.origin === pageUrl.origin
            && trimSlash(targetUrl.pathname) === trimSlash(pageUrl.pathname)
            && targetUrl.search === pageUrl.search;
        } catch { return false; }
      });
      const selfLanguages = [...new Set(selfDeclarations.map((entry) =>
        entry.lang.trim().toLowerCase().split('-')[0] ?? '').filter(Boolean))];
      if (selfLanguages.length !== 1) {
        return result(context, 'html_lang_consistency', 'internationalization', 'warning', 'skipped',
          'Не вдалося однозначно визначити мову сторінки за self-reference hreflang', null,
          { htmlLang: context.page.htmlLang ?? null, expectedLanguage: null, selfReferenceLanguages: selfLanguages });
      }
      const expectedLanguage = selfLanguages[0]!;
      const htmlLang = context.page.htmlLang?.trim() ?? '';
      const actualLanguage = htmlLang.toLowerCase().split('-')[0] ?? '';
      const mismatch = !htmlLang || actualLanguage !== expectedLanguage;
      const status = mismatch
        ? context.page.diagnostics.metadataTraversalTruncated ? 'insufficient_data' : 'failed'
        : 'passed';
      return result(context, 'html_lang_consistency', 'internationalization', 'warning', status,
        !htmlLang
          ? status === 'insufficient_data' ? 'Недостатньо даних для перевірки HTML lang' : 'Відсутній атрибут HTML lang'
          : mismatch
            ? `Мова HTML lang="${htmlLang}" не відповідає self-reference hreflang="${expectedLanguage}"`
            : `HTML lang="${htmlLang}" відповідає self-reference hreflang`,
        mismatch
          ? status === 'insufficient_data'
            ? 'Повторіть аналіз після усунення обмежень витягування HTML.'
            : `Встановіть для елемента html атрибут lang="${expectedLanguage}", щоб він відповідав мовній версії сторінки.`
          : null,
        { htmlLang: htmlLang || null, actualLanguage: actualLanguage || null, expectedLanguage, selfReferenceLanguages: selfLanguages },
      );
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
