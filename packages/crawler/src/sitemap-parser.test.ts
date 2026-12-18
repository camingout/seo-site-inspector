import { describe, expect, it } from 'vitest';
import { parseSitemap, SitemapParseError } from './sitemap-parser.js';

describe('parseSitemap', () => {
  it('parses urlset entries and decodes XML entities', () => {
    const result = parseSitemap(`<?xml version="1.0"?>
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc>https://example.com/a?x=1&amp;y=2</loc><lastmod>2026-12-01</lastmod></url>
      </urlset>`);

    expect(result.type).toBe('urlset');
    expect(result.entries).toEqual([{ loc: 'https://example.com/a?x=1&y=2', lastmod: '2026-12-01' }]);
    expect(result.invalidEntries).toEqual([]);
  });

  it('decodes decimal and hexadecimal numeric XML character references', () => {
    const result = parseSitemap(
      '<urlset><url><loc>https://example.com/search?q=one&#38;page=2&#x26;sort=asc</loc></url></urlset>',
    );

    expect(result.entries).toEqual([
      { loc: 'https://example.com/search?q=one&page=2&sort=asc' },
    ]);
  });

  it('decodes XML entities only once', () => {
    const result = parseSitemap(
      '<urlset><url><loc>https://example.com/</loc><lastmod>&amp;#x41;</lastmod></url></urlset>',
    );

    expect(result.entries[0]?.lastmod).toBe('&#x41;');
  });

  it('rejects unknown XML entity references', () => {
    expect(() => parseSitemap(
      '<urlset><url><loc>https://example.com/?a=&unknown;</loc></url></urlset>',
    )).toThrow(SitemapParseError);
  });

  it('rejects invalid numeric XML character references', () => {
    expect(() => parseSitemap(
      '<urlset><url><loc>https://example.com/&#0;</loc></url></urlset>',
    )).toThrow(SitemapParseError);
  });

  it('recognizes sitemap indexes', () => {
    expect(parseSitemap('<sitemapindex><sitemap><loc>https://example.com/child.xml</loc></sitemap></sitemapindex>')).toEqual({
      type: 'sitemapindex',
      entries: [{ loc: 'https://example.com/child.xml' }],
      invalidEntries: [],
    });
  });

  it('ignores invalid and non-http locations', () => {
    const result = parseSitemap('<urlset><url><loc>not a URL</loc></url><url><loc>ftp://example.com/a</loc></url></urlset>');
    expect(result.entries).toEqual([]);
    expect(result.invalidEntries).toEqual([
      { rawLoc: 'not a URL', reason: 'invalid_url' },
      { rawLoc: 'ftp://example.com/a', reason: 'unsupported_protocol' },
    ]);
  });

  it('rejects DTD and entity declarations', () => {
    expect(() => parseSitemap('<!DOCTYPE urlset [<!ENTITY x "boom">]><urlset/>')).toThrow(SitemapParseError);
  });

  it('rejects mismatched and unclosed XML elements', () => {
    expect(() => parseSitemap('<urlset><url><loc>https://example.com/</url></urlset>')).toThrow(SitemapParseError);
    expect(() => parseSitemap('<urlset><url><loc>https://example.com/</loc></url>')).toThrow(SitemapParseError);
  });

  it('rejects multiple root elements and trailing non-whitespace content', () => {
    expect(() => parseSitemap('<urlset></urlset><urlset></urlset>')).toThrow(SitemapParseError);
    expect(() => parseSitemap('<urlset></urlset>unexpected')).toThrow(SitemapParseError);
  });

  it('rejects empty documents and malformed XML entities', () => {
    expect(() => parseSitemap('  ')).toThrow(SitemapParseError);
    expect(() => parseSitemap('<urlset><url><loc>https://example.com/?a=&broken</loc></url></urlset>')).toThrow(SitemapParseError);
  });

  it('supports prefixed sitemap elements and CDATA text', () => {
    const result = parseSitemap(
      '<sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9"><sm:url><sm:loc><![CDATA[https://example.com/a]]></sm:loc></sm:url></sm:urlset>',
    );

    expect(result.entries).toEqual([{ loc: 'https://example.com/a' }]);
  });

  it('records entries with missing locations as invalid', () => {
    const result = parseSitemap('<urlset><url><lastmod>2026-12-01</lastmod></url></urlset>');
    expect(result.invalidEntries).toEqual([{ rawLoc: null, reason: 'missing_loc' }]);
  });

  it('rejects sitemap entries with an unexpected root child or duplicate location', () => {
    expect(() => parseSitemap('<urlset><sitemap><loc>https://example.com/</loc></sitemap></urlset>')).toThrow(SitemapParseError);
    expect(() => parseSitemap('<urlset><url><loc>https://example.com/a</loc><loc>https://example.com/b</loc></url></urlset>')).toThrow(SitemapParseError);
  });

  it('rejects markup nested inside location text', () => {
    expect(() => parseSitemap('<urlset><url><loc><value>https://example.com/</value></loc></url></urlset>')).toThrow(SitemapParseError);
  });

  it('accepts standard optional sitemap fields', () => {
    const result = parseSitemap(
      '<urlset><url><loc>https://example.com/</loc><changefreq>weekly</changefreq><priority>0.8</priority></url></urlset>',
    );
    expect(result.entries).toEqual([{ loc: 'https://example.com/' }]);
  });

  it.each(['urlset', 'sitemapindex'] as const)(
    'rejects %s documents with more than 50,000 entries',
    (type) => {
      const entryTag = type === 'urlset' ? 'url' : 'sitemap';
      const xml = `<${type}>${`<${entryTag}><loc>https://example.com/a</loc></${entryTag}>`.repeat(50_001)}</${type}>`;
      expect(() => parseSitemap(xml)).toThrow('50,000-entry limit');
    },
  );

  it('rejects unknown root elements', () => {
    expect(() => parseSitemap('<html/>')).toThrow(SitemapParseError);
  });
});
