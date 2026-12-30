import { describe, expect, it } from 'vitest';
import { parseSitemap, SitemapParseError } from './sitemap-parser.js';

describe('parseSitemap', () => {
  it('parses urlset entries and decodes XML entities', () => {
    const result = parseSitemap(`<?xml version="1.0"?>
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc>https://example.com/a?x=1&amp;y=2</loc><lastmod>2026-12-01</lastmod></url>
      </urlset>`);

    expect(result.type).toBe('urlset');
    expect(result.entries).toEqual([
      { loc: 'https://example.com/a?x=1&y=2', lastmod: '2026-12-01' },
    ]);
    expect(result.invalidEntries).toEqual([]);
  });

  it('decodes decimal and hexadecimal numeric XML character references', () => {
    const result = parseSitemap(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/search?q=one&#38;page=2&#x26;sort=asc</loc></url></urlset>',
    );

    expect(result.entries).toEqual([{ loc: 'https://example.com/search?q=one&page=2&sort=asc' }]);
  });

  it('decodes XML entities only once', () => {
    const result = parseSitemap(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc><lastmod>&amp;#x41;</lastmod></url></urlset>',
    );

    expect(result.entries[0]).toEqual({ loc: 'https://example.com/' });
    expect(result.invalidLastmod).toEqual([{ rawLoc: 'https://example.com/', value: '&#x41;' }]);
  });

  it('rejects unknown XML entity references', () => {
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/?a=&unknown;</loc></url></urlset>',
      ),
    ).toThrow(SitemapParseError);
  });

  it('rejects invalid numeric XML character references', () => {
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/&#0;</loc></url></urlset>',
      ),
    ).toThrow(SitemapParseError);
  });

  it('recognizes sitemap indexes', () => {
    expect(
      parseSitemap(
        '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/child.xml</loc></sitemap></sitemapindex>',
      ),
    ).toEqual({
      type: 'sitemapindex',
      entries: [{ loc: 'https://example.com/child.xml' }],
      invalidEntries: [],
    });
  });

  it('ignores invalid and non-http locations', () => {
    const result = parseSitemap(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>not a URL</loc></url><url><loc>ftp://example.com/a</loc></url></urlset>',
    );
    expect(result.entries).toEqual([]);
    expect(result.invalidEntries).toEqual([
      { rawLoc: 'not a URL', reason: 'invalid_url' },
      { rawLoc: 'ftp://example.com/a', reason: 'unsupported_protocol' },
    ]);
  });

  it('rejects DTD and entity declarations', () => {
    expect(() => parseSitemap('<!DOCTYPE urlset [<!ENTITY x "boom">]><urlset/>')).toThrow(
      SitemapParseError,
    );
  });

  it('rejects mismatched and unclosed XML elements', () => {
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</url></urlset>',
      ),
    ).toThrow(SitemapParseError);
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc></url>',
      ),
    ).toThrow(SitemapParseError);
  });

  it('rejects multiple root elements and trailing non-whitespace content', () => {
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>',
      ),
    ).toThrow(SitemapParseError);
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>unexpected',
      ),
    ).toThrow(SitemapParseError);
  });

  it('rejects empty documents and malformed XML entities', () => {
    expect(() => parseSitemap('  ')).toThrow(SitemapParseError);
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/?a=&broken</loc></url></urlset>',
      ),
    ).toThrow(SitemapParseError);
  });

  it('supports prefixed sitemap elements and CDATA text', () => {
    const result = parseSitemap(
      '<sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9"><sm:url><sm:loc><![CDATA[https://example.com/a]]></sm:loc></sm:url></sm:urlset>',
    );

    expect(result.entries).toEqual([{ loc: 'https://example.com/a' }]);
  });

  it('records entries with missing locations as invalid', () => {
    const result = parseSitemap(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><lastmod>2026-12-01</lastmod></url></urlset>',
    );
    expect(result.invalidEntries).toEqual([{ rawLoc: null, reason: 'missing_loc' }]);
  });

  it('rejects sitemap entries with an unexpected root child or duplicate location', () => {
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/</loc></sitemap></urlset>',
      ),
    ).toThrow(SitemapParseError);
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a</loc><loc>https://example.com/b</loc></url></urlset>',
      ),
    ).toThrow(SitemapParseError);
  });

  it('rejects markup nested inside location text', () => {
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc><value>https://example.com/</value></loc></url></urlset>',
      ),
    ).toThrow(SitemapParseError);
  });

  it('accepts standard optional sitemap fields', () => {
    const result = parseSitemap(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc><changefreq>weekly</changefreq><priority>0.8</priority></url></urlset>',
    );
    expect(result.entries).toEqual([{ loc: 'https://example.com/' }]);
  });

  it('rejects XML nesting deeper than the configured limit', () => {
    const nestedExtension = '<ext:node>'.repeat(31) + '</ext:node>'.repeat(31);
    const xml = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:ext="https://example.com/ext"><url><loc>https://example.com/</loc>${nestedExtension}</url></urlset>`;
    expect(() => parseSitemap(xml)).toThrow('32-level nesting limit');
  });

  it.each(['urlset', 'sitemapindex'] as const)(
    'rejects %s documents with more than 50,000 entries',
    (type) => {
      const entryTag = type === 'urlset' ? 'url' : 'sitemap';
      const xml = `<${type} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${`<${entryTag}><loc>https://example.com/a</loc></${entryTag}>`.repeat(50_001)}</${type}>`;
      expect(() => parseSitemap(xml)).toThrow(/50(?:,|\s)*000-entry limit/);
    },
  );

  it('accepts exactly 50,000 sitemap entries', () => {
    const xml = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${'<url><loc>https://example.com/a</loc></url>'.repeat(50_000)}</urlset>`;
    const result = parseSitemap(xml);
    expect(result.entries).toHaveLength(50_000);
    expect(result.invalidEntries).toEqual([]);
  });

  it('requires the Sitemap protocol namespace on core elements', () => {
    expect(() =>
      parseSitemap('<urlset><url><loc>https://example.com/</loc></url></urlset>'),
    ).toThrow('Sitemap protocol namespace');
    expect(() =>
      parseSitemap(
        '<urlset xmlns="https://wrong.example/schema"><url><loc>https://example.com/</loc></url></urlset>',
      ),
    ).toThrow('Sitemap protocol namespace');
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><x:url xmlns:x="https://wrong.example/schema"><x:loc>https://example.com/</x:loc></x:url></urlset>',
      ),
    ).toThrow('Sitemap protocol namespace');
  });

  it('rejects loc values that are 2,048 characters or longer', () => {
    const prefix = 'https://example.com/';
    const validLoc = prefix + 'a'.repeat(2047 - prefix.length);
    const valid = parseSitemap(
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${validLoc}</loc></url></urlset>`,
    );
    expect(valid.entries).toHaveLength(1);
    const tooLongLoc = prefix + 'a'.repeat(2048 - prefix.length);
    const invalid = parseSitemap(
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${tooLongLoc}</loc></url></urlset>`,
    );
    expect(invalid.entries).toEqual([]);
    expect(invalid.invalidEntries).toEqual([{ rawLoc: tooLongLoc, reason: 'loc_too_long' }]);
  });

  it('keeps URLs when optional lastmod values are invalid and reports them separately', () => {
    const result = parseSitemap(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://example.com/valid-date</loc><lastmod>2026-12-18</lastmod></url>
      <url><loc>https://example.com/invalid-date</loc><lastmod>2026-02-30</lastmod></url>
      <url><loc>https://example.com/no-zone</loc><lastmod>2026-12-18T12:30:00</lastmod></url>
      <url><loc>https://example.com/valid-time</loc><lastmod>2026-12-18T12:30:00+02:00</lastmod></url>
      <url><loc>https://example.com/zero-year</loc><lastmod>0000-01-01</lastmod></url>
    </urlset>`);
    expect(result.entries).toEqual([
      { loc: 'https://example.com/valid-date', lastmod: '2026-12-18' },
      { loc: 'https://example.com/invalid-date' },
      { loc: 'https://example.com/no-zone' },
      { loc: 'https://example.com/valid-time', lastmod: '2026-12-18T12:30:00+02:00' },
      { loc: 'https://example.com/zero-year' },
    ]);
    expect(result.invalidLastmod).toEqual([
      { rawLoc: 'https://example.com/invalid-date', value: '2026-02-30' },
      { rawLoc: 'https://example.com/no-zone', value: '2026-12-18T12:30:00' },
      { rawLoc: 'https://example.com/zero-year', value: '0000-01-01' },
    ]);
  });

  it('reports present but empty lastmod values while allowing omitted lastmod', () => {
    const result = parseSitemap(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://example.com/omitted</loc></url>
      <url><loc>https://example.com/empty</loc><lastmod></lastmod></url>
      <url><loc>https://example.com/whitespace</loc><lastmod>   </lastmod></url>
    </urlset>`);
    expect(result.entries).toEqual([
      { loc: 'https://example.com/omitted' },
      { loc: 'https://example.com/empty' },
      { loc: 'https://example.com/whitespace' },
    ]);
    expect(result.invalidLastmod).toEqual([
      { rawLoc: 'https://example.com/empty', value: '' },
      { rawLoc: 'https://example.com/whitespace', value: '' },
    ]);
  });

  it('extracts XHTML hreflang alternate links from URL entries', () => {
    const result = parseSitemap(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml"><url><loc>https://example.com/uk/page</loc><xhtml:link rel="alternate" hreflang="uk" href="https://example.com/uk/page"/><xhtml:link rel="alternate" hreflang="en" href="https://example.com/en/page"/><xhtml:link rel="alternate" hreflang="x-default" href="https://example.com/"/></url></urlset>',
    );
    expect(result.entries[0]?.alternates).toEqual([
      { lang: 'uk', href: 'https://example.com/uk/page' },
      { lang: 'en', href: 'https://example.com/en/page' },
      { lang: 'x-default', href: 'https://example.com/' },
    ]);
  });

  it('ignores malformed XHTML alternate URLs without rejecting the sitemap', () => {
    const result = parseSitemap(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml"><url><loc>https://example.com/page</loc><xhtml:link rel="alternate" hreflang="en" href="javascript:alert(1)"/><xhtml:link rel="alternate" hreflang="uk" href="https://example.com/uk"/></url></urlset>',
    );
    expect(result.entries[0]?.alternates).toEqual([{ lang: 'uk', href: 'https://example.com/uk' }]);
    expect(result.invalidEntries).toEqual([]);
  });

  it('accepts namespaced sitemap extensions whose local names overlap protocol elements', () => {
    const result = parseSitemap(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"><url><loc>https://example.com/product</loc><image:image><image:loc>https://example.com/product.jpg</image:loc></image:image></url></urlset>',
    );

    expect(result.entries).toEqual([{ loc: 'https://example.com/product' }]);
    expect(result.invalidEntries).toEqual([]);
  });

  it('accepts default-namespaced extension elements inside sitemap entries', () => {
    const result = parseSitemap(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/product</loc><metadata xmlns="https://example.com/extensions">value</metadata><loc xmlns="https://example.com/extensions">https://example.com/image.jpg</loc></url></urlset>',
    );

    expect(result.entries).toEqual([{ loc: 'https://example.com/product' }]);
    expect(result.invalidEntries).toEqual([]);
  });

  it('rejects unknown unqualified elements inside sitemap entries', () => {
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc><metadata>value</metadata></url></urlset>',
      ),
    ).toThrow('Unexpected unqualified element inside sitemap entry');
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/</loc><metadata xmlns="">value</metadata></url></urlset>',
      ),
    ).toThrow('Unexpected unqualified element inside sitemap entry');
  });

  it('rejects uppercase sitemap protocol element names because XML names are case-sensitive', () => {
    expect(() =>
      parseSitemap(
        '<URLSET xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><URL><LOC>https://example.com/</LOC></URL></URLSET>',
      ),
    ).toThrow(SitemapParseError);
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><URL><LOC>https://example.com/</LOC></URL></urlset>',
      ),
    ).toThrow(SitemapParseError);
    expect(() =>
      parseSitemap(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><LOC>https://example.com/</LOC></url></urlset>',
      ),
    ).toThrow(SitemapParseError);
  });

  it('rejects unknown root elements', () => {
    expect(() => parseSitemap('<html/>')).toThrow(SitemapParseError);
  });

  it('caps retained entries while continuing to validate and count the full document', () => {
    const xml = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${Array.from({ length: 10 }, (_, index) => `<url><loc>https://example.com/page-${index}</loc></url>`).join('')}</urlset>`;
    const result = parseSitemap(xml, { maxRetainedEntries: 3 });

    expect(result.entries).toHaveLength(3);
    expect(result.entries[2]?.loc).toBe('https://example.com/page-2');
    expect(result.totalEntryCount).toBe(10);
    expect(result.truncated).toBe(true);
  });
});
