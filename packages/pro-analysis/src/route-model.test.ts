import { describe, expect, it } from 'vitest';
import { buildProRouteModel, deriveUrlHierarchyCandidates, toProPageFacts } from './route-model.js';
import { parseHtmlPage } from '@seo-inspector/crawler';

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
      'https://quadparts.com.ua/aksesuary',
      'https://quadparts.com.ua/aksesuary/kofry',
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
      'https://example.com/catalog/category',
      'https://example.com/catalog',
      'https://example.com/',
    ]);
    expect(model.candidates.every((item) =>
      item.evidence.every((evidence) =>
        evidence.source === 'url_path' && evidence.verification === 'candidate',
      ),
    )).toBe(true);
  });

  it('ignores external breadcrumb targets but preserves declared cross-domain hreflang', () => {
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
    expect(model.terminalLanguageAlternates).toEqual([
      { lang: 'fr', url: 'https://other.example.net/fr/item' },
    ]);
  });

  it('accepts an explicitly declared cross-domain hreflang target as a language branch', () => {
    const model = buildProRouteModel({
      terminalUrl: 'https://example.com/product/item',
      terminalPage: {
        sourceUrl: 'https://example.com/product/item',
        hreflang: [
          { lang: 'de', resolvedUrl: 'https://example.de/produkt/artikel' },
        ],
      },
    });

    expect(model.terminalLanguageAlternates).toEqual([
      { lang: 'de', url: 'https://example.de/produkt/artikel' },
    ]);
    expect(model.candidates).toContainEqual(expect.objectContaining({
      relation: 'language_alternate',
      url: 'https://example.de/produkt/artikel',
    }));
  });
});

describe('toProPageFacts', () => {
  it('passes Microdata breadcrumbs and hreflang into the Pro model', () => {
    const terminalUrl = 'https://example.com/catalog/category/product';
    const page = parseHtmlPage(
      `<html lang="uk"><head>
        <link rel="alternate" hreflang="en" href="/en/catalog/category/product">
      </head><body>
        <ul class="breadcrumb" itemscope itemtype="https://schema.org/BreadcrumbList">
          <li><a href="/">Головна</a></li>
          <li itemprop="itemListElement" itemscope itemtype="https://schema.org/ListItem">
            <a itemprop="item" itemid="/catalog" href="/catalog"><span itemprop="name">Каталог</span></a>
            <meta itemprop="position" content="1">
          </li>
          <li itemprop="itemListElement" itemscope itemtype="https://schema.org/ListItem">
            <a itemprop="item" itemid="/catalog/category" href="/catalog/category"><span itemprop="name">Категорія</span></a>
            <meta itemprop="position" content="2">
          </li>
          <li itemprop="itemListElement" itemscope itemtype="https://schema.org/ListItem">
            <span itemprop="item" itemid="/catalog/category/product"><span itemprop="name">Товар</span></span>
            <meta itemprop="position" content="3">
          </li>
        </ul>
      </body></html>`,
      terminalUrl,
      { includeDomBreadcrumbs: true },
    );

    const model = buildProRouteModel({ terminalUrl, terminalPage: toProPageFacts(page) });
    expect(model.breadcrumbStatus).toBe('found');
    expect(model.declaredRoute.map((item) => item.url)).toEqual([
      'https://example.com/',
      'https://example.com/catalog',
      'https://example.com/catalog/category',
    ]);
    expect(model.terminalLanguageAlternates).toEqual([
      { lang: 'en', url: 'https://example.com/en/catalog/category/product' },
    ]);
  });

  it('rejects relationship URLs containing credentials', () => {
    const model = buildProRouteModel({
      terminalUrl: 'https://example.com/product/item',
      terminalPage: {
        sourceUrl: 'https://example.com/product/item',
        breadcrumbs: [
          { targetUrl: 'https://user:secret@example.com/category', position: 1, label: 'Category' },
        ],
        hreflang: [
          { lang: 'fr', resolvedUrl: 'https://user:secret@example.fr/produit' },
        ],
      },
    });

    expect(model.declaredRoute).toEqual([]);
    expect(model.terminalLanguageAlternates).toEqual([]);
  });
});
