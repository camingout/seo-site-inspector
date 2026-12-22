import { z } from 'zod';

export const diagnosticCollectionStatusSchema = z.enum([
  'available',
  'unavailable',
  'inconclusive',
]);
export type DiagnosticCollectionStatus = z.infer<typeof diagnosticCollectionStatusSchema>;

const diagnosticBase = {
  status: diagnosticCollectionStatusSchema,
  checkedAt: z.string().datetime({ offset: true }),
  source: z.string().min(1),
  note: z.string().nullable().default(null),
};

export const googleUrlInspectionEvidenceSchema = z.object({
  url: z.string().url(),
  verdict: z.string().nullable(),
  coverageState: z.string().nullable(),
  lastCrawlTime: z.string().datetime({ offset: true }).nullable(),
  googleCanonical: z.string().url().nullable(),
  userCanonical: z.string().url().nullable(),
  referringSitemaps: z.array(z.string().url()),
});
export type GoogleUrlInspectionEvidence = z.infer<typeof googleUrlInspectionEvidenceSchema>;

export const googlePresenceSignalSchema = z.object({
  kind: z.literal('google_presence'),
  ...diagnosticBase,
  checkedUrlCount: z.number().int().nonnegative().nullable(),
  indexedUrlCount: z.number().int().nonnegative().nullable(),
  evidenceUrls: z.array(z.string().url()).default([]),
  inspections: z.array(googleUrlInspectionEvidenceSchema).default([]),
}).superRefine((signal, context) => {
  if (signal.status === 'available' && (signal.checkedUrlCount === null || signal.indexedUrlCount === null)) {
    context.addIssue({ code: 'custom', message: 'Available Google Presence data requires checked and indexed URL counts.' });
  }
  if (signal.inspections.length > 0 && signal.checkedUrlCount !== null && signal.checkedUrlCount !== signal.inspections.length) {
    context.addIssue({ code: 'custom', message: 'Checked URL count must match successful URL inspection results.' });
  }
  if (signal.inspections.length > 0 && signal.indexedUrlCount !== null) {
    const passCount = signal.inspections.filter((inspection) => inspection.verdict === 'PASS').length;
    if (signal.indexedUrlCount !== passCount) {
      context.addIssue({ code: 'custom', message: 'Indexed URL count must match URL inspection results with a PASS verdict.' });
    }
  }
  if (signal.checkedUrlCount !== null && signal.indexedUrlCount !== null && signal.indexedUrlCount > signal.checkedUrlCount) {
    context.addIssue({ code: 'custom', message: 'Indexed URL count cannot exceed checked URL count.' });
  }
});
export type GooglePresenceSignal = z.infer<typeof googlePresenceSignalSchema>;

export const domainRegistrationSignalSchema = z.object({
  kind: z.literal('domain_registration'),
  ...diagnosticBase,
  registered: z.boolean().nullable(),
  registrationAt: z.string().datetime({ offset: true }).nullable(),
  expirationAt: z.string().datetime({ offset: true }).nullable(),
  registrar: z.string().nullable(),
});
export type DomainRegistrationSignal = z.infer<typeof domainRegistrationSignalSchema>;

export const sitemapFreshnessSignalSchema = z.object({
  kind: z.literal('sitemap_freshness'),
  ...diagnosticBase,
  documentCount: z.number().int().nonnegative().nullable(),
  inventoryStatus: z.enum(['complete', 'partial']).nullable().default(null),
  fetchFailureCount: z.number().int().nonnegative().nullable().default(null),
  truncated: z.boolean().nullable().default(null),
  totalUrlCount: z.number().int().nonnegative().nullable(),
  validLastmodCount: z.number().int().nonnegative().nullable(),
  newestLastmodAt: z.string().datetime({ offset: true }).nullable(),
  oldestLastmodAt: z.string().datetime({ offset: true }).nullable(),
  fetchedAt: z.string().datetime({ offset: true }).nullable(),
}).superRefine((signal, context) => {
  if (signal.validLastmodCount !== null && signal.totalUrlCount !== null && signal.validLastmodCount > signal.totalUrlCount) {
    context.addIssue({ code: 'custom', message: 'Valid lastmod count cannot exceed sitemap URL count.' });
  }
});
export type SitemapFreshnessSignal = z.infer<typeof sitemapFreshnessSignalSchema>;

export const siteDiagnosticSignalSchema = z.discriminatedUnion('kind', [
  googlePresenceSignalSchema,
  domainRegistrationSignalSchema,
  sitemapFreshnessSignalSchema,
]);
export type SiteDiagnosticSignal = z.infer<typeof siteDiagnosticSignalSchema>;

export const siteDiagnosticInsightSchema = z.object({
  code: z.string().min(1),
  severity: z.enum(['info', 'warning']),
  confidence: z.enum(['low', 'medium', 'high']),
  message: z.string().min(1),
  evidence: z.array(z.string().min(1)),
});
export type SiteDiagnosticInsight = z.infer<typeof siteDiagnosticInsightSchema>;

export const siteDiagnosticsSchema = z.object({
  generatedAt: z.string().datetime({ offset: true }),
  signals: z.array(siteDiagnosticSignalSchema),
  insights: z.array(siteDiagnosticInsightSchema),
});
export type SiteDiagnostics = z.infer<typeof siteDiagnosticsSchema>;

/**
 * Derives cautious cross-signal observations from already collected facts.
 * No network access, indexing verdicts, or technical Health Score changes occur here.
 */
export function deriveSiteDiagnosticInsights(
  signals: SiteDiagnosticSignal[],
  generatedAt: string,
): SiteDiagnosticInsight[] {
  const at = Date.parse(generatedAt);
  if (!Number.isFinite(at)) throw new RangeError('generatedAt must be a valid ISO timestamp');

  const insights: SiteDiagnosticInsight[] = [];
  const google = signals.find(
    (signal): signal is Extract<SiteDiagnosticSignal, { kind: 'google_presence' }> => signal.kind === 'google_presence',
  );
  const sitemap = signals.find(
    (signal): signal is Extract<SiteDiagnosticSignal, { kind: 'sitemap_freshness' }> => signal.kind === 'sitemap_freshness',
  );
  const domain = signals.find(
    (signal): signal is Extract<SiteDiagnosticSignal, { kind: 'domain_registration' }> => signal.kind === 'domain_registration',
  );

  // A zero PASS count is conclusive only when every inspected URL has an
  // explicit FAIL verdict. NEUTRAL/PARTIAL/null verdicts are not evidence
  // that the sample is absent from Google's index.
  const googleSampleIsConclusive = google !== undefined &&
    google.inspections.length > 0 &&
    google.inspections.length === google.checkedUrlCount &&
    google.inspections.every((inspection) => inspection.verdict === 'FAIL');

  const explicitIndexedCount = google?.inspections.filter((inspection) => inspection.verdict === 'PASS').length ?? 0;
  const explicitNotIndexedCount = google?.inspections.filter((inspection) => inspection.verdict === 'FAIL').length ?? 0;

  // Mixed samples are useful diagnostics too: report only the observed sample,
  // never extrapolate its ratio to the entire site.
  if (google?.status === 'available' && google.inspections.length > 0 &&
      explicitIndexedCount > 0 && explicitNotIndexedCount > 0) {
    insights.push({
      code: 'google_sample_has_unindexed_urls',
      severity: 'info',
      confidence: 'medium',
      message: 'У перевіреній вибірці є як URL із підтвердженою індексацією, так і URL без підтвердження індексації. Це не описує стан усього сайту.',
      evidence: [
        `Перевірено URL: ${google.inspections.length}`,
        `Підтверджено в індексі: ${explicitIndexedCount}`,
        `Не підтверджено в індексі: ${explicitNotIndexedCount}`,
        `Джерело: ${google.source}`,
      ],
    });
  }

  if (google?.status === 'available' && googleSampleIsConclusive &&
      google.checkedUrlCount !== null && google.checkedUrlCount > 0 && google.indexedUrlCount === 0) {
    insights.push({
      code: 'google_presence_not_confirmed',
      severity: 'warning',
      confidence: 'medium',
      message: 'Для перевіреної вибірки не знайдено підтверджених проіндексованих URL. Це не доводить, що весь сайт відсутній у Google.',
      evidence: [`Перевірено URL: ${google.checkedUrlCount}`, `Підтверджено в індексі: ${google.indexedUrlCount}`, `Джерело: ${google.source}`],
    });
  }

  if (google?.status === 'available' && googleSampleIsConclusive &&
      google.indexedUrlCount === 0 && sitemap?.status === 'available' &&
      (sitemap.totalUrlCount ?? 0) > 0) {
    insights.push({
      code: 'sitemap_does_not_confirm_indexing',
      severity: 'info',
      confidence: 'low',
      message: 'Наявність URL у sitemap сама по собі не підтверджує їх індексацію в Google.',
      evidence: [`URL у sitemap: ${sitemap.totalUrlCount}`, `Підтверджено в індексі у вибірці: ${google.indexedUrlCount}`],
    });
  }

  if (domain?.status === 'available' && domain.registered === true && domain.expirationAt) {
    const daysUntilExpiration = (Date.parse(domain.expirationAt) - at) / 86_400_000;
    if (daysUntilExpiration >= 0 && daysUntilExpiration <= 30) {
      insights.push({
        code: 'domain_expiration_approaching',
        severity: 'warning',
        confidence: 'medium',
        message: 'За даними RDAP, до зазначеної дати завершення реєстрації домену залишилося не більше 30 днів. Перевірте продовження у реєстратора.',
        evidence: [`Дата завершення: ${domain.expirationAt}`, `Джерело: ${domain.source}`],
      });
    }
  }

  if (sitemap?.status === 'available' && sitemap.inventoryStatus === 'partial') {
    insights.push({
      code: 'sitemap_inventory_incomplete',
      severity: 'warning',
      confidence: 'high',
      message: 'Інвентаризація sitemap завершилася не повністю. Кількість URL і показники lastmod можуть бути неповними; не використовуйте їх як повний опис sitemap сайту.',
      evidence: [
        `Документів sitemap: ${sitemap.documentCount ?? 'невідомо'}`,
        `Помилок отримання: ${sitemap.fetchFailureCount ?? 'невідомо'}`,
        `Обрізано за лімітом: ${sitemap.truncated === null ? 'невідомо' : sitemap.truncated ? 'так' : 'ні'}`,
      ],
    });
  }

  if (sitemap?.status === 'available' && sitemap.totalUrlCount !== null &&
      sitemap.totalUrlCount > 0 && sitemap.validLastmodCount !== null &&
      sitemap.validLastmodCount > 0 &&
      sitemap.validLastmodCount / sitemap.totalUrlCount < 0.5) {
    insights.push({
      code: 'sitemap_lastmod_coverage_low',
      severity: 'info',
      confidence: 'low',
      message: 'Менше половини URL у перевіреному інвентарі sitemap мають валідний lastmod. Перевірте генерацію метаданих; відсутність lastmod не означає, що сторінки не оновлюються.',
      evidence: [
        `URL у sitemap: ${sitemap.totalUrlCount}`,
        `Валідних lastmod: ${sitemap.validLastmodCount}`,
        `Покриття lastmod: ${Math.round((sitemap.validLastmodCount / sitemap.totalUrlCount) * 100)}%`,
      ],
    });
  }

  if (sitemap?.status === 'available' && sitemap.totalUrlCount !== null &&
      sitemap.totalUrlCount > 0 && sitemap.validLastmodCount === 0) {
    insights.push({
      code: 'sitemap_without_valid_lastmod',
      severity: 'info',
      confidence: 'high',
      message: 'У перевірених URL sitemap не знайдено валідних значень lastmod. Це обмежує сигнали про дату зміни, але не доводить застарілість контенту.',
      evidence: [`URL у sitemap: ${sitemap.totalUrlCount}`, `Валідних lastmod: ${sitemap.validLastmodCount}`],
    });
  }

  // Old lastmod values are a maintenance hint, not proof that the site content
  // is stale: a site may legitimately remain unchanged for months.
  if (sitemap?.status === 'available' && sitemap.newestLastmodAt) {
    const newestLastmodAt = Date.parse(sitemap.newestLastmodAt);
    const ageDays = (at - newestLastmodAt) / 86_400_000;
    if (ageDays > 180) {
      insights.push({
        code: 'sitemap_lastmod_appears_old',
        severity: 'info',
        confidence: 'low',
        message: 'Найновіше значення lastmod у sitemap старше 180 днів. Перевірте, чи sitemap оновлюється після змін контенту; це саме по собі не доводить застарілість сторінок.',
        evidence: [
          `Найновіший lastmod: ${sitemap.newestLastmodAt}`,
          `Вік за lastmod: приблизно ${Math.floor(ageDays)} днів`,
          ...(sitemap.fetchedAt ? [`Інвентар sitemap отримано: ${sitemap.fetchedAt}`] : []),
        ],
      });
    } else if (ageDays < -1) {
      insights.push({
        code: 'sitemap_lastmod_in_future',
        severity: 'warning',
        confidence: 'low',
        message: 'Найновіший lastmod у sitemap знаходиться більш ніж на добу в майбутньому відносно часу аудиту. Перевірте генератор sitemap і часові налаштування.',
        evidence: [
          `Найновіший lastmod: ${sitemap.newestLastmodAt}`,
          `Час аудиту: ${generatedAt}`,
        ],
      });
    }
  }

  return insights;
}
