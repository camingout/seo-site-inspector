import { describe, expect, it } from 'vitest';
import { extractStructuredDataRelationships } from './structured-data-relationships.js';

describe('extractStructuredDataRelationships', () => {
  it('extracts ItemList item URLs and preserves position and item type', () => {
    const result = extractStructuredDataRelationships([{
      valid: true,
      parsed: {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, item: { '@type': 'Product', name: 'Helmet', url: '/shop/helmet' } },
          { '@type': 'ListItem', position: 2, url: '/shop/jacket', item: { '@type': 'Product', name: 'Jacket' } },
        ],
      },
    }], 'https://example.com/category/');

    expect(result).toEqual([
      expect.objectContaining({ kind: 'item_list', targetUrl: 'https://example.com/shop/helmet', position: 1, itemType: 'product', label: 'Helmet', confidence: 0.92 }),
      expect.objectContaining({ kind: 'item_list', targetUrl: 'https://example.com/shop/jacket', position: 2, itemType: 'product', label: 'Jacket' }),
    ]);
  });

  it('extracts breadcrumb ancestors and resolves @graph references', () => {
    const result = extractStructuredDataRelationships([{
      valid: true,
      parsed: {
        '@context': 'https://schema.org',
        '@graph': [
          { '@id': '#category', '@type': 'WebPage', url: '/category', name: 'Category' },
          { '@id': '#home', '@type': 'WebPage', url: '/', name: 'Home' },
          {
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, item: { '@id': '#home' } },
              { '@type': 'ListItem', position: 2, item: { '@id': '#category' } },
            ],
          },
        ],
      },
    }], 'https://example.com/product/');

    expect(result.map((item) => item.targetUrl)).toEqual([
      'https://example.com/',
      'https://example.com/category',
    ]);
    expect(result.every((item) => item.kind === 'breadcrumb')).toBe(true);
  });

  it('extracts only ancestors from a Home → Category → current Product breadcrumb chain', () => {
    const result = extractStructuredDataRelationships([{
      valid: true,
      parsed: {
        '@context': 'https://schema.org',
        '@graph': [
          { '@id': '#home', '@type': 'WebPage', url: '/', name: 'Home' },
          { '@id': '#category', '@type': 'CollectionPage', url: '/helmets', name: 'Helmets' },
          { '@id': '#product', '@type': 'Product', url: '/helmets/touring-helmet', name: 'Touring helmet' },
          {
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, item: { '@id': '#home' } },
              { '@type': 'ListItem', position: 2, item: { '@id': '#category' } },
              { '@type': 'ListItem', position: 3, item: { '@id': '#product' } },
            ],
          },
        ],
      },
    }], 'https://example.com/helmets/touring-helmet');

    expect(result.map(({ targetUrl, position, label }) => ({ targetUrl, position, label }))).toEqual([
      { targetUrl: 'https://example.com/', position: 1, label: 'Home' },
      { targetUrl: 'https://example.com/helmets', position: 2, label: 'Helmets' },
    ]);
    expect(result.every((item) => item.kind === 'breadcrumb')).toBe(true);
  });

  it('resolves relative URLs, removes fragments, deduplicates targets and ignores non-web URLs', () => {
    const result = extractStructuredDataRelationships([{
      valid: true,
      parsed: {
        '@type': 'ItemList',
        itemListElement: [
          { '@type': 'ListItem', url: '../../product#details' },
          { '@type': 'ListItem', url: 'https://example.com/product' },
          { '@type': 'ListItem', url: 'mailto:shop@example.com' },
          { '@type': 'ListItem', url: 'javascript:void(0)' },
          { '@type': 'ListItem', url: 'https://external.test/product' },
        ],
      },
    }], 'https://example.com/category/list/');

    expect(result.map((item) => item.targetUrl)).toEqual([
      'https://example.com/product',
      'https://external.test/product',
    ]);
  });

  it('supports string item URLs and resolves graph nodes declared after their references', () => {
    const result = extractStructuredDataRelationships([{
      valid: true,
      parsed: {
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'ItemList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, item: 'https://example.com/product/string' },
              { '@type': 'ListItem', position: 2, item: { '@id': '#product' } },
            ],
          },
          { '@id': '#product', '@type': 'Product', name: 'Graph product', url: '/product/graph' },
        ],
      },
    }], 'https://example.com/category/');

    expect(result).toEqual([
      expect.objectContaining({
        kind: 'item_list',
        targetUrl: 'https://example.com/product/string',
        position: 1,
        itemType: null,
      }),
      expect.objectContaining({
        kind: 'item_list',
        targetUrl: 'https://example.com/product/graph',
        position: 2,
        itemType: 'product',
        label: 'Graph product',
      }),
    ]);
  });

  it('does not rediscover the current page when query parameters are reordered or a fragment is present', () => {
    const result = extractStructuredDataRelationships([{
      valid: true,
      parsed: {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, item: 'https://example.com/category?b=2&a=1#top' },
        ],
      },
    }], 'https://example.com/category?a=1&b=2');

    expect(result).toEqual([]);
  });

  it('ignores invalid JSON-LD and does not emit the source page as its own target', () => {
    const result = extractStructuredDataRelationships([
      { valid: false, parsed: null },
      { valid: true, parsed: { '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', url: 'https://example.com/current' }] } },
    ], 'https://example.com/current');

    expect(result).toEqual([]);
  });
});
