/**
 * Human-reviewed text fixtures for the deterministic IEA second classifier layer.
 *
 * These fixtures define expected lexical/contextual observations only. They do
 * not implement extraction, emit runtime signals, or define numeric scoring.
 */
export type IeaLayerTwoLanguage = 'uk' | 'ru' | 'en' | 'unknown';
export type IeaLayerTwoRole =
  | 'product_detail'
  | 'category_listing'
  | 'article'
  | 'service_detail'
  | 'contact'
  | 'about_organization'
  | 'home';

export interface IeaLayerTwoTextSpan {
  id: string;
  kind: 'h1' | 'heading' | 'paragraph' | 'list_item';
  text: string;
}

export interface IeaLayerTwoExpectedSignal {
  id: string;
  role: IeaLayerTwoRole;
  polarity: 'supports' | 'context_only';
  patternId: string;
  contextRuleId: string;
  sourceSpanIds: string[];
  /** Repeated renderings of one claim must collapse to one evidence unit. */
  deduplicationKey: string;
}

export interface IeaLayerTwoTextFixture {
  id: string;
  purpose: string;
  htmlLang: string | null;
  language: IeaLayerTwoLanguage;
  languageBasis: 'valid_html_lang' | 'missing_html_lang' | 'invalid_html_lang' | 'mixed_content';
  extraction: 'complete' | 'truncated';
  mainContent: IeaLayerTwoTextSpan[];
  /** Text outside the primary content must never produce lexical role signals. */
  excludedContent?: Array<{
    id: string;
    region: 'global_navigation' | 'footer' | 'cookie_notice';
    text: string;
  }>;
  expectedLayerOneHints: IeaLayerTwoRole[];
  expectedSignals: IeaLayerTwoExpectedSignal[];
  expectedAbsentRoles: Array<{
    role: IeaLayerTwoRole;
    reason: string;
  }>;
  expectedDisposition: 'role_candidate' | 'abstain' | 'lexical_unavailable';
}

export const ieaLayerTwoTextFixtures: IeaLayerTwoTextFixture[] = [
  {
    id: 'l2-uk-service-detail-no-schema',
    purpose: 'A concrete Ukrainian service proposition with process and booking intent, without Service markup.',
    htmlLang: 'uk-UA',
    language: 'uk',
    languageBasis: 'valid_html_lang',
    extraction: 'complete',
    mainContent: [
      { id: 'h1', kind: 'h1', text: 'Хімчистка м’яких меблів у Києві' },
      { id: 'p1', kind: 'paragraph', text: 'Ми чистимо дивани, крісла та матраци від побутових забруднень і запахів.' },
      { id: 'p2', kind: 'paragraph', text: 'Майстер оцінює матеріал, підбирає засіб і виконує глибоке очищення на місці.' },
      { id: 'p3', kind: 'paragraph', text: 'Після обробки меблі швидше висихають, а поверхня не пошкоджується.' },
      { id: 'p4', kind: 'paragraph', text: 'Залиште заявку, щоб узгодити дату виїзду майстра.' },
    ],
    expectedLayerOneHints: [],
    expectedSignals: [
      { id: 's1', role: 'service_detail', polarity: 'supports', patternId: 'service.specific_proposition', contextRuleId: 'service.single_offer_with_delivery', sourceSpanIds: ['h1', 'p1', 'p2'], deduplicationKey: 'service-offer-1' },
      { id: 's2', role: 'service_detail', polarity: 'supports', patternId: 'service.process_or_outcome', contextRuleId: 'service.single_offer_with_delivery', sourceSpanIds: ['p2', 'p3'], deduplicationKey: 'service-delivery-1' },
      { id: 's3', role: 'service_detail', polarity: 'context_only', patternId: 'service.booking_intent', contextRuleId: 'service.cta_corroborates_offer', sourceSpanIds: ['p4'], deduplicationKey: 'service-booking-1' },
    ],
    expectedAbsentRoles: [
      { role: 'product_detail', reason: 'Cleaning equipment/materials are not one concrete product offered for purchase.' },
      { role: 'article', reason: 'The content is a service proposition, not a sustained editorial explanation.' },
    ],
    expectedDisposition: 'role_candidate',
  },
  {
    id: 'l2-ru-service-detail-no-schema',
    purpose: 'A Russian service page describes a distinct service, its audience, process, and result.',
    htmlLang: 'ru',
    language: 'ru',
    languageBasis: 'valid_html_lang',
    extraction: 'complete',
    mainContent: [
      { id: 'h1', kind: 'h1', text: 'Ремонт и обслуживание мотоциклов' },
      { id: 'p1', kind: 'paragraph', text: 'Проводим диагностику двигателя, замену расходных материалов и настройку тормозной системы.' },
      { id: 'p2', kind: 'paragraph', text: 'Перед ремонтом мастер проверяет узлы и согласовывает перечень работ с владельцем.' },
      { id: 'p3', kind: 'paragraph', text: 'После обслуживания проверяем работу систем и выдаём рекомендации по дальнейшей эксплуатации.' },
      { id: 'p4', kind: 'paragraph', text: 'Запишитесь на обслуживание, выбрав удобный день.' },
    ],
    expectedLayerOneHints: [],
    expectedSignals: [
      { id: 's1', role: 'service_detail', polarity: 'supports', patternId: 'service.specific_proposition', contextRuleId: 'service.single_offer_with_delivery', sourceSpanIds: ['h1', 'p1', 'p2'], deduplicationKey: 'service-offer-2' },
      { id: 's2', role: 'service_detail', polarity: 'supports', patternId: 'service.process_or_outcome', contextRuleId: 'service.single_offer_with_delivery', sourceSpanIds: ['p2', 'p3'], deduplicationKey: 'service-delivery-2' },
      { id: 's3', role: 'service_detail', polarity: 'context_only', patternId: 'service.booking_intent', contextRuleId: 'service.cta_corroborates_offer', sourceSpanIds: ['p4'], deduplicationKey: 'service-booking-2' },
    ],
    expectedAbsentRoles: [
      { role: 'product_detail', reason: 'Motorcycle components are mentioned as repair objects, not as a single product for sale.' },
      { role: 'article', reason: 'The page offers work to a customer rather than presenting an editorial body.' },
    ],
    expectedDisposition: 'role_candidate',
  },
  {
    id: 'l2-en-service-detail-no-schema',
    purpose: 'An English service page describes a specific service and delivery outcome without requiring Service markup.',
    htmlLang: 'en',
    language: 'en',
    languageBasis: 'valid_html_lang',
    extraction: 'complete',
    mainContent: [
      { id: 'h1', kind: 'h1', text: 'Residential carpet cleaning' },
      { id: 'p1', kind: 'paragraph', text: 'We deep-clean fitted carpets and rugs to remove embedded dirt, stains, and everyday odours.' },
      { id: 'p2', kind: 'paragraph', text: 'A technician inspects the fibres, selects a suitable treatment, and cleans the carpet at your property.' },
      { id: 'p3', kind: 'paragraph', text: 'The treatment lifts soil from the pile and helps the carpet dry without leaving sticky residue.' },
      { id: 'p4', kind: 'paragraph', text: 'Request a visit and choose a convenient appointment.' },
    ],
    expectedLayerOneHints: [],
    expectedSignals: [
      { id: 's1', role: 'service_detail', polarity: 'supports', patternId: 'service.specific_proposition', contextRuleId: 'service.single_offer_with_delivery', sourceSpanIds: ['h1', 'p1', 'p2'], deduplicationKey: 'service-offer-3' },
      { id: 's2', role: 'service_detail', polarity: 'supports', patternId: 'service.process_or_outcome', contextRuleId: 'service.single_offer_with_delivery', sourceSpanIds: ['p2', 'p3'], deduplicationKey: 'service-delivery-3' },
      { id: 's3', role: 'service_detail', polarity: 'context_only', patternId: 'service.booking_intent', contextRuleId: 'service.cta_corroborates_offer', sourceSpanIds: ['p4'], deduplicationKey: 'service-booking-3' },
    ],
    expectedAbsentRoles: [
      { role: 'product_detail', reason: 'Carpets are the objects being cleaned, not a product being sold.' },
      { role: 'article', reason: 'The content is a direct service offer, not editorial guidance.' },
    ],
    expectedDisposition: 'role_candidate',
  },
  {
    id: 'l2-uk-product-detail',
    purpose: 'A single product is identified with attributes, availability, and a purchase action.',
    htmlLang: 'uk',
    language: 'uk',
    languageBasis: 'valid_html_lang',
    extraction: 'complete',
    mainContent: [
      { id: 'h1', kind: 'h1', text: 'Мотошолом Trail X Carbon' },
      { id: 'p1', kind: 'paragraph', text: 'Мотошолом для дорожних і туристичних поїздок із карбоновою зовнішньою оболонкою.' },
      { id: 'p2', kind: 'paragraph', text: 'Розмір: M. Вага: 1350 г. Колір: матовий чорний.' },
      { id: 'p3', kind: 'paragraph', text: 'Ціна: 12 900 грн. Товар є в наявності.' },
      { id: 'p4', kind: 'paragraph', text: 'Оберіть розмір і додайте шолом до кошика.' },
    ],
    expectedLayerOneHints: [],
    expectedSignals: [
      { id: 's1', role: 'product_detail', polarity: 'supports', patternId: 'product.single_item_identity', contextRuleId: 'product.single_focus_with_attributes', sourceSpanIds: ['h1', 'p1', 'p2'], deduplicationKey: 'product-identity-1' },
      { id: 's2', role: 'product_detail', polarity: 'supports', patternId: 'product.price_or_availability', contextRuleId: 'product.single_focus_with_attributes', sourceSpanIds: ['p2', 'p3'], deduplicationKey: 'product-commercial-1' },
      { id: 's3', role: 'product_detail', polarity: 'context_only', patternId: 'product.purchase_action', contextRuleId: 'product.cta_corroborates_item', sourceSpanIds: ['p4'], deduplicationKey: 'product-action-1' },
    ],
    expectedAbsentRoles: [
      { role: 'article', reason: 'The body describes one purchasable item rather than an editorial discussion.' },
      { role: 'service_detail', reason: 'No service proposition or service delivery is offered.' },
    ],
    expectedDisposition: 'role_candidate',
  },
  {
    id: 'l2-en-product-detail',
    purpose: 'A single product page has coherent identity, specifications, stock, and purchase intent.',
    htmlLang: 'en-GB',
    language: 'en',
    languageBasis: 'valid_html_lang',
    extraction: 'complete',
    mainContent: [
      { id: 'h1', kind: 'h1', text: 'Summit touring gloves' },
      { id: 'p1', kind: 'paragraph', text: 'Waterproof motorcycle gloves with a reinforced palm and an adjustable wrist closure.' },
      { id: 'p2', kind: 'paragraph', text: 'Available in sizes S to XL. Material: goatskin leather with a waterproof membrane.' },
      { id: 'p3', kind: 'paragraph', text: 'Price: £84.95. In stock and ready to dispatch.' },
      { id: 'p4', kind: 'paragraph', text: 'Choose your size and add the gloves to your basket.' },
    ],
    expectedLayerOneHints: [],
    expectedSignals: [
      { id: 's1', role: 'product_detail', polarity: 'supports', patternId: 'product.single_item_identity', contextRuleId: 'product.single_focus_with_attributes', sourceSpanIds: ['h1', 'p1', 'p2'], deduplicationKey: 'product-identity-2' },
      { id: 's2', role: 'product_detail', polarity: 'supports', patternId: 'product.price_or_availability', contextRuleId: 'product.single_focus_with_attributes', sourceSpanIds: ['p2', 'p3'], deduplicationKey: 'product-commercial-2' },
      { id: 's3', role: 'product_detail', polarity: 'context_only', patternId: 'product.purchase_action', contextRuleId: 'product.cta_corroborates_item', sourceSpanIds: ['p4'], deduplicationKey: 'product-action-2' },
    ],
    expectedAbsentRoles: [
      { role: 'article', reason: 'The content focuses on one item and its purchase, not editorial analysis.' },
      { role: 'service_detail', reason: 'No service is offered.' },
    ],
    expectedDisposition: 'role_candidate',
  },
  {
    id: 'l2-ru-article',
    purpose: 'A Russian editorial article has a sustained explanatory body; article markup and author metadata are optional.',
    htmlLang: 'ru-RU',
    language: 'ru',
    languageBasis: 'valid_html_lang',
    extraction: 'complete',
    mainContent: [
      { id: 'h1', kind: 'h1', text: 'Как подготовить мотоцикл к дальней поездке' },
      { id: 'p1', kind: 'paragraph', text: 'Перед путешествием важно проверить техническое состояние мотоцикла и заранее спланировать маршрут.' },
      { id: 'h2', kind: 'heading', text: 'Проверка перед выездом' },
      { id: 'p2', kind: 'paragraph', text: 'Начните с давления в шинах, состояния тормозных колодок и уровня технических жидкостей.' },
      { id: 'p3', kind: 'paragraph', text: 'Затем осмотрите цепь, световые приборы и крепления багажа. Обнаруженные неисправности лучше устранить до поездки.' },
      { id: 'h3', kind: 'heading', text: 'Что взять с собой' },
      { id: 'p4', kind: 'paragraph', text: 'Подготовьте документы, базовый набор инструментов и средства защиты от дождя.' },
    ],
    expectedLayerOneHints: [],
    expectedSignals: [
      { id: 's1', role: 'article', polarity: 'supports', patternId: 'article.sustained_explanatory_body', contextRuleId: 'article.editorial_sequence', sourceSpanIds: ['h1', 'p1', 'h2', 'p2', 'p3', 'h3', 'p4'], deduplicationKey: 'article-body-1' },
    ],
    expectedAbsentRoles: [
      { role: 'product_detail', reason: 'Equipment and tools are discussed as advice, not as one product offered for purchase.' },
      { role: 'service_detail', reason: 'The article gives preparation advice and does not offer work to a customer.' },
    ],
    expectedDisposition: 'role_candidate',
  },
  {
    id: 'l2-en-article-product-mentions',
    purpose: 'An editorial comparison mentions products and prices without becoming a product detail page.',
    htmlLang: 'en',
    language: 'en',
    languageBasis: 'valid_html_lang',
    extraction: 'complete',
    mainContent: [
      { id: 'h1', kind: 'h1', text: 'How to choose touring gloves' },
      { id: 'p1', kind: 'paragraph', text: 'This guide compares several glove designs and explains how fit, lining, and waterproofing affect comfort.' },
      { id: 'p2', kind: 'paragraph', text: 'Some models cost more because they use premium leather, but price alone does not indicate better protection.' },
      { id: 'p3', kind: 'paragraph', text: 'Compare the construction and intended use before choosing a pair for your own riding conditions.' },
    ],
    expectedLayerOneHints: [],
    expectedSignals: [
      { id: 's1', role: 'article', polarity: 'supports', patternId: 'article.sustained_explanatory_body', contextRuleId: 'article.editorial_sequence', sourceSpanIds: ['h1', 'p1', 'p2', 'p3'], deduplicationKey: 'article-body-2' },
    ],
    expectedAbsentRoles: [
      { role: 'product_detail', reason: 'Multiple models are compared; there is no single-item identity, offer, or purchase action.' },
      { role: 'service_detail', reason: 'No distinct service proposition is present.' },
    ],
    expectedDisposition: 'role_candidate',
  },
  {
    id: 'l2-uk-about-incidental-service-terms',
    purpose: 'An organization/about page mentions services but does not describe one distinct service proposition.',
    htmlLang: 'uk',
    language: 'uk',
    languageBasis: 'valid_html_lang',
    extraction: 'complete',
    mainContent: [
      { id: 'h1', kind: 'h1', text: 'Про компанію' },
      { id: 'p1', kind: 'paragraph', text: 'Компанію засновано у 2012 році командою інженерів, які працювали в автомобільній галузі.' },
      { id: 'p2', kind: 'paragraph', text: 'Сьогодні ми розвиваємо бізнес і підтримуємо партнерів у різних регіонах країни.' },
      { id: 'p3', kind: 'paragraph', text: 'Серед наших напрямів є консультації, ремонт і технічне обслуговування, але ця сторінка розповідає про історію та команду.' },
      { id: 'p4', kind: 'paragraph', text: 'Наша мета — будувати довгострокові відносини з клієнтами та партнерами.' },
    ],
    expectedLayerOneHints: [],
    expectedSignals: [
      { id: 's1', role: 'about_organization', polarity: 'supports', patternId: 'about.organization_history_or_identity', contextRuleId: 'about.primary_organization_purpose', sourceSpanIds: ['h1', 'p1', 'p2', 'p4'], deduplicationKey: 'about-identity-1' },
    ],
    expectedAbsentRoles: [
      { role: 'service_detail', reason: 'Service terms are an incidental list; no one service has a proposition, delivery process, or outcome.' },
      { role: 'product_detail', reason: 'No concrete product is identified or offered.' },
    ],
    expectedDisposition: 'role_candidate',
  },
  {
    id: 'l2-en-service-words-in-global-chrome-only',
    purpose: 'Service words in navigation/footer must not create a service signal when absent from main content.',
    htmlLang: 'en',
    language: 'en',
    languageBasis: 'valid_html_lang',
    extraction: 'complete',
    mainContent: [
      { id: 'h1', kind: 'h1', text: 'About our company' },
      { id: 'p1', kind: 'paragraph', text: 'We design durable components for demanding outdoor conditions.' },
      { id: 'p2', kind: 'paragraph', text: 'Our team works with manufacturers across Europe.' },
    ],
    excludedContent: [
      { id: 'nav1', region: 'global_navigation', text: 'Services · Repairs · Book a service' },
      { id: 'footer1', region: 'footer', text: 'Contact us for maintenance services and support.' },
    ],
    expectedLayerOneHints: [],
    expectedSignals: [
      { id: 's1', role: 'about_organization', polarity: 'supports', patternId: 'about.organization_history_or_identity', contextRuleId: 'about.primary_organization_purpose', sourceSpanIds: ['h1', 'p2'], deduplicationKey: 'about-identity-2' },
    ],
    expectedAbsentRoles: [
      { role: 'service_detail', reason: 'All service-related terms are outside the bounded main-content region.' },
      { role: 'contact', reason: 'Contact wording occurs only in the footer.' },
    ],
    expectedDisposition: 'role_candidate',
  },
  {
    id: 'l2-uk-duplicate-claim-deduplication',
    purpose: 'A repeated product claim across heading and body is one evidence unit, not multiple independent signals.',
    htmlLang: 'uk',
    language: 'uk',
    languageBasis: 'valid_html_lang',
    extraction: 'complete',
    mainContent: [
      { id: 'h1', kind: 'h1', text: 'Мотошолом Trail X Carbon' },
      { id: 'p1', kind: 'paragraph', text: 'Мотошолом Trail X Carbon має карбонову оболонку та вагу 1350 г.' },
      { id: 'p2', kind: 'paragraph', text: 'Модель доступна у розмірах M і L. Ціна — 12 900 грн.' },
    ],
    expectedLayerOneHints: [],
    expectedSignals: [
      { id: 's1', role: 'product_detail', polarity: 'supports', patternId: 'product.single_item_identity', contextRuleId: 'product.single_focus_with_attributes', sourceSpanIds: ['h1', 'p1'], deduplicationKey: 'product-identity-duplicate-claim' },
      { id: 's2', role: 'product_detail', polarity: 'supports', patternId: 'product.price_or_availability', contextRuleId: 'product.single_focus_with_attributes', sourceSpanIds: ['p2'], deduplicationKey: 'product-commercial-duplicate-claim' },
    ],
    expectedAbsentRoles: [
      { role: 'article', reason: 'The repeated product name does not create editorial intent.' },
    ],
    expectedDisposition: 'role_candidate',
  },
  {
    id: 'l2-uk-truncated-service-content',
    purpose: 'A truncated excerpt cannot claim absence of the service delivery details that may occur later.',
    htmlLang: 'uk',
    language: 'uk',
    languageBasis: 'valid_html_lang',
    extraction: 'truncated',
    mainContent: [
      { id: 'h1', kind: 'h1', text: 'Ремонт пральних машин' },
      { id: 'p1', kind: 'paragraph', text: 'Виконуємо ремонт пральних машин різних виробників.' },
    ],
    expectedLayerOneHints: [],
    expectedSignals: [
      { id: 's1', role: 'service_detail', polarity: 'context_only', patternId: 'service.specific_proposition', contextRuleId: 'service.incomplete_content_no_qualification', sourceSpanIds: ['h1', 'p1'], deduplicationKey: 'service-truncated-1' },
    ],
    expectedAbsentRoles: [
      { role: 'service_detail', reason: 'The truncated snapshot lacks corroboration; do not infer a negative or a qualified role.' },
      { role: 'product_detail', reason: 'No single product is offered.' },
    ],
    expectedDisposition: 'abstain',
  },
  {
    id: 'l2-unknown-language-no-lexical-classification',
    purpose: 'Without a reliable html lang value, language-specific lexical rules are unavailable.',
    htmlLang: null,
    language: 'unknown',
    languageBasis: 'missing_html_lang',
    extraction: 'complete',
    mainContent: [
      { id: 'h1', kind: 'h1', text: 'Хімчистка диванів та крісел' },
      { id: 'p1', kind: 'paragraph', text: 'Очищуємо меблі на місці та допомагаємо усунути складні плями.' },
      { id: 'p2', kind: 'paragraph', text: 'Залиште заявку, щоб домовитися про виїзд майстра.' },
    ],
    expectedLayerOneHints: [],
    expectedSignals: [],
    expectedAbsentRoles: [
      { role: 'service_detail', reason: 'Language cannot be inferred from the domain, URL, or isolated vocabulary.' },
      { role: 'product_detail', reason: 'No structural hint or reliable language pack is available.' },
    ],
    expectedDisposition: 'lexical_unavailable',
  },
];
