import { describe, expect, it } from 'vitest';
import { parseHtmlPage } from './html-parser.js';

const quadpartsProductUrl =
  'https://quadparts.com.ua/aksesuary/kofry/kofr-ax75-r75-dlya-can-am-cfmoto-polaris-yamaha-tgb-linhai';

const quadpartsBreadcrumbHtml = `
<ul class="breadcrumb" itemscope="" itemtype="http://schema.org/BreadcrumbList">
  <li class="tab_mob_grandchild"><a href="https://quadparts.com.ua" class="current-link">Головна</a></li>
  <li class="tab_mob_grandchild" itemprop="itemListElement" itemscope="" itemtype="http://schema.org/ListItem">
    <a href="https://quadparts.com.ua/aksesuary" itemprop="item" itemscope="" itemtype="https://schema.org/Thing" itemid="https://quadparts.com.ua/aksesuary" title="Аксесуари">
      <span itemprop="name">Аксесуари</span>
    </a>
    <meta itemprop="position" content="1">
  </li>
  <li class="tab_mob_grandchild" itemprop="itemListElement" itemscope="" itemtype="http://schema.org/ListItem">
    <a href="https://quadparts.com.ua/aksesuary/kofry" itemprop="item" itemscope="" itemtype="https://schema.org/Thing" itemid="https://quadparts.com.ua/aksesuary/kofry" title="Кофри">
      <span itemprop="name">Кофри</span>
    </a>
    <meta itemprop="position" content="2">
  </li>
  <li class="tab_mob_grandchild" itemprop="itemListElement" itemscope="" itemtype="https://schema.org/ListItem">
    <span itemprop="item" itemscope="" itemtype="https://schema.org/Thing" itemid="${quadpartsProductUrl}" title="Кофр AX75 R75">
      <span itemprop="name">Кофр AX75 R75</span>
    </span>
    <meta itemprop="position" content="3">
  </li>
</ul>`;

describe('Pro DOM breadcrumb extraction', () => {
  it('extracts the exact OpenCart-style Microdata chain, including a non-link current item', () => {
    const parsed = parseHtmlPage(
      `<html><body>${quadpartsBreadcrumbHtml}<main><h1>Кофр AX75 R75</h1></main></body></html>`,
      quadpartsProductUrl,
      { includeDomBreadcrumbs: true },
    );

    expect(parsed.jsonLd).toHaveLength(0);
    expect(parsed.structuredDataRelationships.filter((item) => item.kind === 'breadcrumb')).toEqual([
      expect.objectContaining({
        targetUrl: 'https://quadparts.com.ua/',
        label: 'Головна',
        position: 1,
        source: 'microdata',
      }),
      expect.objectContaining({
        targetUrl: 'https://quadparts.com.ua/aksesuary',
        label: 'Аксесуари',
        position: 1,
        source: 'microdata',
      }),
      expect.objectContaining({
        targetUrl: 'https://quadparts.com.ua/aksesuary/kofry',
        label: 'Кофри',
        position: 2,
        source: 'microdata',
      }),
    ]);
  });

  it('extracts RDFa BreadcrumbList relationships', () => {
    const parsed = parseHtmlPage(
      `<html><body>
        <nav typeof="https://schema.org/BreadcrumbList">
          <ol>
            <li property="itemListElement" typeof="https://schema.org/ListItem">
              <a property="item" resource="/category/" href="/category/">
                <span property="name">Category</span>
              </a>
              <meta property="position" content="1">
            </li>
          </ol>
        </nav>
      </body></html>`,
      'https://example.com/product',
      { includeDomBreadcrumbs: true },
    );

    expect(parsed.structuredDataRelationships).toEqual([
      expect.objectContaining({
        kind: 'breadcrumb',
        targetUrl: 'https://example.com/category/',
        label: 'Category',
        source: 'rdfa',
      }),
    ]);
  });

  it('supports clearly labelled HTML navigation without structured markup', () => {
    const parsed = parseHtmlPage(
      `<html><body>
        <nav aria-label="Breadcrumb">
          <ol><li><a href="/">Home</a></li><li><a href="/category">Category</a></li><li>Product</li></ol>
        </nav>
      </body></html>`,
      'https://example.com/category/product',
      { includeDomBreadcrumbs: true },
    );

    expect(parsed.structuredDataRelationships.filter((item) => item.kind === 'breadcrumb').map((item) => item.targetUrl))
      .toEqual(['https://example.com/', 'https://example.com/category']);
  });

  it('does not run the DOM breadcrumb scan unless explicitly enabled', () => {
    const parsed = parseHtmlPage(
      `<html><body><ul class="breadcrumb"><li><a href="/">Home</a></li><li>Product</li></ul></body></html>`,
      'https://example.com/product',
    );

    expect(parsed.structuredDataRelationships.filter((item) => item.kind === 'breadcrumb')).toEqual([]);
  });
});
