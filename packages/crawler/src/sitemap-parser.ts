export type SitemapDocumentType = 'urlset' | 'sitemapindex';

export interface SitemapLocation {
  loc: string;
  lastmod?: string;
}

export interface ParsedSitemap {
  type: SitemapDocumentType;
  entries: SitemapLocation[];
}

export class SitemapParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SitemapParseError';
  }
}

function decodeXml(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/**
 * Parses the sitemap subset needed by the crawler. DTDs and entity declarations
 * are rejected to avoid XML external-entity and entity-expansion attacks.
 */
export function parseSitemap(xml: string): ParsedSitemap {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
    throw new SitemapParseError('DOCTYPE and entity declarations are not allowed.');
  }

  const root = xml.match(/<\s*(urlset|sitemapindex)\b[^>]*>/i)?.[1]?.toLowerCase();
  if (root !== 'urlset' && root !== 'sitemapindex') {
    throw new SitemapParseError('Expected a urlset or sitemapindex root element.');
  }

  const entryTag = root === 'urlset' ? 'url' : 'sitemap';
  const entries: SitemapLocation[] = [];\n  const invalidEntries: SitemapInvalidEntry[] = [];
  const entryPattern = new RegExp(`<\\s*${entryTag}\\b[^>]*>([\\s\\S]*?)<\\s*\\/\\s*${entryTag}\\s*>`, 'gi');
  let match: RegExpExecArray | null;

  while ((match = entryPattern.exec(xml)) !== null) {
    // RegExp capture groups are typed as possibly undefined under strict TS settings.
    const entryContent = match[1] ?? '';
    const loc = entryContent.match(/<\s*loc\s*>([\s\S]*?)<\s*\/\s*loc\s*>/i)?.[1];
    if (!loc) continue;

    const normalizedLoc = decodeXml(loc.trim());
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(normalizedLoc);
    } catch {
      continue;
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') continue;

    const lastmod = entryContent.match(/<\s*lastmod\s*>([\s\S]*?)<\s*\/\s*lastmod\s*>/i)?.[1]?.trim();
    entries.push({ loc: parsedUrl.toString(), ...(lastmod ? { lastmod: decodeXml(lastmod) } : {}) });
  }

  return { type: root, entries, invalidEntries };
}
