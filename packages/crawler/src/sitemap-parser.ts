import { SaxesParser } from 'saxes';

export type SitemapDocumentType = 'urlset' | 'sitemapindex';

export interface SitemapLocation {
  loc: string;
  lastmod?: string;
}

export interface SitemapInvalidEntry {
  rawLoc: string | null;
  reason: 'missing_loc' | 'invalid_url' | 'unsupported_protocol' | 'loc_too_long';
}

export interface SitemapInvalidLastmod {
  rawLoc: string | null;
  value: string;
}

export interface ParsedSitemap {
  type: SitemapDocumentType;
  entries: SitemapLocation[];
  invalidEntries: SitemapInvalidEntry[];
  invalidLastmod?: SitemapInvalidLastmod[];
}

const MAX_SITEMAP_ENTRIES = 50_000;
const MAX_XML_DEPTH = 32;
const SITEMAP_NAMESPACE = 'http://www.sitemaps.org/schemas/sitemap/0.9';

function isValidW3cDateTime(value: string): boolean {
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const dateTime = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  const match = dateOnly ?? dateTime;
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day < 1 || day > daysInMonth[month - 1]!) return false;
  if (dateTime) {
    const hour = Number(dateTime[4]), minute = Number(dateTime[5]), second = Number(dateTime[6]);
    if (hour > 23 || minute > 59 || second > 59) return false;
    const timezone = dateTime[7]!;
    if (timezone !== 'Z') {
      const offset = /[+-](\d{2}):(\d{2})$/.exec(timezone)!;
      const offsetHour = Number(offset[1]), offsetMinute = Number(offset[2]);
      if (offsetHour > 14 || offsetMinute > 59 || (offsetHour === 14 && offsetMinute !== 0)) return false;
    }
  }
  return true;
}

export class SitemapParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SitemapParseError';
  }
}

interface MutableSitemapEntry {
  loc: string;
  lastmod: string;
  locCount: number;
  lastmodCount: number;
}

function localName(qualifiedName: string): string {
  const separator = qualifiedName.lastIndexOf(':');
  return qualifiedName.slice(separator + 1);
}

/**
 * Parses sitemap XML with a strict SAX parser. DTDs are rejected, so external
 * entities and entity declarations cannot be used. XML well-formedness is
 * validated by the parser rather than inferred from regular expressions.
 */
export function parseSitemap(xml: string): ParsedSitemap {
  if (!xml.trim()) {
    throw new SitemapParseError('Sitemap XML is empty.');
  }

  const entries: SitemapLocation[] = [];
  const invalidEntries: SitemapInvalidEntry[] = [];
  const invalidLastmod: SitemapInvalidLastmod[] = [];
  const stack: string[] = [];
  let documentType: SitemapDocumentType | null = null;
  let entryTag: 'url' | 'sitemap' | null = null;
  let currentEntry: MutableSitemapEntry | null = null;
  let activeField: 'loc' | 'lastmod' | null = null;
  const parseState: { error?: Error } = {};
  let doctypeFound = false;
  let rootClosed = false;
  let entryCount = 0;

  const parser = new SaxesParser({ xmlns: true });
  parser.on('error', (error) => {
    parseState.error ??= error;
  });
  parser.on('doctype', () => {
    doctypeFound = true;
  });
  parser.on('opentag', (tag) => {
    if (stack.length >= MAX_XML_DEPTH) {
      throw new SitemapParseError(`Sitemap XML exceeds the ${MAX_XML_DEPTH}-level nesting limit.`);
    }
    const local = localName(tag.local);
    const parent = stack.at(-1);
    const isCorePosition = (stack.length === 0 && ['urlset', 'sitemapindex'].includes(local))
      || (parent === (documentType ?? '') && local === entryTag)
      || (parent === entryTag && tag.uri === SITEMAP_NAMESPACE && ['loc', 'lastmod', 'changefreq', 'priority'].includes(local));
    if (isCorePosition && tag.uri !== SITEMAP_NAMESPACE) {
      parseState.error ??= new Error('Sitemap elements must use the Sitemap protocol namespace.');
    }
    // Namespace-aware names prevent extension elements such as image:loc from
    // colliding with protocol elements that share the same local name.
    const name = tag.uri === SITEMAP_NAMESPACE ? local : `extension:${local}`;

    if (stack.length === 0) {
      if (documentType !== null || rootClosed) {
        parseState.error ??= new Error('XML must contain exactly one root element.');
      } else if (name === 'urlset') {
        documentType = 'urlset';
        entryTag = 'url';
      } else if (name === 'sitemapindex') {
        documentType = 'sitemapindex';
        entryTag = 'sitemap';
      } else {
        parseState.error ??= new Error('Expected a urlset or sitemapindex root element.');
      }
    } else if (parent === (documentType ?? '')) {
      if (name === entryTag) {
        currentEntry = { loc: '', lastmod: '', locCount: 0, lastmodCount: 0 };
      } else {
        parseState.error ??= new Error('Unexpected element inside sitemap root.');
      }
    } else if (currentEntry && activeField && parent === activeField) {
      parseState.error ??= new Error('Sitemap location and lastmod fields must contain text only.');
    } else if (currentEntry && parent === entryTag) {
      const allowedFields = documentType === 'urlset'
        ? ['loc', 'lastmod', 'changefreq', 'priority']
        : ['loc', 'lastmod'];
      if (name === 'loc' || name === 'lastmod') {
        const countKey = name === 'loc' ? 'locCount' : 'lastmodCount';
        currentEntry[countKey] += 1;
        if (currentEntry[countKey] > 1) {
          parseState.error ??= new Error(`Duplicate sitemap ${name} element.`);
        }
        activeField = name;
      } else if (!allowedFields.includes(name) && (tag.uri === SITEMAP_NAMESPACE || tag.uri === '')) {
        parseState.error ??= new Error('Unexpected unqualified element inside sitemap entry.');
      }
    }

    stack.push(name);
  });
  const appendText = (value: string) => {
    if (!currentEntry || !activeField) return;
    currentEntry[activeField] += value;
  };
  parser.on('text', appendText);
  parser.on('cdata', appendText);
  parser.on('closetag', (tag) => {
    // Use the namespace-aware name recorded when the opening tag was parsed.
    const name = stack.at(-1) ?? (typeof tag === 'string' ? localName(tag) : localName(tag.local));

    if ((name === 'loc' || name === 'lastmod') && stack.at(-2) === entryTag) {
      activeField = null;
    }

    if (name === entryTag && stack.length === 2 && currentEntry) {
      entryCount += 1;
      if (entryCount > MAX_SITEMAP_ENTRIES) {
        throw new SitemapParseError(`Sitemap document exceeds the ${MAX_SITEMAP_ENTRIES.toLocaleString()}-entry limit.`);
      }
      const rawLoc = currentEntry.loc.trim();
      const lastmod = currentEntry.lastmod.trim();
      if (currentEntry.lastmodCount > 0 && !lastmod) {
        invalidLastmod.push({ rawLoc: rawLoc || null, value: '' });
      } else if (lastmod && !isValidW3cDateTime(lastmod)) {
        invalidLastmod.push({ rawLoc: rawLoc || null, value: lastmod });
      }
      if (!rawLoc) {
        invalidEntries.push({ rawLoc: null, reason: 'missing_loc' });
      } else if (Array.from(rawLoc).length >= 2048) {
        invalidEntries.push({ rawLoc, reason: 'loc_too_long' });
      } else {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(rawLoc);
        } catch {
          invalidEntries.push({ rawLoc, reason: 'invalid_url' });
          currentEntry = null;
          stack.pop();
          return;
        }

        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          invalidEntries.push({ rawLoc, reason: 'unsupported_protocol' });
        } else {
          entries.push({
            loc: parsedUrl.toString(),
            ...(lastmod && isValidW3cDateTime(lastmod) ? { lastmod } : {}),
          });
        }
      }
      currentEntry = null;
    }

    stack.pop();
    if (stack.length === 0) rootClosed = true;
  });

  try {
    parser.write(xml).close();
  } catch (error) {
    throw new SitemapParseError(error instanceof Error ? error.message : 'Malformed sitemap XML.');
  }

  if (doctypeFound) {
    throw new SitemapParseError('DOCTYPE and entity declarations are not allowed.');
  }
  if (parseState.error) {
    throw new SitemapParseError(parseState.error.message);
  }
  if (!documentType || !rootClosed || stack.length !== 0) {
    throw new SitemapParseError('Incomplete or malformed sitemap XML document.');
  }

  return { type: documentType, entries, invalidEntries, ...(invalidLastmod.length ? { invalidLastmod } : {}) };
}
