import type { IeaPageRole } from '@seo-inspector/shared';

export type IeaTextLanguage = 'uk' | 'ru' | 'en';
export type IeaTextSpanKind = 'h1' | 'heading' | 'paragraph' | 'list_item';

export interface IeaTextContentSpan {
  id: string;
  kind: IeaTextSpanKind;
  text: string;
}

export interface AssessIeaTextContentInput {
  pageUrl: string;
  observationId: string;
  htmlLang: string | null;
  spans: readonly IeaTextContentSpan[];
  completeness: 'complete' | 'partial' | 'unknown';
}

export interface IeaTextSignal {
  id: string;
  role: Exclude<IeaPageRole, 'unknown' | 'other'>;
  status: 'candidate' | 'context_only';
  polarity: 'supports' | 'context_only';
  evidenceFamily: 'main_content_semantics' | 'role_specific_content_facts' | null;
  extractionCompleteness: 'complete' | 'partial' | 'unknown';
  signalId: string;
  patternId: string;
  contextRuleId: string;
  language: IeaTextLanguage;
  languagePackVersion: string;
  sourceObservationId: string;
  sourceUrl: string;
  sourceSpanIds: string[];
  deduplicationKey: string;
  explanation: string;
}

export type IeaTextAssessmentDisposition = 'signals_available' | 'abstain' | 'lexical_unavailable';

export interface IeaTextContentAssessment {
  pageUrl: string;
  layer: 'contextual_text_v1';
  language: IeaTextLanguage | null;
  languageStatus: 'supported' | 'unknown' | 'unsupported';
  disposition: IeaTextAssessmentDisposition;
  signals: IeaTextSignal[];
  /** Layer 2 emits attributable observations only; the shared assessor owns scoring and selection. */
  requiresSharedAssessment: true;
}

interface TextRule {
  role: IeaTextSignal['role'];
  patternId: string;
  contextRuleId: string;
  incompleteContextRuleId?: string;
  status: IeaTextSignal['status'];
  evidenceFamily: 'main_content_semantics' | 'role_specific_content_facts';
  explanation: string;
  matches: (spans: readonly IeaTextContentSpan[]) => string[];
}

const LANGUAGE_PACK_VERSION = 'iea-text-uk-ru-en-v1';

function normalizeLanguage(htmlLang: string | null): { language: IeaTextLanguage | null; status: 'supported' | 'unknown' | 'unsupported' } {
  if (!htmlLang?.trim()) return { language: null, status: 'unknown' };
  let base: string | undefined;
  try {
    base = Intl.getCanonicalLocales(htmlLang.trim())[0]?.split('-')[0]?.toLowerCase();
  } catch {
    return { language: null, status: 'unsupported' };
  }
  return base === 'uk' || base === 'ru' || base === 'en'
    ? { language: base, status: 'supported' }
    : { language: null, status: 'unsupported' };
}

function normalizedText(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[’‘ʼ`]/g, "'").replace(/\s+/g, ' ').trim();
}

function hasAny(value: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => {
    // JavaScript's \b is ASCII-centric and fails around Cyrillic. Apply
    // Unicode letter/number boundaries to the complete matched phrase instead.
    const source = pattern.source.replaceAll('\\b', '');
    const matcher = new RegExp(source, pattern.flags.replace('g', '') + 'g');
    for (const match of value.matchAll(matcher)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      const before = start > 0 ? [...value.slice(0, start)].at(-1) ?? '' : '';
      const after = value.slice(end, end + 2);
      if ((!before || !/[\p{L}\p{N}_]/u.test(before)) && (!after || !/^[\p{L}\p{N}_]/u.test(after))) return true;
    }
    return false;
  });
}

function spanIds(spans: readonly IeaTextContentSpan[], predicate: (span: IeaTextContentSpan, text: string) => boolean): string[] {
  return spans.filter((span) => predicate(span, normalizedText(span.text))).map((span) => span.id);
}

const serviceTerms: Record<IeaTextLanguage, readonly RegExp[]> = {
  uk: [/\bхімчистк[\p{L}]*\b/iu, /\bремонт[\p{L}]*\b/iu, /\bобслуговуванн[\p{L}]*\b/iu, /\bдіагностик[\p{L}]*\b/iu, /\bприбиранн[\p{L}]*\b/iu, /\bочищенн[\p{L}]*\b/iu],
  ru: [/\bхимчистк[\p{L}]*\b/iu, /\bремонт[\p{L}]*\b/iu, /\bобслуживан[\p{L}]*\b/iu, /\bдиагностик[\p{L}]*\b/iu, /\bуборк[\p{L}]*\b/iu, /\bочистк[\p{L}]*\b/iu],
  en: [/\bclean(?:ing|s|ed)?\b/iu, /\brepair(?:s|ing)?\b/iu, /\bmaintenance\b/iu, /\bdiagnostic(?:s)?\b/iu, /\bservicing\b/iu, /\btreatment\b/iu],
};
const serviceDelivery: Record<IeaTextLanguage, readonly RegExp[]> = {
  uk: [/\bмайстер[\p{L}]*\b/iu, /\bвикону[\p{L}]*\b/iu, /\bпідбира[\p{L}]*\b/iu, /\bпісля\b/iu, /\bрезультат[\p{L}]*\b/iu, /\bна місці\b/iu],
  ru: [/\bмастер[\p{L}]*\b/iu, /\bвыполня[\p{L}]*\b/iu, /\bподбира[\p{L}]*\b/iu, /\bпосле\b/iu, /\bрезультат[\p{L}]*\b/iu],
  en: [/\btechnician\b/iu, /\bwe (?:deep-)?clean\b/iu, /\binspects?\b/iu, /\bselects?\b/iu, /\btreatment\b/iu, /\bafter\b/iu, /\bresult\b/iu],
};
const bookingTerms: Record<IeaTextLanguage, readonly RegExp[]> = {
  uk: [/\bзапишіться\b/iu, /\bзалиште заявку\b/iu, /\bузгодити дату\b/iu, /\bзамовити\b/iu, /\bвикликати майстра\b/iu],
  ru: [/\bзапишитесь\b/iu, /\bоставьте заявку\b/iu, /\bзаказать\b/iu, /\bвызвать мастера\b/iu],
  en: [/\brequest a visit\b/iu, /\bbook (?:a|an) appointment\b/iu, /\bschedule (?:a|an)\b/iu, /\bchoose a convenient appointment\b/iu],
};
const productTerms: Record<IeaTextLanguage, readonly RegExp[]> = {
  uk: [/\bмотошолом[\p{L}]*\b/iu, /\bшолом[\p{L}]*\b/iu, /\bрукавиц[\p{L}]*\b/iu, /\bтовар[\p{L}]*\b/iu],
  ru: [/\bшлем[\p{L}]*\b/iu, /\bперчатк[\p{L}]*\b/iu, /\bтовар[\p{L}]*\b/iu],
  en: [/\bgloves?\b/iu, /\bhelmet\b/iu, /\bproduct\b/iu, /\bitem\b/iu],
};
const productAttributes: Record<IeaTextLanguage, readonly RegExp[]> = {
  uk: [/\bрозмір[\p{L}]*\b/iu, /\bвага\b/iu, /\bколір[\p{L}]*\b/iu, /\bоболонк[\p{L}]*\b/iu, /\bматеріал[\p{L}]*\b/iu],
  ru: [/\bразмер[\p{L}]*\b/iu, /\bвес\b/iu, /\bцвет[\p{L}]*\b/iu, /\bматериал[\p{L}]*\b/iu],
  en: [/\bsize[sd]?\b/iu, /\bweight\b/iu, /\bcolour\b/iu, /\bcolor\b/iu, /\bmaterial\b/iu, /\bwaterproof\b/iu],
};
const commercialTerms: Record<IeaTextLanguage, readonly RegExp[]> = {
  uk: [/\bціна\b/iu, /\bгрн\b/iu, /\bв наявності\b/iu, /\bдоступн[\p{L}]*\b/iu],
  ru: [/\bцена\b/iu, /\bруб\b/iu, /\bв наличии\b/iu, /\bдоступн[\p{L}]*\b/iu],
  en: [/\bprice\b/iu, /£\s?\d/iu, /\$\s?\d/iu, /\bin stock\b/iu, /\bready to dispatch\b/iu],
};
const purchaseTerms: Record<IeaTextLanguage, readonly RegExp[]> = {
  uk: [/\bдодайте .* до кошика\b/iu, /\bкупити\b/iu, /\bоберіть розмір\b/iu],
  ru: [/\bдобавьте .* в корзину\b/iu, /\bкупить\b/iu, /\bвыберите размер\b/iu],
  en: [/\badd .* to (?:your )?basket\b/iu, /\badd .* to (?:your )?cart\b/iu, /\bchoose your size\b/iu],
};
const editorialHeadings: Record<IeaTextLanguage, readonly RegExp[]> = {
  uk: [
    /\bяк (?:обрати|підготувати|вибрати|зробити|позбутися|уникнути|запобігти|усунути)\b/iu,
    /\bщо робити\b/iu, /\bпоради\b/iu, /\bгайд\b/iu, /\bогляд\b/iu,
  ],
  ru: [
    /\bкак (?:выбрать|подготовить|сделать|избавиться|предотвратить|устранить)\b/iu,
    /\bчто делать\b/iu, /\bсоветы\b/iu, /\bруководство\b/iu, /\bобзор\b/iu,
  ],
  en: [
    /\bhow to\b/iu, /\bhow (?:to )?(?:get rid of|prevent|remove)\b/iu,
    /\bguide\b/iu, /\btips\b/iu, /\bcomparison\b/iu, /\breview\b/iu,
  ],
};
const editorialBody: Record<IeaTextLanguage, readonly RegExp[]> = {
  uk: [
    /\bважливо\b/iu, /\bпочніть\b/iu, /\bпорівняйте\b/iu, /\bперед поїздкою\b/iu, /\bзверніть увагу\b/iu,
    /\bзвідки береться\b/iu, /\bяк виглядає\b/iu, /\bпокроково\b/iu, /\bчим прибрати\b/iu,
    /\bщо працює\b/iu, /\bяк не допустити\b/iu, /\bколи краще\b/iu, /\bпідготовка і безпека\b/iu,
  ],
  ru: [
    /\bважно\b/iu, /\bначните\b/iu, /\bсравните\b/iu, /\bперед поездкой\b/iu, /\bобратите внимание\b/iu,
    /\bоткуда берется\b/iu, /\bкак выглядит\b/iu, /\bпошагово\b/iu, /\bчем убрать\b/iu,
    /\bчто работает\b/iu, /\bкак не допустить\b/iu, /\bкогда лучше\b/iu,
  ],
  en: [
    /\bthis guide\b/iu, /\bcompare\b/iu, /\bexplains? how\b/iu, /\bbefore choosing\b/iu, /\bconsider\b/iu,
    /\bstep by step\b/iu, /\bwhat causes\b/iu, /\bhow it works\b/iu, /\bwhen to\b/iu,
  ],
};
const aboutTerms: Record<IeaTextLanguage, readonly RegExp[]> = {
  uk: [/\bпро компанію\b/iu, /\bкомпанію засновано\b/iu, /\bнаша команда\b/iu, /\bнаша мета\b/iu, /\bісторі[\p{L}]* компанії\b/iu],
  ru: [/\bо компании\b/iu, /\bкомпания основана\b/iu, /\bнаша команда\b/iu, /\bнаша миссия\b/iu, /\bистори[\p{L}]* компании\b/iu],
  en: [/\babout (?:our|the) company\b/iu, /\bfounded in\b/iu, /\bour team\b/iu, /\bour mission\b/iu, /\bcompany history\b/iu],
};
const contactTerms: Record<IeaTextLanguage, readonly RegExp[]> = {
  uk: [/\bконтакти\b/iu, /\bзв'яжіться\b/iu, /\bяк нас знайти\b/iu],
  ru: [/\bконтакты\b/iu, /\bсвяжитесь\b/iu, /\bкак нас найти\b/iu],
  en: [/\bcontact us\b/iu, /\bget in touch\b/iu, /\bhow to find us\b/iu],
};

function buildRules(language: IeaTextLanguage): TextRule[] {
  return [
    {
      role: 'service_detail', patternId: 'service.specific_proposition', contextRuleId: 'service.single_offer_with_delivery',
      incompleteContextRuleId: 'service.incomplete_content_no_qualification',
      status: 'candidate', evidenceFamily: 'role_specific_content_facts', explanation: 'Основний вміст описує конкретну послугу, а не лише згадує її.',
      matches: (spans) => {
        const headingIds = spanIds(spans, (span, text) => span.kind === 'h1' && hasAny(text, serviceTerms[language]));
        const bodyIds = spanIds(spans, (span, text) => span.kind !== 'h1' && hasAny(text, serviceTerms[language]));
        const actionIds = spanIds(spans, (span, text) => hasAny(text, serviceDelivery[language]));
        return headingIds.length && bodyIds.length && actionIds.length ? [...headingIds, ...bodyIds, ...actionIds] : [];
      },
    },
    {
      role: 'service_detail', patternId: 'service.process_or_outcome', contextRuleId: 'service.single_offer_with_delivery',
      status: 'candidate', evidenceFamily: 'role_specific_content_facts', explanation: 'Є опис виконання послуги, процесу або результату.',
      matches: (spans) => {
        // A homepage can describe several services and contain many process
        // verbs. Require a service-specific H1 before this rule can qualify
        // a detail page; body copy and shared service navigation are not enough.
        const headingIds = spanIds(spans, (span, text) =>
          span.kind === 'h1' && hasAny(text, serviceTerms[language]),
        );
        const ids = spanIds(spans, (span, text) =>
          span.kind !== 'h1' && hasAny(text, serviceDelivery[language]),
        );
        const serviceIds = spanIds(spans, (_span, text) => hasAny(text, serviceTerms[language]));
        return headingIds.length > 0 && ids.length >= 2 && serviceIds.length > 0
          ? [...headingIds, ...serviceIds, ...ids]
          : [];
      },
    },
    {
      role: 'service_detail', patternId: 'service.booking_intent', contextRuleId: 'service.cta_corroborates_offer',
      status: 'context_only', evidenceFamily: 'role_specific_content_facts', explanation: 'Знайдено дію запису або замовлення; сама по собі вона не доводить сервісну сторінку.',
      matches: (spans) => spanIds(spans, (_span, text) => hasAny(text, bookingTerms[language])),
    },
    {
      role: 'product_detail', patternId: 'product.single_item_identity', contextRuleId: 'product.single_focus_with_attributes',
      status: 'candidate', evidenceFamily: 'role_specific_content_facts', explanation: 'Заголовок і основний текст послідовно описують один конкретний товар.',
      matches: (spans) => {
        const headings = spanIds(spans, (span, text) => span.kind === 'h1' && hasAny(text, productTerms[language]) && !hasAny(text, editorialHeadings[language]));
        const descriptions = spanIds(spans, (span, text) => span.kind !== 'h1' && hasAny(text, productTerms[language]));
        const attributes = spanIds(spans, (_span, text) => hasAny(text, productAttributes[language]));
        return headings.length && descriptions.length && attributes.length ? [...headings, ...descriptions, ...attributes] : [];
      },
    },
    {
      role: 'product_detail', patternId: 'product.price_or_availability', contextRuleId: 'product.single_focus_with_attributes',
      status: 'candidate', evidenceFamily: 'role_specific_content_facts', explanation: 'Комерційні дані стосуються сторінки з підтвердженим фокусом на одному товарі.',
      matches: (spans) => {
        const identity = spanIds(spans, (span, text) => span.kind === 'h1' && hasAny(text, productTerms[language]) && !hasAny(text, editorialHeadings[language]));
        if (!identity.length) return [];
        const commercial = spanIds(spans, (_span, text) => hasAny(text, commercialTerms[language]));
        return commercial.length ? [...identity, ...commercial] : [];
      },
    },
    {
      role: 'product_detail', patternId: 'product.purchase_action', contextRuleId: 'product.cta_corroborates_item',
      status: 'context_only', evidenceFamily: 'role_specific_content_facts', explanation: 'Знайдено дію купівлі; вона є лише контекстом і не класифікує сторінку самостійно.',
      matches: (spans) => spanIds(spans, (_span, text) => hasAny(text, purchaseTerms[language])),
    },
    {
      role: 'article', patternId: 'article.sustained_explanatory_body', contextRuleId: 'article.editorial_sequence',
      status: 'candidate', evidenceFamily: 'role_specific_content_facts', explanation: 'Заголовок задає редакційний намір, а кілька фрагментів основного тексту утворюють пояснювальний матеріал.',
      matches: (spans) => {
        const headings = spanIds(spans, (span, text) => span.kind === 'h1' && hasAny(text, editorialHeadings[language]));
        // Editorial section headings can establish the explanatory sequence
        // when the page's long-form body is emitted as one bounded text span.
        const body = spanIds(spans, (span, text) =>
          (span.kind === 'paragraph' || span.kind === 'heading') && hasAny(text, editorialBody[language]),
        );
        const paragraphs = spans.filter((span) => span.kind === 'paragraph' && normalizedText(span.text).length >= 35);
        const sustainedBody = paragraphs.length >= 2 || paragraphs.some((span) => normalizedText(span.text).length >= 120);
        return headings.length && body.length && sustainedBody ? [...headings, ...body, ...paragraphs.map((span) => span.id)] : [];
      },
    },
    {
      role: 'about_organization', patternId: 'about.organization_history_or_identity', contextRuleId: 'about.primary_organization_purpose',
      status: 'candidate', evidenceFamily: 'main_content_semantics', explanation: 'Основний вміст пояснює ідентичність, історію або команду організації.',
      matches: (spans) => {
        const identity = spanIds(spans, (span, text) => span.kind === 'h1' && hasAny(text, aboutTerms[language]));
        const context = spanIds(spans, (span, text) => span.kind === 'paragraph' && text.length >= 45);
        return identity.length && context.length ? [...identity, ...context] : [];
      },
    },
    {
      role: 'contact', patternId: 'contact.primary_contact_purpose', contextRuleId: 'contact.main_content_contact_intent',
      status: 'candidate', evidenceFamily: 'main_content_semantics', explanation: 'Основний вміст організований навколо способів зв’язку, а не випадкових контактів у футері.',
      matches: (spans) => {
        const intent = spanIds(spans, (span, text) => span.kind === 'h1' && hasAny(text, contactTerms[language]));
        const details = spanIds(spans, (span, text) => span.kind === 'paragraph' && (/@/.test(text) || /\+?\d[\d\s().-]{6,}/.test(text) || hasAny(text, contactTerms[language])));
        return intent.length && details.length ? [...intent, ...details] : [];
      },
    },
  ];
}

export function assessIeaTextContent(input: AssessIeaTextContentInput): IeaTextContentAssessment {
  const language = normalizeLanguage(input.htmlLang);
  if (!language.language) {
    return {
      pageUrl: input.pageUrl, layer: 'contextual_text_v1', language: null, languageStatus: language.status,
      disposition: 'lexical_unavailable', signals: [], requiresSharedAssessment: true,
    };
  }

  const signals = new Map<string, IeaTextSignal>();
  for (const rule of buildRules(language.language)) {
    const sourceSpanIds = [...new Set(rule.matches(input.spans))].sort();
    if (sourceSpanIds.length === 0) continue;
    const status = input.completeness === 'complete' ? rule.status : 'context_only';
    const deduplicationKey = `${rule.role}:${rule.patternId}:${sourceSpanIds.join(',')}`;
    const signal: IeaTextSignal = {
      id: `${input.observationId}:${rule.role}:${rule.patternId}`,
      role: rule.role,
      status,
      polarity: status === 'candidate' ? 'supports' : 'context_only',
      evidenceFamily: status === 'candidate' ? rule.evidenceFamily : null,
      extractionCompleteness: input.completeness,
      signalId: rule.patternId,
      patternId: rule.patternId,
      contextRuleId: input.completeness === 'complete' ? rule.contextRuleId : rule.incompleteContextRuleId ?? rule.contextRuleId,
      language: language.language,
      languagePackVersion: LANGUAGE_PACK_VERSION,
      sourceObservationId: input.observationId,
      sourceUrl: input.pageUrl,
      sourceSpanIds,
      deduplicationKey,
      explanation: rule.explanation,
    };
    signals.set(deduplicationKey, signal);
  }

  const orderedSignals = [...signals.values()].sort((left, right) =>
    left.role.localeCompare(right.role) || left.patternId.localeCompare(right.patternId),
  );
  return {
    pageUrl: input.pageUrl,
    layer: 'contextual_text_v1',
    language: language.language,
    languageStatus: 'supported',
    disposition: input.completeness !== 'complete'
      ? 'abstain'
      : orderedSignals.length > 0 ? 'signals_available' : 'abstain',
    signals: orderedSignals,
    requiresSharedAssessment: true,
  };
}
