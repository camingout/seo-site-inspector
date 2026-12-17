import { normalizeUrl } from './url-normalizer.js';
import { parseSitemap, type SitemapLocation } from './sitemap-parser.js';

export type DiscoverySource = 'start_url' | 'sitemap' | 'internal_link';

export interface DiscoveredUrl {
  normalizedUrl: string;
  sources: DiscoverySource[];
  sitemapLastmod?: string;
}

export interface DiscoveryInput {
  startUrl: string;
  sitemapXml?: string;
  internalLinks?: string[];
}

export function discoverUrls(input: DiscoveryInput): DiscoveredUrl[] {
  const discovered = new Map<string, DiscoveredUrl>();

  const add = (value: string, source: DiscoverySource, entry?: SitemapLocation) => {
    let normalizedUrl: string;
    try {
      normalizedUrl = normalizeUrl(value);
    } catch {
      return;
    }

    const existing = discovered.get(normalizedUrl);
    if (existing) {
      if (!existing.sources.includes(source)) existing.sources.push(source);
      if (entry?.lastmod && !existing.sitemapLastmod) existing.sitemapLastmod = entry.lastmod;
      return;
    }

    discovered.set(normalizedUrl, {
      normalizedUrl,
      sources: [source],
      ...(entry?.lastmod ? { sitemapLastmod: entry.lastmod } : {}),
    });
  };

  add(input.startUrl, 'start_url');

  if (input.sitemapXml) {
    const sitemap = parseSitemap(input.sitemapXml);
    if (sitemap.type === 'urlset') {
      for (const entry of sitemap.entries) add(entry.loc, 'sitemap', entry);
    }
  }

  for (const link of input.internalLinks ?? []) add(link, 'internal_link');

  return [...discovered.values()];
}
