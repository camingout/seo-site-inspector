import { normalizeUrl } from './url-normalizer.js';
import { isWithinCrawlScope } from './url-scope.js';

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
  /** Full sitemap URL set for adaptive expansion; stripped from the public report. */
  candidateUrls: string[];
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
  path: string;
  segments: string[];
}

function dynamicSegment(value: string): boolean {
  return /^\d+$/.test(value) ||
    /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(value) ||
    /^\d{4}-\d{2}-\d{2}$/.test(value) ||
    /^[0-9a-f]{16,}$/i.test(value);
}

function slugSegment(value: string): boolean {
  return value.length >= 8 && /^[a-z0-9]+(?:-[a-z0-9]+)+$/i.test(value);
}

function templateKey(candidate: Candidate, siblingCounts: Map<string, Set<string>>): string {
  if (candidate.segments.length === 0) return '/';
  const segments = candidate.segments.map((segment) => dynamicSegment(segment) ? ':id' : segment);
  const last = candidate.segments.at(-1)!;
  const extension = last.match(/(\.[a-z0-9]{1,8})$/i)?.[1] ?? '';
  const slug = extension ? last.slice(0, -extension.length) : last;

  // URL shape is only an inventory signal. A flat URL may represent a product,
  // category, article or service page; defer semantic classification until HTML
  // signals (Schema.org, DOM structure and navigation) have been inspected.
  if (segments.length === 1) return '/:page';
  const prefix = '/' + candidate.segments.slice(0, -1).join('/');
  const siblings = siblingCounts.get(prefix);
  if (siblings && siblings.size >= 2 && (slugSegment(slug) || dynamicSegment(slug))) {
    // Preserve a file suffix as part of the URL shape, without assigning it
    // semantic meaning (for example, .html does not imply a product page).
    segments[segments.length - 1] = `:slug${extension}`;
  }
  return '/' + segments.join('/');
}

/**
 * Builds a deterministic sitemap-first template sampling plan.
 * URL shapes are inferred conservatively from path depth, stable prefixes,
 * and obvious identifiers; page HTML is still inspected by the normal checks engine.
 */
export function createTemplateAuditPlan(
  entries: readonly TemplateSitemapEntry[],
  startUrl: string,
  maxPages = MAX_TEMPLATE_AUDIT_PAGES,
): TemplateAuditPlan {
  const normalizedStartUrl = normalizeUrl(startUrl);
  const unique = new Map<string, Candidate>();
  for (const entry of entries) {
    try {
      const url = normalizeUrl(entry.loc);
      if (!isWithinCrawlScope(url, startUrl)) continue;
      const parsed = new URL(url);
      const segments = url === normalizedStartUrl ? [] : parsed.pathname.split('/').filter(Boolean).map((part) => {
        try { return decodeURIComponent(part); } catch { return part; }
      });
      const lastmod = entry.lastmod ? Date.parse(entry.lastmod) : 0;
      unique.set(url, {
        url,
        lastmod: Number.isFinite(lastmod) ? lastmod : 0,
        path: parsed.pathname,
        segments,
      });
    } catch {
      // Invalid sitemap locations are reported by the existing sitemap checks.
    }
  }

  // The audited start URL is always the homepage representative, even when
  // it is absent from the sitemap or uses a language-prefixed path.
  if (!unique.has(normalizedStartUrl)) {
    const parsedStart = new URL(normalizedStartUrl);
    unique.set(normalizedStartUrl, {
      url: normalizedStartUrl,
      lastmod: 0,
      path: parsedStart.pathname,
      segments: [],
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

  const groups = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const key = templateKey(candidate, siblings);
    const values = groups.get(key) ?? [];
    values.push(candidate);
    groups.set(key, values);
  }

  const templates = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, values]) => {
      // Keep the full ordered candidate list in the plan. The global 25-page
      // budget is applied below, so per-template candidate truncation would
      // leave discovery slots unused on sites with only a few large templates.
      const candidates = [...values].sort((a, b) =>
        b.lastmod - a.lastmod || a.url.localeCompare(b.url),
      );
      return {
        key,
        label: key === '/' ? 'Головна сторінка' : key,
        urlCount: values.length,
        candidates,
        candidateUrls: [...values].sort((a, b) => b.lastmod - a.lastmod || a.url.localeCompare(b.url)).map((item) => item.url),
      };
    });

  // The cap applies to the whole discovery phase, not independently to each
  // URL pattern. It can be lower than 25 when the caller requested a smaller
  // total crawl limit. Always reserve the first slot for the homepage.
  const selectedByKey = new Map<string, Candidate[]>();
  const pageBudget = Number.isFinite(maxPages)
    ? Math.max(1, Math.min(MAX_TEMPLATE_AUDIT_PAGES, Math.floor(maxPages)))
    : MAX_TEMPLATE_AUDIT_PAGES;
  let remaining = pageBudget;
  const homepage = templates.find((template) => template.key === '/');
  if (homepage?.candidates[0]) {
    selectedByKey.set(homepage.key, [homepage.candidates[0]]);
    remaining -= 1;
  }

  // Give each distinct template one representative before spending the
  // remaining budget on additional examples. Larger groups are prioritized
  // deterministically if a site exposes more than 25 distinct URL patterns.
  const otherTemplates = templates
    .filter((template) => template.key !== '/')
    .sort((a, b) => b.urlCount - a.urlCount || a.key.localeCompare(b.key));
  for (const template of otherTemplates) {
    if (remaining <= 0) break;
    const first = template.candidates[0];
    if (!first) continue;
    selectedByKey.set(template.key, [first]);
    remaining -= 1;
  }

  // Round-robin expansion avoids allowing one large template to consume the
  // remaining slots while other selected templates receive no second sample.
  let sampleIndex = 1;
  while (remaining > 0) {
    let added = false;
    for (const template of otherTemplates) {
      if (remaining <= 0) break;
      const candidate = template.candidates[sampleIndex];
      const selected = selectedByKey.get(template.key);
      if (!candidate || !selected || selected.length >= template.candidates.length) continue;
      selected.push(candidate);
      remaining -= 1;
      added = true;
    }
    if (!added) break;
    sampleIndex += 1;
  }

  const plannedTemplates = templates.map((template) => {
    const selected = selectedByKey.get(template.key) ?? [];
    return {
      key: template.key,
      label: template.label,
      urlCount: template.urlCount,
      selectedUrls: selected.map((item) => item.url),
      candidateUrls: template.candidateUrls,
      selectionReason: selected.length === 0
        ? 'Шаблон не потрапив до вибірки через глобальний ліміт 25 HTML-сторінок'
        : selected.length < template.urlCount
          ? 'Репрезентативна вибірка в межах глобального ліміту 25 HTML-сторінок'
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
