import { normalizeUrl } from './url-normalizer.js';
import { isWithinCrawlScope } from './url-scope.js';
import type { PageTemplateSignal } from './page-template-signals.js';

export const MAX_TEMPLATE_AUDIT_PAGES = 25;
export const TEMPLATE_AUDIT_UNSELECTED_REASON = 'URL не вибрано для поглибленої перевірки шаблону; інвентаризацію враховано.';

export interface TemplateSitemapEntry {
  loc: string;
  lastmod?: string;
}

export interface TemplateAuditGroup {
  key: string;
  label: string;
  urlCount: number;
  selectedUrls: string[];
  /** Full sitemap URL set for reporting; deferred URLs are never promoted by Template Deep Audit. */
  candidateUrls: string[];
  /** Atomic locale groups in deterministic sampling order. */
  candidateGroups: string[][];
  /** Hreflang locale groups discovered from fetched representative HTML, including URLs absent from sitemap. */
  hreflangGroups?: string[][];
  /** Ancestor URL chains discovered from fetched representatives' BreadcrumbList data. */
  breadcrumbGroups?: string[][];
  /** HTML-derived signals observed on selected representatives. */
  detectedSignals?: Array<{ key: string; type: PageTemplateSignal['type']; confidence: number; evidence: string[]; representativeUrls: string[] }>;
  selectionReason: string;
}

export interface TemplateAuditPlan {
  version: 1;
  inventoryUrlCount: number;
  selectedUrlCount: number;
  templates: TemplateAuditGroup[];
}

interface Candidate {
  url: string;
  lastmod: number;
  segments: string[];
  logicalKey: string;
}

interface SelectionUnit {
  logicalKey: string;
  candidates: Candidate[];
  lastmod: number;
}

const LANGUAGE_PREFIXES = new Set([
  'ar', 'bg', 'ca', 'cs', 'da', 'de', 'el', 'en', 'es', 'et', 'fa', 'fi',
  'fr', 'he', 'hi', 'hr', 'hu', 'id', 'it', 'ja', 'ko', 'lt', 'lv', 'nl',
  'no', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sr', 'sv', 'th', 'tr', 'uk',
  'vi', 'zh',
]);

function dynamicSegment(value: string): boolean {
  return /^[0-9]+$/.test(value) ||
    /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(value) ||
    /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) ||
    /^[0-9a-f]{16,}$/i.test(value);
}

function slugSegment(value: string): boolean {
  return value.length >= 8 && /^[a-z0-9]+(?:-[a-z0-9]+)+$/i.test(value);
}

function isLanguagePrefix(value: string): boolean {
  const normalized = value.toLowerCase();
  const language = normalized.split('-', 1)[0] ?? normalized;
  return LANGUAGE_PREFIXES.has(language) &&
    /^[a-z]{2,3}(?:-[a-z]{4})?(?:-(?:[a-z]{2}|[0-9]{3}))?$/i.test(normalized);
}

function templateKey(segments: string[], siblingCounts: Map<string, Set<string>>): string {
  if (segments.length === 0) return '/';
  const normalized = segments.map((segment) => dynamicSegment(segment) ? ':id' : segment);
  const last = segments.at(-1)!;
  const dotIndex = last.lastIndexOf('.');
  const suffix = dotIndex > 0 ? last.slice(dotIndex + 1) : '';
  const extension = /^[a-z0-9]{1,8}$/i.test(suffix) ? last.slice(dotIndex) : '';
  const slug = extension ? last.slice(0, -extension.length) : last;
  // Flat routes still need to retain their file-extension family. A legacy
  // `/:page` bucket merged extensionless category pages with `.html` product
  // pages before any HTML could be inspected.
  if (normalized.length === 1) return extension ? `/:page${extension.toLowerCase()}` : '/:page';
  const prefix = '/' + segments.slice(0, -1).join('/');
  const siblings = siblingCounts.get(prefix);
  if (siblings && siblings.size >= 2 && (slugSegment(slug) || dynamicSegment(slug))) {
    normalized[normalized.length - 1] = `:slug${extension}`;
  }
  return '/' + normalized.join('/');
}

/**
 * Builds a sitemap-first template sampling plan. Locale-prefixed equivalents
 * are treated as one atomic candidate: either every known language URL is
 * selected, or none is. URL shape is only a preliminary grouping signal;
 * actual page type is inferred from the fetched HTML.
 */
export function createTemplateAuditPlan(
  entries: readonly TemplateSitemapEntry[],
  startUrl: string,
  maxPages = MAX_TEMPLATE_AUDIT_PAGES,
): TemplateAuditPlan {
  const normalizedStartUrl = normalizeUrl(startUrl);
  const unique = new Map<string, Candidate>();
  // A single language-looking first segment may be a real route (for example
  // /it/). Only collapse locale prefixes when the sitemap demonstrates at
  // least two distinct locale prefixes; HTML hreflang discovery handles any
  // additional counterparts for selected representatives.
  const localePrefixes = new Set<string>();
  for (const entry of entries) {
    try {
      const url = normalizeUrl(entry.loc);
      if (!isWithinCrawlScope(url, startUrl)) continue;
      const firstSegment = new URL(url).pathname.split('/').filter(Boolean)[0];
      if (firstSegment && isLanguagePrefix(firstSegment)) localePrefixes.add(firstSegment.toLowerCase());
    } catch {
      // Invalid sitemap locations are handled by the ordinary sitemap checks.
    }
  }
  const hasMultipleLocalePrefixes = localePrefixes.size >= 2;

  for (const entry of entries) {
    try {
      const url = normalizeUrl(entry.loc);
      if (!isWithinCrawlScope(url, startUrl)) continue;
      const parsed = new URL(url);
      let segments = url === normalizedStartUrl
        ? []
        : parsed.pathname.split('/').filter(Boolean).map((part) => {
            try { return decodeURIComponent(part); } catch { return part; }
          });
      // Treat known locale prefixes as a language dimension, not as a
      // different page template (/en/product and /ru/product are siblings).
      if (hasMultipleLocalePrefixes && segments.length > 0 && localePrefixes.has(segments[0]!.toLowerCase())) segments = segments.slice(1);
      const logicalKey = '/' + segments.join('/');
      const lastmod = entry.lastmod ? Date.parse(entry.lastmod) : 0;
      unique.set(url, {
        url,
        lastmod: Number.isFinite(lastmod) ? lastmod : 0,
        segments,
        logicalKey,
      });
    } catch {
      // Invalid sitemap locations are reported by the existing sitemap checks.
    }
  }

  if (!unique.has(normalizedStartUrl)) {
    unique.set(normalizedStartUrl, {
      url: normalizedStartUrl,
      lastmod: 0,
      segments: [],
      logicalKey: '/',
    });
  }

  const candidates = [...unique.values()];
  const siblings = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    if (candidate.segments.length < 2) continue;
    const prefix = '/' + candidate.segments.slice(0, -1).join('/');
    const values = siblings.get(prefix) ?? new Set<string>();
    values.add(candidate.segments.at(-1)!);
    siblings.set(prefix, values);
  }

  const grouped = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const key = templateKey(candidate.segments, siblings);
    const values = grouped.get(key) ?? [];
    values.push(candidate);
    grouped.set(key, values);
  }

  const templates = [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, values]) => {
      const unitsByKey = new Map<string, Candidate[]>();
      for (const candidate of values) {
        const unit = unitsByKey.get(candidate.logicalKey) ?? [];
        unit.push(candidate);
        unitsByKey.set(candidate.logicalKey, unit);
      }
      const units: SelectionUnit[] = [...unitsByKey.entries()].map(([logicalKey, unitCandidates]) => ({
        logicalKey,
        candidates: unitCandidates.sort((a, b) => a.url.localeCompare(b.url)),
        lastmod: Math.max(...unitCandidates.map((item) => item.lastmod)),
      })).sort((a, b) =>
        Number(b.logicalKey === '/') - Number(a.logicalKey === '/') ||
        b.lastmod - a.lastmod ||
        a.logicalKey.localeCompare(b.logicalKey),
      );
      return {
        key,
        label: key === '/' ? 'Головна сторінка' : key,
        urlCount: values.length,
        units,
        candidateUrls: units.flatMap((unit) => unit.candidates.map((item) => item.url)),
      };
    });

  const pageBudget = Number.isFinite(maxPages)
    ? Math.max(1, Math.min(MAX_TEMPLATE_AUDIT_PAGES, Math.floor(maxPages)))
    : MAX_TEMPLATE_AUDIT_PAGES;
  const selectedByKey = new Map<string, Candidate[]>();
  const selectedUnitKeys = new Map<string, Set<string>>();
  let remaining = pageBudget;

  const selectUnit = (template: typeof templates[number], unit: SelectionUnit): boolean => {
    if (unit.candidates.length > remaining) return false;
    const selected = selectedByKey.get(template.key) ?? [];
    selected.push(...unit.candidates);
    selectedByKey.set(template.key, selected);
    const unitKeys = selectedUnitKeys.get(template.key) ?? new Set<string>();
    unitKeys.add(unit.logicalKey);
    selectedUnitKeys.set(template.key, unitKeys);
    remaining -= unit.candidates.length;
    return true;
  };

  // Homepage and its locale variants are one indivisible representative group.
  const homepageTemplate = templates.find((template) => template.key === '/');
  const homepageUnit = homepageTemplate?.units.find((unit) => unit.logicalKey === '/');
  if (homepageTemplate && homepageUnit) selectUnit(homepageTemplate, homepageUnit);

  // Select one complete logical URL group per distinct preliminary template
  // before spending the remaining budget on additional examples.
  const otherTemplates = templates
    .filter((template) => template.key !== '/')
    .sort((a, b) => b.urlCount - a.urlCount || a.key.localeCompare(b.key));
  const selectedHierarchyRoots = new Set<string>();
  for (const template of otherTemplates) {
    // Deep slug buckets commonly represent products under a category, not
    // independent page templates. Sample one leaf per top-level hierarchy;
    // BreadcrumbList will reveal the actual category path and its ancestors.
    const segments = template.key.split('/').filter(Boolean);
    const isNestedSlugBucket = template.key.includes(':slug') && segments.length >= 2;
    const hierarchyRoot = isNestedSlugBucket ? segments[0] : null;
    if (hierarchyRoot && selectedHierarchyRoots.has(hierarchyRoot)) continue;
    const first = template.units.find((unit) => unit.candidates.length <= remaining);
    if (first && remaining > 0 && selectUnit(template, first) && hierarchyRoot) {
      selectedHierarchyRoots.add(hierarchyRoot);
    }
  }

  // Do not fill the remaining budget with arbitrary extra URLs. One complete
  // representative group per detected URL-shape candidate is the default;
  // the 25-page limit is a ceiling, never a sampling target.

  const plannedTemplates = templates.map((template) => {
    const selected = selectedByKey.get(template.key) ?? [];
    const selectedKeys = selectedUnitKeys.get(template.key) ?? new Set<string>();
    return {
      key: template.key,
      label: template.label,
      urlCount: template.urlCount,
      selectedUrls: selected.map((item) => item.url),
      candidateUrls: template.candidateUrls,
      candidateGroups: template.units.map((unit) => unit.candidates.map((candidate) => candidate.url)),
      selectionReason: selected.length === 0
        ? 'Повна мовна група не вмістилася в залишок глобального ліміту 25 HTML-сторінок'
        : selected.length < template.urlCount
          ? `Вибрано ${selectedKeys.size} представницьких груп із повними мовними версіями в межах ліміту 25 сторінок`
          : 'Перевірено всі URL цієї групи',
    };
  });

  return {
    version: 1,
    inventoryUrlCount: candidates.length,
    selectedUrlCount: plannedTemplates.reduce((sum, item) => sum + item.selectedUrls.length, 0),
    templates: plannedTemplates,
  };
}

/**
 * Attach a BreadcrumbList ancestor chain to the template of its source page.
 * Breadcrumb targets are selected for deep analysis but are not mislabeled as
 * hreflang counterparts. Targets may be absent from the sitemap inventory.
 */
export function includeTemplateBreadcrumbGroup(
  plan: TemplateAuditPlan,
  sourceUrl: string,
  targetUrls: readonly string[],
  excludedUrls: readonly string[] = [],
): TemplateAuditPlan {
  let source: string;
  try { source = normalizeUrl(sourceUrl); } catch { return plan; }
  const templateIndex = plan.templates.findIndex((template) => template.selectedUrls.includes(source));
  if (templateIndex < 0) return plan;
  const excluded = new Set(excludedUrls.flatMap((url) => {
    try { return [normalizeUrl(url)]; } catch { return []; }
  }));
  const merged = new Set<string>([source]);
  for (const rawUrl of targetUrls) {
    try {
      const target = normalizeUrl(rawUrl);
      if (!excluded.has(target)) merged.add(target);
    } catch { /* Ignore malformed relationship targets. */ }
  }
  const template = plan.templates[templateIndex]!;
  const groups = (template.breadcrumbGroups ?? [])
    .map((group) => group.filter((url) => !excluded.has(url)))
    .filter((group) => group.length > 0);
  for (const group of groups) {
    if (group.some((url) => merged.has(url))) for (const url of group) merged.add(url);
  }
  groups.push([...merged].sort());
  const templates = plan.templates.map((item, index) => {
    const selectedUrls = item.selectedUrls.filter((url) => !excluded.has(url));
    if (index !== templateIndex) return { ...item, selectedUrls };
    return {
      ...item,
      selectedUrls: [...new Set([...selectedUrls, ...merged])],
      breadcrumbGroups: groups,
    };
  });
  return {
    ...plan,
    selectedUrlCount: new Set(templates.flatMap((item) => item.selectedUrls)).size,
    templates,
  };
}

/**
 * Attach an atomically admitted hreflang group to the template of its source
 * representative. Hreflang URLs may be absent from the sitemap inventory.
 */
export function includeTemplateHreflangGroup(
  plan: TemplateAuditPlan,
  sourceUrl: string,
  targetUrls: readonly string[],
  excludedUrls: readonly string[] = [],
): TemplateAuditPlan {
  let source: string;
  try { source = normalizeUrl(sourceUrl); } catch { return plan; }
  const templateIndex = plan.templates.findIndex((template) =>
    template.selectedUrls.includes(source),
  );
  if (templateIndex < 0) return plan;

  const excluded = new Set(excludedUrls.flatMap((url) => {
    try { return [normalizeUrl(url)]; } catch { return []; }
  }));
  const groupUrls = new Set<string>([source]);
  for (const rawUrl of targetUrls) {
    try { groupUrls.add(normalizeUrl(rawUrl)); } catch { /* Ignore invalid relationship URLs. */ }
  }
  const merged = new Set(groupUrls);
  const template = plan.templates[templateIndex]!;
  const retainedGroups: string[][] = [];
  for (const existing of template.hreflangGroups ?? []) {
    const remainingUrls = existing.filter((url) => !excluded.has(url));
    if (remainingUrls.some((url) => merged.has(url))) {
      for (const url of remainingUrls) merged.add(url);
    } else if (remainingUrls.length > 0) {
      retainedGroups.push(remainingUrls);
    }
  }
  retainedGroups.push([...merged].sort());
  const hreflangGroups = retainedGroups;
  const templates = plan.templates.map((item, index) => {
    const selectedUrls = item.selectedUrls.filter((url) => !excluded.has(url));
    const existingGroups = (item.hreflangGroups ?? [])
      .map((group) => group.filter((url) => !excluded.has(url)))
      .filter((group) => group.length > 0);
    if (index === templateIndex) {
      return {
        ...item,
        selectedUrls: [...new Set([...selectedUrls, ...merged])],
        hreflangGroups,
      };
    }
    return {
      ...item,
      selectedUrls,
      hreflangGroups: existingGroups,
    };
  });
  return {
    ...plan,
    selectedUrlCount: new Set(templates.flatMap((item) => item.selectedUrls)).size,
    templates,
  };
}

/**
 * Adapt the initial URL-shape sample using HTML classifier signals. Probe up
 * to ten complete atomic sitemap groups per URL-shape bucket, subject to the
 * global 25-page budget. This gives mixed URL buckets more opportunities to
 * reveal distinct HTML templates without turning discovery into a full crawl.
 */
export function expandTemplateAuditPlan(
  plan: TemplateAuditPlan,
  pages: readonly { requestedUrl: string; parsed: { pageTemplateSignal: PageTemplateSignal } | null }[],
  terminalUrls: readonly string[],
  acceptedCount: number,
  maxPages = MAX_TEMPLATE_AUDIT_PAGES,
): { plan: TemplateAuditPlan; promotedUrls: string[] } {
  let remaining = Math.max(0, Math.min(MAX_TEMPLATE_AUDIT_PAGES, maxPages) - acceptedCount);
  const pageByUrl = new Map(pages.map((page) => [page.requestedUrl, page]));
  const terminal = new Set(terminalUrls);
  const promotedUrls: string[] = [];
  const globallySelected = new Set(plan.templates.flatMap((template) => template.selectedUrls));
  const groupIsTerminal = (urls: readonly string[]) => urls.every((url) => terminal.has(url));
  const templates = plan.templates.map((template) => {
    const selected = new Set(template.selectedUrls);
    // Older persisted sessions predate candidateGroups; keep them resumable.
    const candidateGroups = template.candidateGroups?.length
      ? template.candidateGroups
      : template.candidateUrls.map((url) => [url]);
    const selectedGroups = candidateGroups.filter((group) => group.some((url) => selected.has(url)));
    let shouldProbe = false;
    if (selectedGroups.length > 0 && selectedGroups.length < 10) {
      const latestGroup = selectedGroups[selectedGroups.length - 1]!;
      // Always compare one additional representative. Continue only while the
      // newest representative reveals a previously unseen semantic signature;
      // stop as soon as the same template signature repeats.
      const groupSignature = (group: readonly string[]): string | null => {
        const page = group.map((url) => pageByUrl.get(url)).find((item) => item?.parsed);
        const signal = page?.parsed?.pageTemplateSignal;
        if (!signal) return null;
        return JSON.stringify({
          type: signal.type,
          semanticStructure: [...signal.structuralFingerprint].sort(),
        });
      };
      const latestSignature = groupSignature(latestGroup);
      const priorSignatures = selectedGroups.slice(0, -1)
        .map(groupSignature)
        .filter((value): value is string => value !== null);
      shouldProbe = groupIsTerminal(latestGroup) &&
        (selectedGroups.length === 1 || (latestSignature !== null && !priorSignatures.includes(latestSignature)));
    }
    if (shouldProbe && remaining > 0) {
      // A hreflang URL may already be admitted under another URL-shape
      // template. Never promote its candidate group a second time.
      const nextGroup = candidateGroups.find((group) => !group.some((url) => globallySelected.has(url)));
      if (nextGroup && nextGroup.length <= remaining) {
        for (const url of nextGroup) {
          selected.add(url);
          globallySelected.add(url);
          promotedUrls.push(url);
        }
        remaining -= nextGroup.length;
      }
    }

    const detected = new Map<string, { key: string; type: PageTemplateSignal['type']; confidence: number; evidence: string[]; representativeUrls: string[] }>();
    const selectedUrls = [...new Set([
      ...candidateGroups.filter((group) => group.some((url) => selected.has(url))).flat(),
      ...(template.hreflangGroups ?? []).flat(),
      ...(template.breadcrumbGroups ?? []).flat(),
    ])];
    for (const url of selectedUrls) selected.add(url);
    // Build the observed signals from every admitted locale URL, including
    // hreflang counterparts that were not listed in the sitemap.
    for (const url of selectedUrls) {
      const signal = pageByUrl.get(url)?.parsed?.pageTemplateSignal;
      if (!signal) continue;
      const key = JSON.stringify({
        type: signal.type,
        semanticStructure: [...signal.structuralFingerprint].sort(),
      });
      const current = detected.get(key) ?? {
        key, type: signal.type, confidence: signal.confidence, evidence: [...signal.evidence], representativeUrls: [],
      };
      current.confidence = Math.min(current.confidence, signal.confidence);
      current.evidence = [...new Set([...current.evidence, ...signal.evidence])];
      current.representativeUrls.push(url);
      detected.set(key, current);
    }
    return {
      ...template,
      selectedUrls,
      detectedSignals: [...detected.values()],
      selectionReason: selectedUrls.length === 0
        ? template.selectionReason
        : selectedUrls.length < template.urlCount
          ? `Адаптивно перевірено ${selectedUrls.length} URL у повних мовних групах; ліміт 25 сторінок не перевищено`
          : 'Перевірено всі URL цієї групи',
    };
  });
  return {
    plan: { ...plan, selectedUrlCount: new Set(templates.flatMap((template) => template.selectedUrls)).size, templates },
    promotedUrls,
  };
}
