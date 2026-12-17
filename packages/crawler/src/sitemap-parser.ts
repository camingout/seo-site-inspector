export type SitemapDocumentType = 'urlset' | 'sitemapindex';

export interface SitemapLocation {
  loc: string;
  lastmod?: string;
}

export interface SitemapInvalidEntry {
  rawLoc: string | null;
  reason: 'missing_loc' | 'invalid_url' | 'unsupported_protocol';
}

export interface ParsedSitemap {
  type: SitemapDocumentType;
  entries: SitemapLocation[];
  invalidEntries: SitemapInvalidEntry[];
}

export class SitemapParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SitemapParseError';
  }
}

function decodeXml(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (reference, entity: string) => {
    const named: Record<string, string> = {
      amp: '&',
      lt: '<',
      gt: '>',
      quot: '"',
      apos: "'",
    };
    const normalized = entity.toLowerCase();
    if (normalized in named) return named[normalized]!;

    const isHex = normalized.startsWith('#x');
    const digits = normalized.slice(isHex ? 2 : 1);
    const codePoint = Number.parseInt(digits, isHex ? 16 : 10);
    const isXmlCharacter = codePoint === 0x9 || codePoint === 0xa || codePoint === 0xd
      || (codePoint >= 0x20 && codePoint <= 0xd7ff)
      || (codePoint >= 0xe000 && codePoint <= 0xfffd)
      || (codePoint >= 0x10000 && codePoint <= 0x10ffff);

    if (!Number.isInteger(codePoint) || !isXmlCharacter) {
      throw new SitemapParseError('Invalid numeric XML character reference.');
    }
    return String.fromCodePoint(codePoint);
  }).replace(/&(?!(?:#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);)/gi, () => {
    throw new SitemapParseError('Unknown or malformed XML entity reference.');
  });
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
  const entries: SitemapLocation[] = [];
  const invalidEntries: SitemapInvalidEntry[] = [];
  const entryPattern = new RegExp(`<\\s*${entryTag}\\b[^>]*>([\\s\\S]*?)<\\s*\\/\\s*${entryTag}\\s*>`, 'gi');
  let match: RegExpExecArray | null;

  while ((match = entryPattern.exec(xml)) !== null) {
    // RegExp capture groups are typed as possibly undefined under strict TS settings.
    const entryContent = match[1] ?? '';
    const loc = entryContent.match(/<\s*loc\s*>([\s\S]*?)<\s*\/\s*loc\s*>/i)?.[1];
    if (!loc) {
      invalidEntries.push({ rawLoc: null, reason: 'missing_loc' });
      continue;
    }

    const normalizedLoc = decodeXml(loc.trim());
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(normalizedLoc);
    } catch {
      invalidEntries.push({ rawLoc: normalizedLoc, reason: 'invalid_url' });
      continue;
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      invalidEntries.push({ rawLoc: normalizedLoc, reason: 'unsupported_protocol' });
      continue;
    }

    const lastmod = entryContent.match(/<\s*lastmod\s*>([\s\S]*?)<\s*\/\s*lastmod\s*>/i)?.[1]?.trim();
    entries.push({ loc: parsedUrl.toString(), ...(lastmod ? { lastmod: decodeXml(lastmod) } : {}) });
  }

  return { type: root, entries, invalidEntries };
}
