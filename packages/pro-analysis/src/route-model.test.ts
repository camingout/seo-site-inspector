import { describe, expect, it } from 'vitest';
import { buildProRouteModel, deriveUrlHierarchyCandidates } from './route-model.js';

describe('deriveUrlHierarchyCandidates', () => {
  it('walks path ancestors from the nearest parent to the homepage', () => {
    expect(deriveUrlHierarchyCandidates(
      'https://quadparts.com.ua/aksesuary/kofry/kofr-ax75.html',
    )).toEqual([
      'https://quadparts.com.ua/aksesuary/kofry',
      'https://quadparts.com.ua/aksesuary',
      'https://quadparts.com.ua/',
    ]);
  });

  it('does not interpret query parameters as directory hierarchy', () => {
    expect(deriveUrlHierarchyCandidates(
      'https://quadparts.com.ua/index.php?route=product/product&product_id=50',
    )).toEqual(['https://quadparts.com.ua/']);
  });

  it('returns no ancestors for the homepage', () => {
    expect(deriveUrlHierarchyCandidates('https://example.com/')).toEqual([]);
  });
});

describe('buildProRouteModel', () => {
  it('keeps breadcrumb route primary and URL hierarchy as independent corroborating evidence', () => {
    const model = buildProRouteModel({
      terminalUrl: 'https://quadparts.com.ua/aksesuary/kofry/kofr-ax75.html',
      terminalPage: {
        sourceUrl: 'https://quadparts.com.ua/aksesuary/kofry/kofr-ax75.html',
        breadcrumbs: [
          { targetUrl: 'https://quadparts.com.ua/', position: 0, label: 'Головна', source: 'microdata' },
          { targetUrl: 'https://quadparts.com.ua/aksesuary', position: 1, label: 'Аксесуари', source: 'microdata' },
          { targetUrl: 'https://quadparts.com.ua/aksesuary/kofry', position: 2, label: 'Кофри', source: 'microdata' },
          { targetUrl: 'https://quadparts.com.ua/aksesuary/kofry/kofr-ax75.html', position: 3, label: 'Товар', source: 'microdata' },
        ],
        hreflang: [
          { lang: 'en', resolvedUrl: 'https://quadparts.com.ua/en/accessories/cases/ax75.html' },
        ],
      },
    });

    expect(model.requestedTerminalUrl).toBe('https://quadparts.com.ua/aksesuary/kofry/kofr-ax75.html');
    expect(model.breadcrumbStatus).toBe('found');
    expect(model.declaredRoute.map((item) => item.url)).toEqual([
      'https://quadparts.com.ua/',
      'https://quadparts.com.ua/aksesuary/',
      'https://quadparts.com.ua/aksesuary/kofry/',
    ]);
    const category = model.candidates.find((item) => item.url === 'https://quadparts.com.ua/aksesuary/kofry');
    expect(category?.evidence.map((item) => item.source)).toEqual(['breadcrumb', 'url_path']);
    expect(model.terminalLanguageAlternates).toEqual([
      { lang: 'en', url: 'https://quadparts.com.ua/en/accessories/cases/ax75.html' },
    ]);
    expect(model.candidates.find((item) => item.relation === 'language_alternate')?.evidence[0]?.source)
      .toBe('hreflang');
  });

  it('does not invent a declared route when breadcrumbs are absent', () => {
    const model = buildProRouteModel({
      terminalUrl: 'https://example.com/catalog/category/product',
      terminalPage: {
        sourceUrl: 'https://example.com/catalog/category/product',
        breadcrumbs: [],
      },
    });

    expect(model.breadcrumbStatus).toBe('not_found');
    expect(model.declaredRoute).toEqual([]);
    expect(model.urlHierarchyCandidates).toEqual([
      'https://example.com/catalog/category/',
      'https://example.com/catalog/',
      'https://example.com/',
    ]);
    expect(model.candidates.every((item) =>
      item.evidence.every((evidence) =>
        evidence.source === 'url_path' && evidence.verification === 'candidate',
      ),
    )).toBe(true);
  });

  it('ignores out-of-scope breadcrumb and hreflang targets', () => {
    const model = buildProRouteModel({
      terminalUrl: 'https://www.example.com/product/item',
      terminalPage: {
        sourceUrl: 'https://www.example.com/product/item',
        breadcrumbs: [
          { targetUrl: 'https://evil.example.net/', position: 1, label: 'External' },
          { targetUrl: 'https://example.com/category/', position: 2, label: 'Category' },
        ],
        hreflang: [
          { lang: 'fr', resolvedUrl: 'https://other.example.net/fr/item' },
        ],
      },
    });

    expect(model.declaredRoute.map((item) => item.url)).toEqual(['https://example.com/category/']);
    expect(model.terminalLanguageAlternates).toEqual([]);
  });
});
