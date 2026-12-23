import { normalizeUrl } from './url-normalizer.js';
import { isWithinCrawlScope } from './url-scope.js';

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

function chooseRepresentatives(candidates: Candidate[], limit: number): Candidate[] {
  const sorted = [...candidates].sort((a, b) =>
    b.lastmod - a.lastmod || a.url.localeCompare(b.url),
  );
  if (sorted.length <= limit) return sorted;
  const chosen = new Map<string, Candidate>();
  const add = (candidate: Candidate | undefined) => {
    if (candidate) chosen.set(candidate.url, candidate);
  };
  add(sorted[0]);
  add(sorted[Math.floor((sorted.length - 1) / 2)]);
  add(sorted.at(-1));
  if (limit > 3) {
    add(sorted[Math.floor(sorted.length / 4)]);
    add(sorted[Math.floor((sorted.length * 3) / 4)]);
  }
  for (const candidate of sorted) {
    if (chosen.size >= limit) break;
    add(candidate);
  }
  return [...chosen.values()].slice(0, limit);
}

/**
 * Builds a deterministic sitemap-first template sampling plan.
 * URL shapes are inferred conservatively from path depth, stable prefixes,
 * and obvious identifiers; page HTML is still inspected by the normal checks engine.
 */
export function createTemplateAuditPlan(
  entries: readonly TemplateSitemapEntry[],
  startUrl: string,
): TemplateAuditPlan {
  const unique = new Map<string, Candidate>();
  for (const entry of entries) {
    try {
      const url = normalizeUrl(entry.loc);
      if (!isWithinCrawlScope(url, startUrl)) continue;
      const parsed = new URL(url);
      const segments = parsed.pathname.split('/').filter(Boolean).map((part) => {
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
      const limit = values.length >= 25 ? 5 : values.length >= 6 ? 3 : values.length;
      const selected = chooseRepresentatives(values, limit);
      return {
        key,
        label: key === '/' ? 'Головна сторінка' : key,
        urlCount: values.length,
        selectedUrls: selected.map((item) => item.url),
        candidateUrls: [...values].sort((a, b) => b.lastmod - a.lastmod || a.url.localeCompare(b.url)).map((item) => item.url),
        selectionReason: values.length > limit
          ? 'Репрезентативна вибірка за датою оновлення та розподілом URL'
          : 'Перевірено всі URL цієї групи',
      };
    });

  return {
    version: 1,
    inventoryUrlCount: candidates.length,
    selectedUrlCount: templates.reduce((sum, item) => sum + item.selectedUrls.length, 0),
    templates,
  };
}
