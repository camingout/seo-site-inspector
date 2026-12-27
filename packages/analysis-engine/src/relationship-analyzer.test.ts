import { describe, expect, it } from 'vitest';
import type { CrawledPageResult } from '@seo-inspector/crawler';
import {
  analyzeSeoRelationshipDependencies,
  analyzeUrlRelationships,
} from './relationship-analyzer.js';

function crawledPage(overrides: Partial<CrawledPageResult> = {}): CrawledPageResult {
  return {
    requestedUrl: 'https://example.com/page/',
    finalUrl: 'https://example.com/page',
    depth: 0,
    status: 200,
    contentType: 'text/html',
    redirectChain: [
      { from: 'https://example.com/page/', to: 'https://example.com/page', status: 308 },
    ],
    parsed: {
      sourceUrl: 'https://example.com/page',
      canonical: null,
      hreflang: [],
      semanticStructure: { metadataTraversalTruncated: false },
    } as unknown as CrawledPageResult['parsed'],
    error: null,
    skipReason: null,
    ...overrides,
  } as CrawledPageResult;
}

describe('analyzeUrlRelationships', () => {
  it('deduplicates repeated hreflang declarations before emitting relationship findings', () => {
    const source = crawledPage({
      requestedUrl: 'https://example.com/uk/page',
      finalUrl: 'https://example.com/uk/page',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/uk/page',
        canonical: null,
        hreflang: [
          {
            lang: 'en',
            href: 'https://example.com/en/page',
            resolvedUrl: 'https://example.com/en/page',
          },
          {
            lang: 'en',
            href: 'https://example.com/en/page',
            resolvedUrl: 'https://example.com/en/page',
          },
        ],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: 'https://example.com/en/page',
      finalUrl: 'https://example.com/en/page',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/en/page',
        canonical: null,
        htmlLang: 'uk',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });

    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });

    expect(
      result.filter((item) => item.check === 'seo_relationship_language_conflict'),
    ).toHaveLength(1);
  });

  it('flags canonical targets that carry meta or X-Robots-Tag noindex', () => {
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: 'https://example.com/target',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: 'https://example.com/target',
      finalUrl: 'https://example.com/target',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/target',
        canonical: null,
        metaRobots: 'noindex,follow',
        htmlLang: 'uk',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
      xRobotsTag: 'noindex',
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });
    expect(
      result.filter((item) => item.check === 'seo_relationship_canonical_noindex'),
    ).toHaveLength(1);
    expect(result[0]?.evidence).toMatchObject({ noindexSources: ['meta robots', 'X-Robots-Tag'] });
  });

  it('flags same-site canonical targets missing from a complete sitemap inventory', () => {
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: 'https://www.example.com/canonical-target',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source],
      sitemapEntries: [
        { loc: 'https://example.com/source', sourceSitemap: 'https://example.com/sitemap.xml' },
      ],
      sitemapInventoryComplete: true,
    });
    const finding = result.find(
      (item) => item.check === 'seo_relationship_canonical_target_missing_from_sitemap',
    );
    expect(finding?.status).toBe('failed');
    expect(finding?.evidence).toMatchObject({
      issueType: 'canonical_target_missing_from_sitemap',
      relationshipRole: 'cause',
      canonicalUrl: 'https://www.example.com/canonical-target',
      sitemapInventoryComplete: true,
      matchingSitemapUrls: [],
    });
  });

  it('keeps canonical sitemap absence uncertain when the inventory is incomplete', () => {
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: 'https://example.com/canonical-target',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source],
      sitemapEntries: [],
      sitemapInventoryComplete: false,
    });
    const finding = result.find(
      (item) => item.check === 'seo_relationship_canonical_target_missing_from_sitemap',
    );
    expect(finding?.status).toBe('insufficient_data');
    expect(finding?.evidence).toMatchObject({
      issueType: 'canonical_target_sitemap_unverified',
      relationshipRole: 'uncertain',
      sitemapInventoryComplete: false,
    });
  });

  it('matches canonical sitemap targets through observed redirect aliases', () => {
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: 'https://example.com/target/',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: 'https://example.com/target/',
      finalUrl: 'https://example.com/target',
      redirectChain: [
        { from: 'https://example.com/target/', to: 'https://example.com/target', status: 308 },
      ],
      parsed: {
        sourceUrl: 'https://example.com/target',
        canonical: null,
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [
        { loc: 'https://example.com/target', sourceSitemap: 'https://example.com/sitemap.xml' },
      ],
      sitemapInventoryComplete: true,
    });
    expect(
      result.some(
        (item) => item.check === 'seo_relationship_canonical_target_missing_from_sitemap',
      ),
    ).toBe(false);
  });

  it('does not require external canonical targets in the local sitemap', () => {
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: 'https://publisher.example.net/original',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source],
      sitemapEntries: [
        { loc: 'https://example.com/source', sourceSitemap: 'https://example.com/sitemap.xml' },
      ],
      sitemapInventoryComplete: true,
    });
    expect(
      result.some(
        (item) => item.check === 'seo_relationship_canonical_target_missing_from_sitemap',
      ),
    ).toBe(false);
  });

  it('flags canonical targets blocked by the applicable robots policy', () => {
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: 'https://example.com/private/page',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source],
      sitemapEntries: [],
      robotsByOrigin: {
        'https://example.com': {
          url: 'https://example.com/robots.txt',
          finalUrl: 'https://example.com/robots.txt',
          httpStatus: 200,
          status: 'available',
          parsed: {
            groups: [
              { userAgents: ['*'], rules: [{ type: 'disallow', path: '/private/', line: 2 }] },
            ],
            sitemaps: [],
          },
          sitemapUrls: [],
          failureReason: null,
        },
      },
    });
    expect(result).toHaveLength(1);
    expect(result[0]?.check).toBe('seo_relationship_canonical_robots_blocked');
    expect(result[0]?.evidence).toMatchObject({ robotsMatchedRule: 'Disallow: /private/' });
  });

  it('flags hreflang targets canonicalized to a different language URL', () => {
    const source = crawledPage({
      requestedUrl: 'https://example.com/uk/page',
      finalUrl: 'https://example.com/uk/page',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/uk/page',
        canonical: null,
        hreflang: [
          {
            lang: 'en',
            href: 'https://example.com/en/page',
            resolvedUrl: 'https://example.com/en/page',
          },
        ],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: 'https://example.com/en/page',
      finalUrl: 'https://example.com/en/page',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/en/page',
        canonical: 'https://example.com/uk/page',
        htmlLang: 'en-US',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });
    expect(
      result.some((item) => item.check === 'seo_relationship_hreflang_canonical_mismatch'),
    ).toBe(true);
  });

  it('detects hreflang and HTML language conflicts but accepts regional language subtags', () => {
    const source = crawledPage({
      requestedUrl: 'https://example.com/uk/page',
      finalUrl: 'https://example.com/uk/page',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/uk/page',
        canonical: null,
        hreflang: [
          {
            lang: 'en',
            href: 'https://example.com/en/page',
            resolvedUrl: 'https://example.com/en/page',
          },
        ],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: 'https://example.com/en/page',
      finalUrl: 'https://example.com/en/page',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/en/page',
        canonical: null,
        htmlLang: 'uk-UA',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });
    expect(
      result.filter((item) => item.check === 'seo_relationship_language_conflict'),
    ).toHaveLength(1);
  });

  it('groups canonical, hreflang and sitemap references to the same observed redirect', () => {
    const result = analyzeUrlRelationships({
      startUrl: 'https://example.com/',
      pages: [
        crawledPage({
          requestedUrl: 'https://example.com/page/',
          finalUrl: 'https://example.com/page',
          parsed: {
            sourceUrl: 'https://example.com/page',
            canonical: 'https://example.com/page/',
            hreflang: [
              {
                lang: 'uk',
                href: 'https://example.com/page/',
                resolvedUrl: 'https://example.com/page/',
              },
            ],
          } as unknown as CrawledPageResult['parsed'],
        }),
      ],
      sitemapEntries: [
        { loc: 'https://example.com/page/', sourceSitemap: 'https://example.com/sitemap.xml' },
      ],
    });

    expect(result).toHaveLength(1);
    expect(result[0]?.check).toBe('seo_relationship_redirected_url');
    expect(result[0]?.message).toContain('Canonical веде на URL, що перенаправляється (HTTP 308)');
    expect(result[0]?.evidence).toMatchObject({
      redirectedUrl: 'https://example.com/page/',
      finalUrl: 'https://example.com/page',
      signalTypes: ['canonical', 'hreflang', 'sitemap'],
      referenceCount: 3,
      confidence: 'confirmed',
    });
  });

  it('does not infer trailing-slash equivalence without an observed redirect', () => {
    const result = analyzeUrlRelationships({
      startUrl: 'https://example.com/',
      pages: [
        crawledPage({
          redirectChain: [],
          requestedUrl: 'https://example.com/page',
          finalUrl: 'https://example.com/page',
          parsed: {
            sourceUrl: 'https://example.com/page',
            canonical: 'https://example.com/page/',
            hreflang: [],
          } as unknown as CrawledPageResult['parsed'],
        }),
      ],
      sitemapEntries: [
        { loc: 'https://example.com/page/', sourceSitemap: 'https://example.com/sitemap.xml' },
      ],
    });

    expect(result).toEqual([]);
  });

  it('preserves query strings when matching redirect aliases', () => {
    const result = analyzeUrlRelationships({
      startUrl: 'https://example.com/',
      pages: [
        crawledPage({
          requestedUrl: 'https://example.com/page/?id=1',
          finalUrl: 'https://example.com/page?id=1',
          redirectChain: [
            {
              from: 'https://example.com/page/?id=1',
              to: 'https://example.com/page?id=1',
              status: 308,
            },
          ],
          parsed: {
            sourceUrl: 'https://example.com/page?id=1',
            canonical: 'https://example.com/page/?id=1',
            hreflang: [],
          } as unknown as CrawledPageResult['parsed'],
        }),
      ],
      sitemapEntries: [],
    });

    expect(result).toHaveLength(1);
  });

  it('shows the exact intermediate alias referenced in a multi-hop redirect chain', () => {
    const result = analyzeUrlRelationships({
      startUrl: 'https://example.com/',
      pages: [
        crawledPage({
          requestedUrl: 'https://example.com/start/',
          finalUrl: 'https://example.com/final',
          redirectChain: [
            { from: 'https://example.com/start/', to: 'https://example.com/middle', status: 301 },
            { from: 'https://example.com/middle', to: 'https://example.com/final', status: 308 },
          ],
          parsed: {
            sourceUrl: 'https://example.com/final',
            canonical: 'https://example.com/middle',
            hreflang: [],
          } as unknown as CrawledPageResult['parsed'],
        }),
      ],
      sitemapEntries: [],
    });

    expect(result).toHaveLength(1);
    expect(result[0]?.evidence).toMatchObject({
      redirectedUrl: 'https://example.com/middle',
      requestedUrl: 'https://example.com/start/',
      finalUrl: 'https://example.com/final',
    });
  });

  it('ignores malformed declarations and does not emit duplicate references', () => {
    const result = analyzeUrlRelationships({
      startUrl: 'https://example.com/',
      pages: [
        crawledPage({
          parsed: {
            sourceUrl: 'https://example.com/page',
            canonical: 'https://example.com/page/',
            hreflang: [
              {
                lang: 'uk',
                href: 'https://example.com/page/',
                resolvedUrl: 'https://example.com/page/',
              },
              {
                lang: 'uk',
                href: 'https://example.com/page/',
                resolvedUrl: 'https://example.com/page/',
              },
            ],
          } as unknown as CrawledPageResult['parsed'],
        }),
      ],
      sitemapEntries: [],
    });

    expect(result).toHaveLength(1);
    expect(result[0]?.evidence.referenceCount).toBe(2);
  });
  it('detects canonical and hreflang references to an observed HTTP error even without parsed HTML', () => {
    const targetUrl = 'https://example.com/missing-language';
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: targetUrl,
        hreflang: [{ lang: 'en', href: targetUrl, resolvedUrl: targetUrl }],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: targetUrl,
      finalUrl: targetUrl,
      redirectChain: [],
      status: 404,
      parsed: null,
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });
    const canonical = result.find(
      (item) => item.check === 'seo_relationship_canonical_target_http_error',
    );
    const hreflang = result.find(
      (item) => item.check === 'seo_relationship_hreflang_target_http_error',
    );

    expect(canonical?.evidence).toMatchObject({
      targetHttpStatus: 404,
      relationshipRole: 'consequence',
    });
    expect(hreflang?.evidence).toMatchObject({
      targetHttpStatus: 404,
      relationshipRole: 'consequence',
    });
    expect(canonical?.evidence.rootCauseId).toBe(hreflang?.evidence.rootCauseId);
  });

  it('groups HTTP errors reached through different observed aliases by their final URL', () => {
    const canonicalSource = crawledPage({
      requestedUrl: 'https://example.com/canonical-source',
      finalUrl: 'https://example.com/canonical-source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/canonical-source',
        canonical: 'https://example.com/old-canonical',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const hreflangSource = crawledPage({
      requestedUrl: 'https://example.com/hreflang-source',
      finalUrl: 'https://example.com/hreflang-source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/hreflang-source',
        canonical: null,
        hreflang: [
          {
            lang: 'en',
            href: 'https://example.com/old-language',
            resolvedUrl: 'https://example.com/old-language',
          },
        ],
      } as unknown as CrawledPageResult['parsed'],
    });
    const finalTarget = 'https://example.com/missing';
    const canonicalAlias = crawledPage({
      requestedUrl: 'https://example.com/old-canonical',
      finalUrl: finalTarget,
      redirectChain: [{ from: 'https://example.com/old-canonical', to: finalTarget, status: 301 }],
      status: 404,
      parsed: null,
    });
    const hreflangAlias = crawledPage({
      requestedUrl: 'https://example.com/old-language',
      finalUrl: finalTarget,
      redirectChain: [{ from: 'https://example.com/old-language', to: finalTarget, status: 301 }],
      status: 404,
      parsed: null,
    });

    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [canonicalSource, hreflangSource, canonicalAlias, hreflangAlias],
      sitemapEntries: [],
    });
    const canonical = result.find(
      (item) => item.check === 'seo_relationship_canonical_target_http_error',
    );
    const hreflang = result.find(
      (item) => item.check === 'seo_relationship_hreflang_target_http_error',
    );

    expect(canonical?.evidence).toMatchObject({
      targetHttpStatus: 404,
      targetFinalUrl: finalTarget,
    });
    expect(hreflang?.evidence).toMatchObject({ targetHttpStatus: 404 });
    expect(canonical?.evidence.rootCauseId).toBe('http-target:https://example.com/missing');
    expect(canonical?.evidence.rootCauseId).toBe(hreflang?.evidence.rootCauseId);
  });

  it('keeps transient fetch failures uncertain instead of reporting a confirmed broken target', () => {
    const targetUrl = 'https://example.com/temporarily-unreachable';
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: targetUrl,
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: targetUrl,
      finalUrl: null,
      redirectChain: [],
      status: null,
      error: 'connect timeout',
      parsed: null,
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });
    expect(result[0]?.check).toBe('seo_relationship_canonical_target_fetch_failed');
    expect(result[0]?.evidence).toMatchObject({
      confidence: 'probable',
      relationshipRole: 'uncertain',
      fetchError: 'connect timeout',
    });
  });

  it('links sitemap noindex findings to the same observed indexability cause as canonical references', () => {
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: 'https://example.com/target',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: 'https://example.com/target',
      finalUrl: 'https://example.com/target',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/target',
        canonical: null,
        metaRobots: 'noindex,follow',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [
        { loc: 'https://example.com/target', sourceSitemap: 'https://example.com/sitemap.xml' },
        {
          loc: 'https://example.com/target',
          sourceSitemap: 'https://example.com/other-sitemap.xml',
        },
      ],
    });
    const canonical = result.find((item) => item.check === 'seo_relationship_canonical_noindex');
    const sitemap = result.filter((item) => item.check === 'seo_relationship_sitemap_noindex');

    expect(sitemap).toHaveLength(1);
    expect(sitemap[0]?.evidence).toMatchObject({
      issueType: 'sitemap_target_noindex',
      noindexSources: ['meta robots'],
      sourceSitemap: 'https://example.com/sitemap.xml',
      relationshipRole: 'consequence',
    });
    expect(sitemap[0]?.evidence.rootCauseId).toBe(canonical?.evidence.rootCauseId);
    expect(sitemap[0]?.evidence.rootCauseId).toBe(
      'indexability:noindex:https://example.com/target',
    );
  });

  it('flags sitemap URLs that canonicalize elsewhere or are blocked by robots.txt', () => {
    const target = crawledPage({
      requestedUrl: 'https://example.com/private/page',
      finalUrl: 'https://example.com/private/page',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/private/page',
        canonical: 'https://example.com/public/page',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [target],
      sitemapEntries: [
        {
          loc: 'https://example.com/private/page',
          sourceSitemap: 'https://example.com/sitemap.xml',
        },
      ],
      robotsByOrigin: {
        'https://example.com': {
          url: 'https://example.com/robots.txt',
          finalUrl: 'https://example.com/robots.txt',
          httpStatus: 200,
          status: 'available',
          parsed: {
            groups: [
              { userAgents: ['*'], rules: [{ type: 'disallow', path: '/private/', line: 2 }] },
            ],
            sitemaps: [],
          },
          sitemapUrls: [],
          failureReason: null,
        },
      },
    });
    const canonical = result.find(
      (item) => item.check === 'seo_relationship_sitemap_canonical_mismatch',
    );
    const robots = result.find((item) => item.check === 'seo_relationship_sitemap_robots_blocked');

    expect(canonical?.evidence).toMatchObject({
      sitemapUrl: 'https://example.com/private/page',
      canonicalUrl: 'https://example.com/public/page',
      relationshipRole: 'consequence',
    });
    expect(robots?.evidence).toMatchObject({
      robotsMatchedRule: 'Disallow: /private/',
      relationshipRole: 'consequence',
    });
  });

  it('correlates internal links that point to an observed redirect alias', () => {
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: null,
        hreflang: [],
        links: [
          {
            href: '/old-destination',
            resolvedUrl: 'https://example.com/old-destination',
            text: 'Destination',
            rel: [],
            hreflang: null,
            target: null,
            type: null,
            linkKind: 'anchor',
            isInternal: true,
          },
        ],
      } as unknown as CrawledPageResult['parsed'],
    });
    const destination = crawledPage({
      requestedUrl: 'https://example.com/old-destination',
      finalUrl: 'https://example.com/new-destination',
      redirectChain: [
        {
          from: 'https://example.com/old-destination',
          to: 'https://example.com/new-destination',
          status: 301,
        },
      ],
      parsed: {
        sourceUrl: 'https://example.com/new-destination',
        canonical: null,
        hreflang: [],
        links: [],
      } as unknown as CrawledPageResult['parsed'],
    });

    const result = analyzeUrlRelationships({
      startUrl: 'https://example.com/',
      pages: [source, destination],
      sitemapEntries: [],
    });

    expect(result).toHaveLength(1);
    expect(result[0]?.evidence).toMatchObject({
      redirectedUrl: 'https://example.com/old-destination',
      finalUrl: 'https://example.com/new-destination',
      signalTypes: ['internal-link'],
      referenceCount: 1,
      references: [
        {
          sourceUrl: 'https://example.com/source',
          signalType: 'internal-link',
          declaredUrl: '/old-destination',
        },
      ],
    });
  });

  it('correlates internal links to observed HTTP errors with canonical references to the same target', () => {
    const targetUrl = 'https://example.com/missing';
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: targetUrl,
        hreflang: [],
        links: [
          {
            href: '/missing',
            resolvedUrl: targetUrl,
            text: 'Missing page',
            rel: [],
            hreflang: null,
            target: null,
            type: null,
            linkKind: 'anchor',
            isInternal: true,
          },
        ],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: targetUrl,
      finalUrl: targetUrl,
      redirectChain: [],
      status: 404,
      parsed: null,
    });

    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });
    const canonical = result.find(
      (item) => item.check === 'seo_relationship_canonical_target_http_error',
    );
    const internalLink = result.find(
      (item) => item.check === 'seo_relationship_internal_link_target_http_error',
    );

    expect(internalLink?.evidence).toMatchObject({
      issueType: 'internal_link_target_http_error',
      rootCauseId: 'http-target:https://example.com/missing',
      relationshipRole: 'consequence',
      sourceUrl: 'https://example.com/source',
      declaredUrl: '/missing',
      targetHttpStatus: 404,
      linkText: 'Missing page',
    });
    expect(internalLink?.evidence.rootCauseId).toBe(canonical?.evidence.rootCauseId);
  });

  it('keeps internal-link target fetch failures uncertain', () => {
    const targetUrl = 'https://example.com/temporarily-unreachable';
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: null,
        hreflang: [],
        links: [
          {
            href: targetUrl,
            resolvedUrl: targetUrl,
            text: 'Temporary target',
            rel: [],
            hreflang: null,
            target: null,
            type: null,
            linkKind: 'anchor',
            isInternal: true,
          },
        ],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: targetUrl,
      finalUrl: null,
      redirectChain: [],
      status: null,
      error: 'connect timeout',
      parsed: null,
    });

    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });
    const finding = result.find(
      (item) => item.check === 'seo_relationship_internal_link_target_fetch_failed',
    );

    expect(finding?.evidence).toMatchObject({
      rootCauseId: 'fetch-target:https://example.com/temporarily-unreachable',
      relationshipRole: 'uncertain',
      confidence: 'probable',
      fetchError: 'connect timeout',
      linkText: 'Temporary target',
    });
  });

  it('shares noindex root causes between internal links and canonical/sitemap declarations', () => {
    const targetUrl = 'https://example.com/noindex';
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: targetUrl,
        hreflang: [],
        links: [
          {
            href: '/noindex',
            resolvedUrl: targetUrl,
            text: 'Private page',
            rel: [],
            hreflang: null,
            target: null,
            type: null,
            linkKind: 'anchor',
            isInternal: true,
          },
        ],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: targetUrl,
      finalUrl: targetUrl,
      redirectChain: [],
      parsed: {
        sourceUrl: targetUrl,
        canonical: null,
        metaRobots: 'noindex,follow',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });

    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [{ loc: targetUrl, sourceSitemap: 'https://example.com/sitemap.xml' }],
    });
    const canonical = result.find((item) => item.check === 'seo_relationship_canonical_noindex');
    const sitemap = result.find((item) => item.check === 'seo_relationship_sitemap_noindex');
    const internalLink = result.find(
      (item) => item.check === 'seo_relationship_internal_link_target_noindex',
    );

    expect(internalLink?.evidence).toMatchObject({
      rootCauseId: 'indexability:noindex:https://example.com/noindex',
      relationshipRole: 'consequence',
      sourceUrl: 'https://example.com/source',
      declaredUrl: '/noindex',
      noindexSources: ['meta robots'],
      linkText: 'Private page',
    });
    expect(internalLink?.evidence.rootCauseId).toBe(canonical?.evidence.rootCauseId);
    expect(internalLink?.evidence.rootCauseId).toBe(sitemap?.evidence.rootCauseId);
  });

  it('flags internal links blocked by robots.txt without assuming unknown policies are blocked', () => {
    const targetUrl = 'https://example.com/private/section';
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: null,
        hreflang: [],
        links: [
          {
            href: '/private/section',
            resolvedUrl: targetUrl,
            text: 'Private section',
            rel: [],
            hreflang: null,
            target: null,
            type: null,
            linkKind: 'anchor',
            isInternal: true,
          },
        ],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: targetUrl,
      finalUrl: targetUrl,
      redirectChain: [],
      parsed: {
        sourceUrl: targetUrl,
        canonical: null,
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const robotsByOrigin = {
      'https://example.com': {
        url: 'https://example.com/robots.txt',
        finalUrl: 'https://example.com/robots.txt',
        httpStatus: 200,
        status: 'available' as const,
        parsed: {
          groups: [
            {
              userAgents: ['*'],
              rules: [{ type: 'disallow' as const, path: '/private/', line: 2 }],
            },
          ],
          sitemaps: [],
        },
        sitemapUrls: [],
        failureReason: null,
      },
    };

    const blocked = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
      robotsByOrigin,
    });
    const finding = blocked.find(
      (item) => item.check === 'seo_relationship_internal_link_target_robots_blocked',
    );
    expect(finding?.evidence).toMatchObject({
      rootCauseId: 'robots:blocked:https://example.com/private/section',
      robotsMatchedRule: 'Disallow: /private/',
      relationshipRole: 'consequence',
      linkText: 'Private section',
    });

    const unknown = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });
    expect(
      unknown.some((item) => item.check === 'seo_relationship_internal_link_target_robots_blocked'),
    ).toBe(false);
  });

  it('recognizes noindex directives separated by whitespace and bot prefixes', () => {
    const targetUrl = 'https://example.com/target';
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: targetUrl,
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    for (const directive of [
      'index, noindex',
      'index; noindex',
      'googlebot: noindex',
      'googlebot:noindex',
      'none',
    ]) {
      const target = crawledPage({
        requestedUrl: targetUrl,
        finalUrl: targetUrl,
        redirectChain: [],
        parsed: {
          sourceUrl: targetUrl,
          canonical: null,
          metaRobots: directive,
          hreflang: [],
        } as unknown as CrawledPageResult['parsed'],
      });
      const result = analyzeSeoRelationshipDependencies({
        startUrl: 'https://example.com/',
        pages: [source, target],
        sitemapEntries: [],
      });
      expect(
        result.some((item) => item.check === 'seo_relationship_canonical_noindex'),
        directive,
      ).toBe(true);
    }
    const headerTarget = crawledPage({
      requestedUrl: targetUrl,
      finalUrl: targetUrl,
      redirectChain: [],
      parsed: {
        sourceUrl: targetUrl,
        canonical: null,
        metaRobots: null,
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
      xRobotsTag: 'googlebot: noindex, otherbot: index',
    });
    const headerResult = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, headerTarget],
      sitemapEntries: [],
    });
    expect(headerResult.some((item) => item.check === 'seo_relationship_canonical_noindex')).toBe(
      true,
    );
  });

  it('does not report noindex when directives only allow indexing', () => {
    const targetUrl = 'https://example.com/target';
    const source = crawledPage({
      requestedUrl: 'https://example.com/source',
      finalUrl: 'https://example.com/source',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/source',
        canonical: targetUrl,
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: targetUrl,
      finalUrl: targetUrl,
      redirectChain: [],
      parsed: {
        sourceUrl: targetUrl,
        canonical: null,
        metaRobots: 'index, follow',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
      xRobotsTag: 'googlebot: index, follow',
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });
    expect(result.some((item) => item.check === 'seo_relationship_canonical_noindex')).toBe(false);
  });

  it('detects missing hreflang reciprocity only when the counterpart page is observed', () => {
    const source = crawledPage({
      requestedUrl: 'https://example.com/uk/page',
      finalUrl: 'https://example.com/uk/page',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/uk/page',
        canonical: null,
        htmlLang: 'uk',
        hreflang: [
          {
            lang: 'en',
            href: 'https://example.com/en/page',
            resolvedUrl: 'https://example.com/en/page',
          },
        ],
        semanticStructure: { metadataTraversalTruncated: false },
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: 'https://example.com/en/page',
      finalUrl: 'https://example.com/en/page',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/en/page',
        canonical: null,
        htmlLang: 'en',
        hreflang: [
          {
            lang: 'en',
            href: 'https://example.com/en/page',
            resolvedUrl: 'https://example.com/en/page',
          },
        ],
        semanticStructure: { metadataTraversalTruncated: false },
      } as unknown as CrawledPageResult['parsed'],
    });
    const observed = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });
    expect(observed.some((item) => item.check === 'seo_relationship_hreflang_reciprocity')).toBe(
      true,
    );
    const unobserved = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source],
      sitemapEntries: [],
    });
    expect(unobserved.some((item) => item.check === 'seo_relationship_hreflang_reciprocity')).toBe(
      false,
    );
  });

  it('explains when the reciprocal hreflang declares the source language with a different URL', () => {
    const sourceUrl = 'https://example.com/uk/page';
    const targetUrl = 'https://example.com/ru/page';
    const incorrectUrl = 'https://example.com/ua/page';
    const source = crawledPage({
      requestedUrl: sourceUrl,
      finalUrl: sourceUrl,
      redirectChain: [],
      parsed: {
        sourceUrl,
        canonical: null,
        htmlLang: 'uk',
        hreflang: [{ lang: 'ru-ua', href: targetUrl, resolvedUrl: targetUrl }],
        semanticStructure: { metadataTraversalTruncated: false },
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: targetUrl,
      finalUrl: targetUrl,
      redirectChain: [],
      parsed: {
        sourceUrl: targetUrl,
        canonical: null,
        htmlLang: 'ru',
        hreflang: [
          { lang: 'ru-ua', href: targetUrl, resolvedUrl: targetUrl },
          { lang: 'uk-ua', href: incorrectUrl, resolvedUrl: incorrectUrl },
        ],
        semanticStructure: { metadataTraversalTruncated: false },
      } as unknown as CrawledPageResult['parsed'],
    });

    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });
    const finding = result.find((item) => item.check === 'seo_relationship_hreflang_reciprocity');

    expect(finding).toMatchObject({
      message: expect.stringContaining(incorrectUrl),
      recommendation: expect.stringContaining(sourceUrl),
      evidence: {
        issueType: 'hreflang_reciprocity_url_mismatch',
        sourceUrl,
        targetUrl,
        expectedSourceUrl: sourceUrl,
        expectedSourceLanguage: 'uk',
        actualReverseDeclarations: [
          expect.objectContaining({
            lang: 'uk-ua',
            href: incorrectUrl,
            resolvedUrl: incorrectUrl,
          }),
        ],
      },
    });
  });
  it('accepts hreflang reciprocity through an observed redirect alias', () => {
    const source = crawledPage({
      requestedUrl: 'https://example.com/uk/page/',
      finalUrl: 'https://example.com/uk/page',
      redirectChain: [
        { from: 'https://example.com/uk/page/', to: 'https://example.com/uk/page', status: 308 },
      ],
      parsed: {
        sourceUrl: 'https://example.com/uk/page',
        canonical: null,
        htmlLang: 'uk',
        hreflang: [
          {
            lang: 'en',
            href: 'https://example.com/en/page',
            resolvedUrl: 'https://example.com/en/page',
          },
        ],
        semanticStructure: { metadataTraversalTruncated: false },
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: 'https://example.com/en/page',
      finalUrl: 'https://example.com/en/page',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/en/page',
        canonical: null,
        htmlLang: 'en',
        hreflang: [
          {
            lang: 'uk',
            href: 'https://example.com/uk/page/',
            resolvedUrl: 'https://example.com/uk/page/',
          },
        ],
        semanticStructure: { metadataTraversalTruncated: false },
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });
    expect(result.some((item) => item.check === 'seo_relationship_hreflang_reciprocity')).toBe(
      false,
    );
  });

  it('marks hreflang reciprocity as insufficient data when target metadata traversal was truncated', () => {
    const source = crawledPage({
      requestedUrl: 'https://example.com/uk/page',
      finalUrl: 'https://example.com/uk/page',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/uk/page',
        canonical: null,
        hreflang: [
          {
            lang: 'en',
            href: 'https://example.com/en/page',
            resolvedUrl: 'https://example.com/en/page',
          },
        ],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: 'https://example.com/en/page',
      finalUrl: 'https://example.com/en/page',
      redirectChain: [],
      parsed: {
        sourceUrl: 'https://example.com/en/page',
        canonical: null,
        hreflang: [],
        semanticStructure: { metadataTraversalTruncated: true },
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });
    const finding = result.find((item) => item.check === 'seo_relationship_hreflang_reciprocity');
    expect(finding?.status).toBe('insufficient_data');
    expect(finding?.evidence).toMatchObject({
      confidence: 'unknown',
      issueType: 'hreflang_reciprocity_unverified',
    });
  });

  it('links hreflang targets to shared noindex and robots-blocking causes', () => {
    const sourceUrl = 'https://example.com/uk/page';
    const targetUrl = 'https://example.com/en/page';
    const source = crawledPage({
      requestedUrl: sourceUrl,
      finalUrl: sourceUrl,
      redirectChain: [],
      parsed: {
        sourceUrl,
        canonical: null,
        hreflang: [{ lang: 'en', href: targetUrl, resolvedUrl: targetUrl }],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: targetUrl,
      finalUrl: targetUrl,
      redirectChain: [],
      parsed: {
        sourceUrl: targetUrl,
        canonical: null,
        metaRobots: 'noindex,follow',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
      xRobotsTag: null,
    });
    const robotsByOrigin = {
      'https://example.com': {
        url: 'https://example.com/robots.txt',
        finalUrl: 'https://example.com/robots.txt',
        httpStatus: 200,
        status: 'available' as const,
        parsed: {
          groups: [
            { userAgents: ['*'], rules: [{ type: 'disallow' as const, path: '/en/', line: 2 }] },
          ],
          sitemaps: [],
        },
        sitemapUrls: [],
        failureReason: null,
      },
    };

    const blocked = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
      robotsByOrigin,
    });
    const noindex = blocked.find(
      (item) => item.check === 'seo_relationship_hreflang_target_noindex',
    );
    const robots = blocked.find(
      (item) => item.check === 'seo_relationship_hreflang_target_robots_blocked',
    );

    expect(noindex?.evidence).toMatchObject({
      issueType: 'hreflang_target_noindex',
      rootCauseId: 'indexability:noindex:https://example.com/en/page',
      relationshipRole: 'consequence',
      noindexSources: ['meta robots'],
    });
    expect(robots?.evidence).toMatchObject({
      issueType: 'hreflang_target_robots_blocked',
      rootCauseId: 'robots:blocked:https://example.com/en/page',
      relationshipRole: 'consequence',
      robotsMatchedRule: 'Disallow: /en/',
    });

    const unknownRobots = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [],
    });
    expect(
      unknownRobots.some(
        (item) => item.check === 'seo_relationship_hreflang_target_robots_blocked',
      ),
    ).toBe(false);
  });

  it('does not require x-default in the sitemap or compare it as a sitemap alternate', () => {
    const sourceUrl = 'https://example.com/uk/page';
    const source = crawledPage({
      requestedUrl: sourceUrl,
      finalUrl: sourceUrl,
      redirectChain: [],
      parsed: {
        sourceUrl,
        canonical: sourceUrl,
        hreflang: [
          { lang: 'uk', href: sourceUrl, resolvedUrl: sourceUrl },
          {
            lang: 'en',
            href: 'https://example.com/en/page',
            resolvedUrl: 'https://example.com/en/page',
          },
          {
            lang: 'x-default',
            href: 'https://example.com/language-selector',
            resolvedUrl: 'https://example.com/language-selector',
          },
        ],
        semanticStructure: { metadataTraversalTruncated: false },
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source],
      sitemapEntries: [
        {
          loc: sourceUrl,
          sourceSitemap: 'https://example.com/sitemap.xml',
          alternates: [
            { lang: 'uk', href: sourceUrl },
            { lang: 'en', href: 'https://example.com/en/page' },
          ],
        },
      ],
      sitemapInventoryComplete: true,
    });
    expect(result.some((item) => item.check === 'seo_relationship_sitemap_hreflang_mismatch')).toBe(
      false,
    );
  });

  it('does not require an x-default sitemap alternate target to have its own sitemap loc', () => {
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [],
      sitemapEntries: [
        {
          loc: 'https://example.com/uk/page',
          sourceSitemap: 'https://example.com/sitemap.xml',
          alternates: [{ lang: 'x-default', href: 'https://example.com/language-selector' }],
        },
      ],
      sitemapInventoryComplete: true,
    });
    expect(
      result.some((item) => item.check === 'seo_relationship_sitemap_hreflang_target_missing'),
    ).toBe(false);
  });

  it('compares sitemap hreflang alternates with the matching HTML declarations', () => {
    const sourceUrl = 'https://example.com/uk/page';
    const source = crawledPage({
      requestedUrl: sourceUrl,
      finalUrl: sourceUrl,
      redirectChain: [],
      parsed: {
        sourceUrl,
        canonical: null,
        hreflang: [
          { lang: 'uk', href: sourceUrl, resolvedUrl: sourceUrl },
          {
            lang: 'en',
            href: 'https://example.com/en/page',
            resolvedUrl: 'https://example.com/en/page',
          },
        ],
        semanticStructure: { metadataTraversalTruncated: false },
      } as unknown as CrawledPageResult['parsed'],
    });
    const sitemapEntry = {
      loc: sourceUrl,
      sourceSitemap: 'https://example.com/sitemap.xml',
      alternates: [
        { lang: 'uk', href: sourceUrl },
        { lang: 'en', href: 'https://example.com/en/old-page' },
      ],
    };
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source],
      sitemapEntries: [sitemapEntry],
      sitemapInventoryComplete: true,
    });
    const finding = result.find(
      (item) => item.check === 'seo_relationship_sitemap_hreflang_mismatch',
    );
    expect(finding?.status).toBe('failed');
    expect(finding?.evidence).toMatchObject({
      issueType: 'sitemap_hreflang_html_mismatch',
      relationshipRole: 'cause',
      missingFromSitemap: [{ lang: 'en', href: 'https://example.com/en/page' }],
      missingFromHtml: [{ lang: 'en', href: 'https://example.com/en/old-page' }],
    });
  });

  it('does not flag HTML hreflang when the sitemap has no alternate entries', () => {
    const sourceUrl = 'https://example.com/uk/page';
    const source = crawledPage({
      requestedUrl: sourceUrl,
      finalUrl: sourceUrl,
      redirectChain: [],
      parsed: {
        sourceUrl,
        canonical: sourceUrl,
        hreflang: [
          { lang: 'uk', href: sourceUrl, resolvedUrl: sourceUrl },
          {
            lang: 'en',
            href: 'https://example.com/en/page',
            resolvedUrl: 'https://example.com/en/page',
          },
        ],
        semanticStructure: { metadataTraversalTruncated: false },
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source],
      sitemapEntries: [
        {
          loc: sourceUrl,
          sourceSitemap: 'https://example.com/sitemap.xml',
          alternates: [],
        },
      ],
      sitemapInventoryComplete: true,
    });
    expect(result.some((item) => item.check === 'seo_relationship_sitemap_hreflang_mismatch')).toBe(
      false,
    );
  });

  it('requires same-site sitemap hreflang alternates to have their own sitemap loc', () => {
    const sourceUrl = 'https://example.com/uk/page';
    const targetUrl = 'https://example.com/en/page';
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [],
      sitemapEntries: [
        {
          loc: sourceUrl,
          sourceSitemap: 'https://example.com/sitemap.xml',
          alternates: [{ lang: 'en', href: targetUrl }],
        },
      ],
      sitemapInventoryComplete: true,
    });
    const finding = result.find(
      (item) => item.check === 'seo_relationship_sitemap_hreflang_target_missing',
    );
    expect(finding?.status).toBe('failed');
    expect(finding?.evidence).toMatchObject({
      issueType: 'sitemap_hreflang_target_missing',
      relationshipRole: 'cause',
      hreflangLanguage: 'en',
      hreflangUrl: targetUrl,
      targetSitemapUrl: null,
      sitemapInventoryComplete: true,
    });
  });

  it('keeps missing sitemap hreflang targets uncertain for incomplete inventories', () => {
    const sourceUrl = 'https://example.com/uk/page';
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [],
      sitemapEntries: [
        {
          loc: sourceUrl,
          sourceSitemap: 'https://example.com/sitemap.xml',
          alternates: [{ lang: 'en', href: 'https://example.com/en/page' }],
        },
      ],
      sitemapInventoryComplete: false,
    });
    const finding = result.find(
      (item) => item.check === 'seo_relationship_sitemap_hreflang_target_missing',
    );
    expect(finding?.status).toBe('insufficient_data');
    expect(finding?.evidence).toMatchObject({
      issueType: 'sitemap_hreflang_target_unverified',
      relationshipRole: 'uncertain',
      sitemapInventoryComplete: false,
    });
  });

  it('checks sitemap hreflang targets against their observed canonical identity', () => {
    const sourceUrl = 'https://example.com/uk/page';
    const targetUrl = 'https://example.com/en/page';
    const source = crawledPage({
      requestedUrl: sourceUrl,
      finalUrl: sourceUrl,
      redirectChain: [],
      parsed: {
        sourceUrl,
        canonical: sourceUrl,
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const target = crawledPage({
      requestedUrl: targetUrl,
      finalUrl: targetUrl,
      redirectChain: [],
      parsed: {
        sourceUrl: targetUrl,
        canonical: 'https://example.com/uk/page',
        hreflang: [],
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source, target],
      sitemapEntries: [
        {
          loc: sourceUrl,
          sourceSitemap: 'https://example.com/sitemap.xml',
          alternates: [{ lang: 'en', href: targetUrl }],
        },
        { loc: targetUrl, sourceSitemap: 'https://example.com/sitemap.xml', alternates: [] },
      ],
      sitemapInventoryComplete: true,
    });
    const finding = result.find(
      (item) => item.check === 'seo_relationship_sitemap_hreflang_canonical_mismatch',
    );
    expect(finding?.status).toBe('failed');
    expect(finding?.evidence).toMatchObject({
      issueType: 'sitemap_hreflang_target_canonical_mismatch',
      hreflangLanguage: 'en',
      hreflangUrl: targetUrl,
      targetCanonical: sourceUrl,
      targetSitemapUrl: targetUrl,
    });
  });

  it('does not require cross-domain hreflang alternates in the local sitemap', () => {
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [],
      sitemapEntries: [
        {
          loc: 'https://example.com/page',
          sourceSitemap: 'https://example.com/sitemap.xml',
          alternates: [{ lang: 'fr', href: 'https://example.fr/page' }],
        },
      ],
      sitemapInventoryComplete: true,
    });
    expect(
      result.some((item) => item.check === 'seo_relationship_sitemap_hreflang_target_missing'),
    ).toBe(false);
  });

  it('does not confirm sitemap and HTML hreflang differences from incomplete inventory', () => {
    const sourceUrl = 'https://example.com/uk/page';
    const source = crawledPage({
      requestedUrl: sourceUrl,
      finalUrl: sourceUrl,
      redirectChain: [],
      parsed: {
        sourceUrl,
        canonical: null,
        hreflang: [
          {
            lang: 'en',
            href: 'https://example.com/en/page',
            resolvedUrl: 'https://example.com/en/page',
          },
        ],
        semanticStructure: { metadataTraversalTruncated: false },
      } as unknown as CrawledPageResult['parsed'],
    });
    const result = analyzeSeoRelationshipDependencies({
      startUrl: 'https://example.com/',
      pages: [source],
      sitemapEntries: [
        {
          loc: sourceUrl,
          sourceSitemap: 'https://example.com/sitemap.xml',
          alternates: [{ lang: 'uk', href: sourceUrl }],
        },
      ],
      sitemapInventoryComplete: false,
    });
    const finding = result.find(
      (item) => item.check === 'seo_relationship_sitemap_hreflang_mismatch',
    );
    expect(finding?.status).toBe('insufficient_data');
    expect(finding?.evidence).toMatchObject({
      issueType: 'sitemap_hreflang_html_unverified',
      relationshipRole: 'uncertain',
      sitemapInventoryComplete: false,
    });
  });
});
