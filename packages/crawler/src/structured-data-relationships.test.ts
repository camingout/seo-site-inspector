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

  it('ignores invalid JSON-LD and does not emit the source page as its own target', () => {
    const result = extractStructuredDataRelationships([
      { valid: false, parsed: null },
      { valid: true, parsed: { '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', url: 'https://example.com/current' }] } },
    ], 'https://example.com/current');

    expect(result).toEqual([]);
  });
});
