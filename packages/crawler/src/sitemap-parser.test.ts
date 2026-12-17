import { describe, expect, it } from 'vitest';
import { parseSitemap, SitemapParseError } from './sitemap-parser.js';

describe('parseSitemap', () => {
  it('parses urlset entries and decodes XML entities', () => {
    const result = parseSitemap(`<?xml version="1.0"?>
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc>https://example.com/a?x=1&amp;y=2</loc><lastmod>2026-12-01</lastmod></url>
      </urlset>`);

    expect(result.type).toBe('urlset');
    expect(result.entries).toEqual([{ loc: 'https://example.com/a?x=1&y=2', lastmod: '2026-12-01' }]);\n    expect(result.invalidEntries).toEqual([]);
  });

  it('recognizes sitemap indexes', () => {
    expect(parseSitemap('<sitemapindex><sitemap><loc>https://example.com/child.xml</loc></sitemap></sitemapindex>')).toEqual({
      type: 'sitemapindex',
      entries: [{ loc: 'https://example.com/child.xml' }],\n      invalidEntries: [],
    });
  });

  it('ignores invalid and non-http locations', () => {
    const result = parseSitemap('<urlset><url><loc>not a URL</loc></url><url><loc>ftp://example.com/a</loc></url></urlset>');
    expect(result.entries).toEqual([]);\n    expect(result.invalidEntries).toEqual([\n      { rawLoc: 'not a URL', reason: 'invalid_url' },\n      { rawLoc: 'ftp://example.com/a', reason: 'unsupported_protocol' },\n    ]);
  });

  it('rejects DTD and entity declarations', () => {
    expect(() => parseSitemap('<!DOCTYPE urlset [<!ENTITY x "boom">]><urlset/>')).toThrow(SitemapParseError);
  });

  it('rejects unknown root elements', () => {
    expect(() => parseSitemap('<html/>')).toThrow(SitemapParseError);
  });
});
