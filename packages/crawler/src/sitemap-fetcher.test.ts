import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { fetchSitemapTree } from './sitemap-fetcher.js';
import type { HttpFetchResult } from './http-fetcher.js';

function response(
  url: string,
  body: Buffer,
  headers: HttpFetchResult['headers'] = {},
): HttpFetchResult {
  return {
    requestedUrl: url,
    finalUrl: url,
    status: 200,
    headers,
    body,
    text: body.toString('utf8'),
    redirectChain: [],
  };
}

describe('fetchSitemapTree', () => {
  it('propagates cancellation to the active document fetch and records a cancelled result', async () => {
    const controller = new AbortController();
    let receivedSignal: AbortSignal | undefined;
    const pending = fetchSitemapTree(
      { startUrl: 'https://example.com/', signal: controller.signal },
      async (_url, fetchOptions) => {
        receivedSignal = fetchOptions.signal;
        return new Promise<HttpFetchResult>(() => undefined);
      },
    );
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();

    const result = await pending;
    expect(receivedSignal?.aborted).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.failures).toContainEqual(expect.objectContaining({ code: 'cancelled' }));
  });

  it('reports invalid initial sitemap declarations without suppressing valid ones', async () => {
    const fetched: string[] = [];
    const result = await fetchSitemapTree(
      {
        startUrl: 'https://example.com/',
        sitemapUrl: 'not a URL',
        sitemapUrls: ['javascript:alert(1)', 'https://example.com/valid.xml'],
      },
      async (url) => {
        fetched.push(url);
        return response(
          url,
          Buffer.from(
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
          ),
        );
      },
    );

    expect(fetched).toEqual(['https://example.com/valid.xml']);
    expect(result.failures).toEqual([
      {
        url: 'not a URL',
        reason: expect.stringContaining('Invalid sitemap URL:'),
        code: 'invalid_url',
      },
      {
        url: 'javascript:alert(1)',
        reason: expect.stringContaining('Invalid sitemap URL:'),
        code: 'invalid_url',
      },
    ]);
    expect(result.references.map((reference) => reference.normalizedUrl)).toEqual([
      'https://example.com/valid.xml',
    ]);
    expect(result.entries).toEqual([
      {
        loc: 'https://example.com/page',
        sourceSitemap: 'https://example.com/valid.xml',
      },
    ]);
  });

  it('reports invalid sitemap records separately and keeps invalid lastmod as a warning', async () => {
    const xml = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>not a URL</loc></url>
      <url><loc>https://example.com/too-long/${'a'.repeat(2048)}</loc></url>
      <url><loc>https://example.com/with-bad-date</loc><lastmod>2026-02-30</lastmod></url>
    </urlset>`;
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) =>
      response(url, Buffer.from(xml)),
    );
    expect(result.entries).toEqual([
      {
        loc: 'https://example.com/with-bad-date',
        sourceSitemap: 'https://example.com/sitemap.xml',
      },
    ]);
    expect(result.failures.map((failure) => failure.code)).toEqual([
      'invalid_entry',
      'invalid_entry',
    ]);
    expect(result.warnings).toEqual([
      {
        url: 'https://example.com/with-bad-date',
        sourceSitemap: 'https://example.com/sitemap.xml',
        reason: 'Invalid sitemap lastmod value: 2026-02-30',
        code: 'invalid_lastmod',
      },
    ]);
  });

  it('reports empty lastmod elements without dropping their sitemap URLs', async () => {
    const xml = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://example.com/without-lastmod</loc></url>
      <url><loc>https://example.com/empty-lastmod</loc><lastmod></lastmod></url>
      <url><loc>https://example.com/blank-lastmod</loc><lastmod>   </lastmod></url>
    </urlset>`;
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) =>
      response(url, Buffer.from(xml)),
    );

    expect(result.entries.map((entry) => entry.loc)).toEqual([
      'https://example.com/without-lastmod',
      'https://example.com/empty-lastmod',
      'https://example.com/blank-lastmod',
    ]);
    expect(result.warnings).toEqual([
      {
        url: 'https://example.com/empty-lastmod',
        sourceSitemap: 'https://example.com/sitemap.xml',
        reason: 'Sitemap lastmod element is present but empty',
        code: 'invalid_lastmod',
      },
      {
        url: 'https://example.com/blank-lastmod',
        sourceSitemap: 'https://example.com/sitemap.xml',
        reason: 'Sitemap lastmod element is present but empty',
        code: 'invalid_lastmod',
      },
    ]);
  });

  it('fetches nested sitemap indexes and aggregates page URLs', async () => {
    const docs = new Map([
      [
        'https://example.com/sitemap.xml',
        '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/parts.xml</loc></sitemap></sitemapindex>',
      ],
      [
        'https://example.com/parts.xml',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a</loc></url><url><loc>https://example.com/b</loc><lastmod>2026-12-01</lastmod></url></urlset>',
      ],
    ]);
    const fetched: string[] = [];
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) => {
      fetched.push(url);
      const xml = docs.get(url);
      if (!xml) throw new Error('not found');
      return response(url, Buffer.from(xml));
    });

    expect(fetched).toEqual(['https://example.com/sitemap.xml', 'https://example.com/parts.xml']);
    expect(result.documents).toHaveLength(2);
    expect(result.entries).toEqual([
      { loc: 'https://example.com/a', sourceSitemap: 'https://example.com/parts.xml' },
      {
        loc: 'https://example.com/b',
        lastmod: '2026-12-01',
        sourceSitemap: 'https://example.com/parts.xml',
      },
    ]);
    expect(result.failures).toEqual([]);
  });

  it('samples child sitemaps fairly across multiple declared sitemap indexes', async () => {
    const fetched: string[] = [];
    const docs = new Map([
      [
        'https://example.com/sitemap.xml',
        '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/a-1.xml</loc></sitemap><sitemap><loc>https://example.com/a-2.xml</loc></sitemap></sitemapindex>',
      ],
      [
        'https://example.com/extra-index.xml',
        '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/b-1.xml</loc></sitemap><sitemap><loc>https://example.com/b-2.xml</loc></sitemap></sitemapindex>',
      ],
      [
        'https://example.com/a-1.xml',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a-one</loc></url></urlset>',
      ],
      [
        'https://example.com/b-1.xml',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/b-one</loc></url></urlset>',
      ],
    ]);
    const result = await fetchSitemapTree(
      {
        startUrl: 'https://example.com/',
        sitemapUrls: ['https://example.com/extra-index.xml'],
        maxDocuments: 4,
      },
      async (url) => {
        fetched.push(url);
        const xml = docs.get(url);
        if (!xml) throw new Error('unexpected sitemap request');
        return response(url, Buffer.from(xml));
      },
    );

    expect(fetched).toEqual([
      'https://example.com/sitemap.xml',
      'https://example.com/extra-index.xml',
      'https://example.com/a-1.xml',
      'https://example.com/b-1.xml',
    ]);
    expect(result.entries.map((entry) => entry.loc)).toEqual([
      'https://example.com/a-one',
      'https://example.com/b-one',
    ]);
    expect(result.truncated).toBe(true);
    expect(result.failures.some((failure) => failure.code === 'document_limit')).toBe(true);
  });

  it('hard-caps sitemap index expansion even when callers request hundreds of documents', async () => {
    const indexUrl = 'https://example.com/sitemap.xml';
    const childUrls = Array.from(
      { length: 500 },
      (_, index) => `https://example.com/sitemap-${index}.xml`,
    );
    const indexXml =
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      childUrls.map((url) => `<sitemap><loc>${url}</loc></sitemap>`).join('') +
      '</sitemapindex>';
    const fetched: string[] = [];
    const result = await fetchSitemapTree(
      { startUrl: 'https://example.com/', maxDocuments: 501 },
      async (url) => {
        fetched.push(url);
        if (url === indexUrl) return response(url, Buffer.from(indexXml));
        const index = childUrls.indexOf(url);
        if (index < 0) throw new Error('unexpected sitemap URL');
        return response(
          url,
          Buffer.from(
            `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page-${index}</loc></url></urlset>`,
          ),
        );
      },
    );

    expect(fetched).toHaveLength(12);
    expect(result.truncated).toBe(true);
    expect(result.failures.some((failure) => failure.code === 'document_limit')).toBe(true);
    expect(result.documents).toHaveLength(12);
    expect(result.entries).toHaveLength(11);
  });

  it('enforces one aggregate decompressed-byte budget across gzip sitemap children', async () => {
    const indexUrl = 'https://example.com/sitemap.xml';
    const childUrls = ['https://example.com/one.xml', 'https://example.com/two.xml'];
    const indexXml =
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      childUrls.map((url) => `<sitemap><loc>${url}</loc></sitemap>`).join('') +
      '</sitemapindex>';
    const paddedUrlset = (path: string) =>
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/${path}</loc></url>${' '.repeat(600)}</urlset>`;
    const result = await fetchSitemapTree(
      {
        startUrl: 'https://example.com/',
        maxCompressedBytes: 2_048,
        maxDecompressedBytes: 2_048,
        maxTotalCompressedBytes: 4_096,
        maxTotalDecompressedBytes: 1_024,
      },
      async (url) =>
        url === indexUrl
          ? response(url, Buffer.from(indexXml))
          : response(url, gzipSync(paddedUrlset(url.endsWith('one.xml') ? 'one' : 'two'))),
    );

    expect(result.truncated).toBe(true);
    expect(result.failures.some((failure) => failure.code === 'byte_budget_exceeded')).toBe(true);
    expect(result.entries).toHaveLength(1);
  });

  it('stops sitemap discovery at the shared wall-clock deadline and aborts the active fetch', async () => {
    let requestSignal: AbortSignal | undefined;
    const result = await fetchSitemapTree(
      { startUrl: 'https://example.com/', maxDurationMs: 1_000 },
      async (_url, fetchOptions) => {
        requestSignal = fetchOptions.signal;
        return new Promise<HttpFetchResult>(() => undefined);
      },
    );

    expect(requestSignal?.aborted).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.failures[0]?.code).toBe('deadline_exceeded');
    expect(result.documents).toHaveLength(0);
  });

  it('enforces one aggregate compressed-byte budget across sitemap index children', async () => {
    const indexUrl = 'https://example.com/sitemap.xml';
    const childUrls = ['https://example.com/one.xml', 'https://example.com/two.xml'];
    const indexXml =
      '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      childUrls.map((url) => `<sitemap><loc>${url}</loc></sitemap>`).join('') +
      '</sitemapindex>';
    const fetched: string[] = [];
    const paddedUrlset = (path: string) =>
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/${path}</loc></url>${' '.repeat(600)}</urlset>`;
    const result = await fetchSitemapTree(
      {
        startUrl: 'https://example.com/',
        maxDocuments: 12,
        maxCompressedBytes: 2_048,
        maxDecompressedBytes: 4_096,
        maxTotalCompressedBytes: 1_024,
        maxTotalDecompressedBytes: 4_096,
      },
      async (url) => {
        fetched.push(url);
        if (url === indexUrl) return response(url, Buffer.from(indexXml));
        return response(url, Buffer.from(paddedUrlset(url.endsWith('one.xml') ? 'one' : 'two')));
      },
    );

    expect(fetched).toEqual([indexUrl, childUrls[0], childUrls[1]]);
    expect(result.truncated).toBe(true);
    expect(result.failures.some((failure) => failure.code === 'byte_budget_exceeded')).toBe(true);
    expect(result.entries).toHaveLength(1);
  });
  it('retains the parent sitemap when a nested sitemap fetch fails', async () => {
    const indexUrl = 'https://example.com/sitemap.xml';
    const childUrl = 'https://example.com/child.xml';
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) => {
      if (url === indexUrl) {
        return response(
          url,
          Buffer.from(
            '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/child.xml</loc></sitemap></sitemapindex>',
          ),
        );
      }
      return { ...response(url, Buffer.alloc(0)), status: 404 };
    });

    expect(result.failures).toEqual([
      {
        url: childUrl,
        sourceSitemap: indexUrl,
        reason: 'HTTP status 404',
        code: 'http_error',
      },
    ]);
  });

  it('rejects HTTP 206 Partial Content instead of parsing an incomplete sitemap', async () => {
    const sitemapUrl = 'https://example.com/sitemap.xml';
    const xml =
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      '<url><loc>https://example.com/page</loc></url></urlset>';
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) => ({
      ...response(url, Buffer.from(xml)),
      status: 206,
    }));

    expect(result.documents).toHaveLength(0);
    expect(result.entries).toHaveLength(0);
    expect(result.failures).toEqual([
      {
        url: sitemapUrl,
        reason: 'HTTP status 206',
        code: 'http_error',
      },
    ]);
  });

  it('continues processing valid children in a partially invalid sitemap index', async () => {
    const fetched: string[] = [];
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) => {
      fetched.push(url);
      if (url.endsWith('/sitemap.xml')) {
        return response(
          url,
          Buffer.from(
            '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>not a URL</loc></sitemap><sitemap><loc>https://example.com/valid.xml</loc></sitemap></sitemapindex>',
          ),
        );
      }
      return response(
        url,
        Buffer.from(
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
        ),
      );
    });

    expect(fetched).toEqual(['https://example.com/sitemap.xml', 'https://example.com/valid.xml']);
    expect(result.documents).toHaveLength(2);
    expect(result.entries).toEqual([
      {
        loc: 'https://example.com/page',
        sourceSitemap: 'https://example.com/valid.xml',
      },
    ]);
    expect(result.failures).toMatchObject([{ url: 'not a URL', code: 'invalid_entry' }]);
  });

  it('caps retained sitemap entries across a sitemap tree and marks the result truncated', async () => {
    const fetched: string[] = [];
    const result = await fetchSitemapTree(
      { startUrl: 'https://example.com/', maxEntries: 2 },
      async (url) => {
        fetched.push(url);
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            Buffer.from(
              '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/one.xml</loc></sitemap><sitemap><loc>https://example.com/two.xml</loc></sitemap></sitemapindex>',
            ),
          );
        }
        const suffix = url.endsWith('/one.xml') ? 'one' : 'two';
        return response(
          url,
          Buffer.from(
            `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/${suffix}-1</loc></url><url><loc>https://example.com/${suffix}-2</loc></url></urlset>`,
          ),
        );
      },
    );

    expect(fetched).toEqual(['https://example.com/sitemap.xml', 'https://example.com/one.xml']);
    expect(result.entries).toEqual([
      { loc: 'https://example.com/one-1', sourceSitemap: 'https://example.com/one.xml' },
      { loc: 'https://example.com/one-2', sourceSitemap: 'https://example.com/one.xml' },
    ]);
    expect(result.truncated).toBe(true);
  });

  it('caps child sitemap references and reports truncation', async () => {
    const fetched: string[] = [];
    const result = await fetchSitemapTree(
      { startUrl: 'https://example.com/', maxEntries: 1 },
      async (url) => {
        fetched.push(url);
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            Buffer.from(
              '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/one.xml</loc></sitemap><sitemap><loc>https://example.com/two.xml</loc></sitemap></sitemapindex>',
            ),
          );
        }
        return response(
          url,
          Buffer.from(
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/one</loc></url></urlset>',
          ),
        );
      },
    );

    expect(fetched).toEqual(['https://example.com/sitemap.xml', 'https://example.com/one.xml']);
    expect(
      result.references.filter((reference) => reference.source === 'sitemap_index'),
    ).toHaveLength(1);
    expect(result.entries).toEqual([
      { loc: 'https://example.com/one', sourceSitemap: 'https://example.com/one.xml' },
    ]);
    expect(result.truncated).toBe(true);
  });

  it('supports gzip sitemap files', async () => {
    const xml =
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/a</loc></url></urlset>';
    const compressed = gzipSync(Buffer.from(xml));
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) =>
      response(url, compressed, { 'content-type': 'application/gzip' }),
    );
    expect(result.entries).toHaveLength(1);
  });

  it('supports concatenated gzip members in sitemap files', async () => {
    const first = '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">';
    const second = '<url><loc>https://example.com/concatenated</loc></url></urlset>';
    const compressed = Buffer.concat([gzipSync(Buffer.from(first)), gzipSync(Buffer.from(second))]);
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) =>
      response(url, compressed),
    );

    expect(result.entries).toEqual([
      {
        loc: 'https://example.com/concatenated',
        sourceSitemap: 'https://example.com/sitemap.xml',
      },
    ]);
    expect(result.failures).toEqual([]);
  });

  it('parses valid XML despite misleading or non-XML content types', async () => {
    const xml = Buffer.from(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
    );

    for (const contentType of [
      'text/plain',
      'text/html',
      'application/octet-stream',
      'application/gzip',
    ]) {
      const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) =>
        response(url, xml, { 'content-type': contentType }),
      );
      expect(result.entries, contentType).toEqual([
        {
          loc: 'https://example.com/page',
          sourceSitemap: 'https://example.com/sitemap.xml',
        },
      ]);
      expect(result.failures, contentType).toEqual([]);
    }
  });

  it('reports unsupported HTTP content encodings explicitly', async () => {
    for (const contentEncoding of ['br', 'gzip, gzip']) {
      const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) =>
        response(url, Buffer.from('compressed bytes'), { 'content-encoding': contentEncoding }),
      );

      expect(result.documents, contentEncoding).toHaveLength(0);
      expect(result.failures[0]?.code, contentEncoding).toBe('unsupported_content');
    }
  });

  it('rejects invalid UTF-8 in both plain and gzip sitemap bodies', async () => {
    const prefix = Buffer.from(
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/',
    );
    const suffix = Buffer.from('</loc></url></urlset>');
    const invalidXmlBytes = Buffer.concat([prefix, Buffer.from([0xff]), suffix]);

    const plainResult = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) =>
      response(url, invalidXmlBytes),
    );
    const gzipResult = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) =>
      response(url, gzipSync(invalidXmlBytes), { 'content-type': 'application/gzip' }),
    );

    expect(plainResult.failures[0]).toMatchObject({ code: 'invalid_xml' });
    expect(gzipResult.failures[0]).toMatchObject({ code: 'invalid_xml' });
    expect(plainResult.documents).toHaveLength(0);
    expect(gzipResult.documents).toHaveLength(0);
  });

  it('reports malformed gzip payloads as decompression failures', async () => {
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) =>
      response(url, Buffer.from('not gzip'), { 'content-encoding': 'gzip' }),
    );

    expect(result.documents).toHaveLength(0);
    expect(result.failures[0]?.code).toBe('decompression_failed');
  });

  it('excludes out-of-scope page URLs declared in a sitemap', async () => {
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) =>
      response(
        url,
        Buffer.from(
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/allowed</loc></url><url><loc>https://attacker.test/foreign</loc></url></urlset>',
        ),
      ),
    );

    expect(result.entries).toEqual([
      { loc: 'https://example.com/allowed', sourceSitemap: 'https://example.com/sitemap.xml' },
    ]);
    expect(result.failures).toEqual([
      {
        url: 'https://attacker.test/foreign',
        sourceSitemap: 'https://example.com/sitemap.xml',
        reason: 'Sitemap page URL is outside the configured crawl scope',
        code: 'outside_scope',
      },
    ]);
  });

  it('rejects nested sitemap URLs outside the crawl scope', async () => {
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) =>
      response(
        url,
        Buffer.from(
          '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com.attacker.test/evil.xml</loc></sitemap></sitemapindex>',
        ),
      ),
    );
    expect(result.documents).toHaveLength(1);
    expect(result.failures[0]?.code).toBe('outside_scope');
  });

  it('does not fetch more documents than the configured limit', async () => {
    let calls = 0;
    const result = await fetchSitemapTree(
      { startUrl: 'https://example.com/', maxDocuments: 1 },
      async (url) => {
        calls += 1;
        return response(
          url,
          Buffer.from(
            '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/child.xml</loc></sitemap></sitemapindex>',
          ),
        );
      },
    );
    expect(calls).toBe(1);
    expect(result.truncated).toBe(true);
    expect(result.failures.some((failure) => failure.code === 'document_limit')).toBe(true);
  });

  it('falls back to the hard document cap when maxDocuments is not finite', async () => {
    const childUrls = Array.from(
      { length: 100 },
      (_, index) => `https://example.com/child-${index + 1}.xml`,
    );
    const indexXml = `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${childUrls
      .map((url) => `<sitemap><loc>${url}</loc></sitemap>`)
      .join('')}</sitemapindex>`;
    const fetched: string[] = [];

    const result = await fetchSitemapTree(
      { startUrl: 'https://example.com/', maxDocuments: Number.NaN },
      async (url) => {
        fetched.push(url);
        return response(
          url,
          Buffer.from(
            url.endsWith('/sitemap.xml')
              ? indexXml
              : '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>',
          ),
        );
      },
    );

    expect(fetched).toHaveLength(12);
    expect(result.documents).toHaveLength(12);
    expect(result.truncated).toBe(true);
    expect(result.failures.some((failure) => failure.code === 'document_limit')).toBe(true);
  });

  it('floors fractional document limits instead of exceeding them', async () => {
    let calls = 0;
    const result = await fetchSitemapTree(
      { startUrl: 'https://example.com/', maxDocuments: 1.9 },
      async (url) => {
        calls += 1;
        return response(
          url,
          Buffer.from(
            '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/child.xml</loc></sitemap></sitemapindex>',
          ),
        );
      },
    );

    expect(calls).toBe(1);
    expect(result.truncated).toBe(true);
  });

  it('reports malformed XML and HTTP errors without aborting the tree', async () => {
    let calls = 0;
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) => {
      calls += 1;
      if (calls === 1) {
        return response(
          url,
          Buffer.from(
            '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/bad.xml</loc></sitemap><sitemap><loc>https://example.com/missing.xml</loc></sitemap></sitemapindex>',
          ),
        );
      }
      if (url.endsWith('bad.xml')) return response(url, Buffer.from('<html/>'));
      return { ...response(url, Buffer.alloc(0)), status: 404 };
    });
    expect(result.failures.map((failure) => failure.code)).toEqual(['invalid_xml', 'http_error']);
  });

  it('does not treat a missing default sitemap as an error when a robots-declared alternative succeeds', async () => {
    const result = await fetchSitemapTree(
      { startUrl: 'https://example.com/', sitemapUrls: ['https://example.com/custom.xml'] },
      async (url) =>
        url.endsWith('/sitemap.xml')
          ? { ...response(url, Buffer.alloc(0)), status: 404 }
          : response(
              url,
              Buffer.from(
                '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
              ),
            ),
    );

    expect(result.documents.map((document) => document.url)).toEqual([
      'https://example.com/custom.xml',
    ]);
    expect(result.entries.map((entry) => entry.loc)).toEqual(['https://example.com/page']);
    expect(result.failures).toEqual([]);
  });

  it('keeps the default sitemap 404 when every robots-declared alternative fails', async () => {
    const result = await fetchSitemapTree(
      { startUrl: 'https://example.com/', sitemapUrls: ['https://example.com/custom.xml'] },
      async (url) => ({ ...response(url, Buffer.alloc(0)), status: 404 }),
    );

    expect(result.failures).toHaveLength(2);
    expect(result.failures.every((failure) => failure.code === 'http_error')).toBe(true);
  });

  it('fetches sitemap URLs declared in robots.txt alongside the default sitemap', async () => {
    const fetched: string[] = [];
    const result = await fetchSitemapTree(
      { startUrl: 'https://example.com/', sitemapUrls: ['https://example.com/custom.xml'] },
      async (url) => {
        fetched.push(url);
        return response(
          url,
          Buffer.from(
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
          ),
        );
      },
    );
    expect(fetched).toEqual(['https://example.com/sitemap.xml', 'https://example.com/custom.xml']);
    expect(result.documents).toHaveLength(2);
    expect(result.entries).toHaveLength(2);
  });

  it('does not count out-of-scope sitemap references against the fetch limit', async () => {
    const fetched: string[] = [];
    const result = await fetchSitemapTree(
      { startUrl: 'https://example.com/', maxDocuments: 2 },
      async (url) => {
        fetched.push(url);
        if (url.endsWith('/sitemap.xml')) {
          return response(
            url,
            Buffer.from(
              '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://attacker.test/out.xml</loc></sitemap><sitemap><loc>https://example.com/valid.xml</loc></sitemap></sitemapindex>',
            ),
          );
        }
        return response(
          url,
          Buffer.from(
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
          ),
        );
      },
    );
    expect(fetched).toEqual(['https://example.com/sitemap.xml', 'https://example.com/valid.xml']);
    expect(result.entries).toHaveLength(1);
    expect(result.failures.some((failure) => failure.code === 'outside_scope')).toBe(true);
    expect(result.truncated).toBe(false);
  });

  it('retries a redirect destination when an earlier alias fails to load', async () => {
    const fetched: string[] = [];
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) => {
      fetched.push(url);
      if (url.endsWith('/sitemap.xml')) {
        return response(
          url,
          Buffer.from(
            '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/old.xml</loc></sitemap><sitemap><loc>https://example.com/current.xml</loc></sitemap></sitemapindex>',
          ),
        );
      }
      if (url.endsWith('/old.xml')) {
        return {
          ...response(url, Buffer.alloc(0)),
          status: 404,
          finalUrl: 'https://example.com/current.xml',
          redirectChain: [{ from: url, to: 'https://example.com/current.xml', status: 301 }],
        };
      }
      if (url.endsWith('/current.xml')) {
        return response(
          url,
          Buffer.from(
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/recovered-page</loc></url></urlset>',
          ),
        );
      }
      throw new Error(`Unexpected sitemap request: ${url}`);
    });

    expect(fetched).toEqual([
      'https://example.com/sitemap.xml',
      'https://example.com/old.xml',
      'https://example.com/current.xml',
    ]);
    expect(result.documents).toHaveLength(2);
    expect(result.entries).toEqual([
      {
        loc: 'https://example.com/recovered-page',
        sourceSitemap: 'https://example.com/current.xml',
      },
    ]);
    expect(result.failures).toMatchObject([
      { url: 'https://example.com/old.xml', code: 'http_error' },
    ]);
  });

  it('reports duplicate normalized page URLs across sitemap entries and documents', async () => {
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) => {
      if (url.endsWith('/sitemap.xml')) {
        return response(
          url,
          Buffer.from(
            '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/one.xml</loc></sitemap><sitemap><loc>https://example.com/two.xml</loc></sitemap></sitemapindex>',
          ),
        );
      }
      if (url.endsWith('/one.xml')) {
        return response(
          url,
          Buffer.from(
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url><url><loc>https://example.com/page#section</loc></url></urlset>',
          ),
        );
      }
      return response(
        url,
        Buffer.from(
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
        ),
      );
    });

    expect(result.entries).toHaveLength(3);
    expect(result.duplicateEntries).toEqual([
      {
        normalizedUrl: 'https://example.com/page',
        occurrenceCount: 3,
        sourceSitemaps: ['https://example.com/one.xml', 'https://example.com/two.xml'],
      },
    ]);
  });

  it('does not fetch a sitemap again when its final redirect URL is also listed in robots.txt', async () => {
    const fetched: string[] = [];
    const result = await fetchSitemapTree(
      {
        startUrl: 'https://example.com/',
        sitemapUrls: ['https://example.com/sitemaps/main.xml'],
      },
      async (url) => {
        fetched.push(url);
        return {
          ...response(
            url,
            Buffer.from(
              '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
            ),
          ),
          finalUrl: 'https://example.com/sitemaps/main.xml',
          redirectChain: [
            {
              from: 'https://example.com/sitemap.xml',
              to: 'https://example.com/sitemaps/main.xml',
              status: 301,
            },
          ],
        };
      },
    );

    expect(fetched).toEqual(['https://example.com/sitemap.xml']);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0]).toMatchObject({
      url: 'https://example.com/sitemap.xml',
      finalUrl: 'https://example.com/sitemaps/main.xml',
    });
    expect(result.entries).toEqual([
      {
        loc: 'https://example.com/page',
        sourceSitemap: 'https://example.com/sitemap.xml',
      },
    ]);
  });

  it('rejects a sitemap response whose final URL leaves the crawl scope', async () => {
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) => ({
      ...response(
        url,
        Buffer.from(
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
        ),
      ),
      finalUrl: 'https://attacker.test/redirected.xml',
    }));

    expect(result.documents).toHaveLength(0);
    expect(result.entries).toHaveLength(0);
    expect(result.failures).toEqual([
      {
        url: 'https://example.com/sitemap.xml',
        reason: 'Sitemap redirect ended outside the configured crawl scope',
        code: 'outside_scope',
      },
    ]);
  });

  it('reports duplicate normalized child sitemap references without fetching a document twice', async () => {
    const fetched: string[] = [];
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) => {
      fetched.push(url);
      if (url.endsWith('/sitemap.xml')) {
        return response(
          url,
          Buffer.from(
            '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/child.xml</loc></sitemap><sitemap><loc>https://example.com/child.xml#fragment</loc></sitemap></sitemapindex>',
          ),
        );
      }
      return response(
        url,
        Buffer.from(
          '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
        ),
      );
    });

    expect(fetched).toEqual(['https://example.com/sitemap.xml', 'https://example.com/child.xml']);
    expect(result.duplicateSitemaps).toEqual([
      {
        normalizedUrl: 'https://example.com/child.xml',
        occurrenceCount: 2,
        sourceSitemaps: ['https://example.com/sitemap.xml'],
      },
    ]);
  });

  it('preserves multiple discovery sources for the same initial sitemap without fetching twice', async () => {
    const fetched: string[] = [];
    const result = await fetchSitemapTree(
      { startUrl: 'https://example.com/', sitemapUrls: ['https://example.com/sitemap.xml'] },
      async (url) => {
        fetched.push(url);
        return response(
          url,
          Buffer.from(
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
          ),
        );
      },
    );

    expect(fetched).toEqual(['https://example.com/sitemap.xml']);
    expect(result.references).toMatchObject([
      {
        normalizedUrl: 'https://example.com/sitemap.xml',
        source: 'default',
        finalUrl: 'https://example.com/sitemap.xml',
      },
      {
        normalizedUrl: 'https://example.com/sitemap.xml',
        source: 'robots_txt',
        finalUrl: 'https://example.com/sitemap.xml',
      },
    ]);
    // The default /sitemap.xml probe is only a fallback; robots.txt
    // explicitly declaring that same URL is not a duplicate declaration.
    expect(result.duplicateReferences).toEqual([]);
  });

  it('reports duplicate explicit sitemap declarations but excludes the default probe', async () => {
    const result = await fetchSitemapTree(
      {
        startUrl: 'https://example.com/',
        sitemapUrl: 'https://example.com/declared.xml',
        sitemapUrls: ['https://example.com/declared.xml'],
      },
      async (url) =>
        response(
          url,
          Buffer.from(
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
          ),
        ),
    );

    expect(result.duplicateReferences).toEqual([
      {
        normalizedUrl: 'https://example.com/declared.xml',
        occurrenceCount: 2,
        sources: ['configured', 'robots_txt'],
        sourceSitemaps: [],
      },
    ]);
  });

  it('records distinct sitemap URLs that redirect to the same final document and parses it once', async () => {
    const fetched: string[] = [];
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) => {
      fetched.push(url);
      if (url.endsWith('/sitemap.xml')) {
        return response(
          url,
          Buffer.from(
            '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://example.com/old.xml</loc></sitemap><sitemap><loc>https://example.com/alias.xml</loc></sitemap></sitemapindex>',
          ),
        );
      }
      return {
        ...response(
          url,
          Buffer.from(
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>',
          ),
        ),
        finalUrl: 'https://example.com/current.xml',
        redirectChain: [{ from: url, to: 'https://example.com/current.xml', status: 301 }],
      };
    });

    expect(fetched).toEqual([
      'https://example.com/sitemap.xml',
      'https://example.com/old.xml',
      'https://example.com/alias.xml',
    ]);
    expect(result.documents).toHaveLength(2);
    expect(result.entries).toEqual([
      {
        loc: 'https://example.com/page',
        sourceSitemap: 'https://example.com/old.xml',
      },
    ]);
    expect(result.duplicateDocumentAliases).toEqual([
      {
        normalizedFinalUrl: 'https://example.com/current.xml',
        requestedUrls: ['https://example.com/alias.xml', 'https://example.com/old.xml'],
      },
    ]);
  });

  it('fetches child sitemaps whose query parameter order differs as separate documents', async () => {
    const first = 'https://example.com/parts.xml?sort=price&filter=blue';
    const second = 'https://example.com/parts.xml?filter=blue&sort=price';
    // Query separators must be XML-escaped inside <loc> text nodes.
    const firstXml = first.replaceAll('&', '&amp;');
    const secondXml = second.replaceAll('&', '&amp;');
    const fetched: string[] = [];
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) => {
      fetched.push(url);
      if (url === 'https://example.com/sitemap.xml') {
        return response(
          url,
          Buffer.from(
            `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${firstXml}</loc></sitemap><sitemap><loc>${secondXml}</loc></sitemap></sitemapindex>`,
          ),
        );
      }
      return response(
        url,
        Buffer.from(
          `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page-${fetched.length}</loc></url></urlset>`,
        ),
      );
    });

    expect(fetched).toEqual(['https://example.com/sitemap.xml', first, second]);
    expect(result.documents).toHaveLength(3);
    expect(result.entries).toEqual([
      { loc: 'https://example.com/page-2', sourceSitemap: first },
      { loc: 'https://example.com/page-3', sourceSitemap: second },
    ]);
  });

  it('accepts gzip output at the exact decompressed byte limit and rejects one byte over', async () => {
    const xml = `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/${'a'.repeat(1_200)}</loc></url></urlset>`;
    const compressed = gzipSync(Buffer.from(xml));
    const exactLimit = Buffer.byteLength(xml);

    const accepted = await fetchSitemapTree(
      { startUrl: 'https://example.com/', maxDecompressedBytes: exactLimit },
      async (url) => response(url, compressed),
    );
    expect(accepted.documents).toHaveLength(1);
    expect(accepted.failures).toEqual([]);

    const rejected = await fetchSitemapTree(
      { startUrl: 'https://example.com/', maxDecompressedBytes: exactLimit - 1 },
      async (url) => response(url, compressed),
    );
    expect(rejected.documents).toHaveLength(0);
    expect(rejected.failures[0]?.code).toBe('decompressed_too_large');
  });

  it('does not start a sitemap request after the shared absolute deadline', async () => {
    const fetchDocument = vi.fn();
    const result = await fetchSitemapTree(
      { startUrl: 'https://example.com/', deadlineAt: Date.now() - 1 },
      fetchDocument,
    );

    expect(fetchDocument).not.toHaveBeenCalled();
    expect(result.documents).toHaveLength(0);
    expect(result.failures[0]?.code).toBe('deadline_exceeded');
  });

  it('reports truncated gzip streams as decompression failures', async () => {
    const xml =
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/page</loc></url></urlset>';
    const compressed = gzipSync(Buffer.from(xml)).subarray(0, -5);
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) =>
      response(url, compressed),
    );

    expect(result.documents).toHaveLength(0);
    expect(result.entries).toHaveLength(0);
    expect(result.failures[0]?.code).toBe('decompression_failed');
  });

  it('retains a bounded sitemap sample and reports a lower-bound entry count', async () => {
    const xml =
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      Array.from(
        { length: 700 },
        (_, index) => `<url><loc>https://example.com/page-${index}</loc></url>`,
      ).join('') +
      '</urlset>';
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) =>
      response(url, Buffer.from(xml)),
    );

    expect(result.documents[0]?.entryCount).toBe(501);
    expect(result.entries).toHaveLength(501);
    expect(result.truncated).toBe(true);
  });

  it('preserves XHTML hreflang alternates in the sitemap tree inventory', async () => {
    const xml =
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml"><url><loc>https://example.com/uk/page</loc><xhtml:link rel="alternate" hreflang="uk" href="https://example.com/uk/page"/><xhtml:link rel="alternate" hreflang="en" href="https://example.com/en/page"/></url></urlset>';
    const result = await fetchSitemapTree({ startUrl: 'https://example.com/' }, async (url) =>
      response(url, Buffer.from(xml)),
    );
    expect(result.entries[0]?.alternates).toEqual([
      { lang: 'uk', href: 'https://example.com/uk/page' },
      { lang: 'en', href: 'https://example.com/en/page' },
    ]);
  });
});
