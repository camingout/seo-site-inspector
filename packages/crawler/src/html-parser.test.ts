import { describe, expect, it } from 'vitest';
import { parseHtmlPage } from './html-parser.js';

describe('parseHtmlPage', () => {
  it('does not infer a product detail template from CSS gallery and price classes', () => {
    const parsed = parseHtmlPage(
      '<html><body><main><div class="product-gallery"><img src="/item.jpg" alt="Item"></div>' +
        '<div class="product-price">1200 UAH</div><h1>Item name</h1></main></body></html>',
      'https://example.com/item',
    );

    expect(parsed.pageTemplateSignal.type).not.toBe('product');
    expect(parsed.pageTemplateSignal.evidence).not.toContain('Виявлено галерею зображень товару');
    expect(parsed.pageTemplateSignal.evidence).not.toContain('Виявлено ціновий блок товару');
  });

  it('does not treat generic gallery and price classes as product evidence', () => {
    const parsed = parseHtmlPage(
      '<html><body><main><article><h1>How to choose motorcycle equipment</h1>' +
        '<div class="gallery"><img src="/guide.jpg" alt="Guide"></div>' +
        '<div class="price">Consultation pricing</div></article></main></body></html>',
      'https://example.com/guides/equipment',
    );

    expect(parsed.pageTemplateSignal.type).toBe('article');
    expect(parsed.pageTemplateSignal.evidence).not.toContain('Виявлено галерею зображень товару');
    expect(parsed.pageTemplateSignal.evidence).not.toContain('Виявлено ціновий блок товару');
  });

  it('does not infer a product detail template from an ordinary content page', () => {
    const parsed = parseHtmlPage(
      '<html><body><main><article><h1>News</h1><p>Article body</p></article></main></body></html>',
      'https://example.com/news',
    );

    expect(parsed.pageTemplateSignal.type).toBe('article');
    expect(parsed.pageTemplateSignal.type).not.toBe('product');
  });
  it('extracts repeated priced product cards without relying on CSS classes or IDs', () => {
    const card = (slug: string, name: string, price: string) =>
      '<div><a href="/' + slug + '">' + name + '</a><p>Visible product description for ' + name + '</p>' +
      '<span>' + price + ' грн</span><a href="/' + slug + '">' + name + '</a></div>';
    const result = parseHtmlPage(
      '<html><body><main><h1>Сумки-чохли</h1><select><option>За замовчуванням</option></select>' +
      '<div>' + card('case-one', 'Сумка чохол 130 см', '4500.00') +
      card('case-two', 'Сумка чохол 90 см', '4500.00') +
      card('case-three', 'Сумка-чохол піксель', '4500.00') +
      '</div><p>Показано з 1 по 3 із 3 (1 сторінок)</p></main></body></html>',
      'https://example.com/gun-cases/',
    );
    expect(result.mainContent?.listingItems).toEqual([
      { name: 'Сумка чохол 130 см', url: 'https://example.com/case-one', priceText: '4500.00 грн' },
      { name: 'Сумка чохол 90 см', url: 'https://example.com/case-two', priceText: '4500.00 грн' },
      { name: 'Сумка-чохол піксель', url: 'https://example.com/case-three', priceText: '4500.00 грн' },
    ]);
    expect(result.mainContent?.hasListingControls).toBe(true);
    expect(result.pageTemplateSignal.type).toBe('product_listing');
    expect(result.pageTemplateSignal.evidence).toContain('Виявлено повторювані картки товарів');
  });

  it('does not treat product variant selectors and related cards as category controls', () => {
    const card = (slug: string, name: string) =>
      '<div><a href="/' + slug + '">' + name + '</a><span>4500 грн</span></div>';
    const result = parseHtmlPage(
      '<main><h1>One product</h1><select><option>Small</option><option>Medium</option><option>Large</option></select>' +
      '<div>' + card('related-one', 'Related product one') + card('related-two', 'Related product two') +
      card('related-three', 'Related product three') + '</div></main>',
      'https://example.com/product/one',
    );
    expect(result.mainContent?.hasListingControls).toBe(false);
    expect(result.mainContent?.listingItems).toEqual([]);
  });

  it('does not mistake generic editorial cards for a product listing', () => {
    const parsed = parseHtmlPage(
      '<html><body><main><article class="card"><h2>News one</h2></article>' +
        '<article class="card"><h2>News two</h2></article>' +
        '<div class="list-item">Editorial link</div><div class="list-item">Another link</div>' +
        '</main></body></html>',
      'https://example.com/news',
    );

    expect(parsed.pageTemplateSignal.type).toBe('article');
    expect(parsed.pageTemplateSignal.type).toBe('article');
    expect(parsed.pageTemplateSignal.evidence).not.toContain('Виявлено повторювані картки товарів');
  });

  it('uses image alt text as the text of an image-only anchor', () => {
    const parsed = parseHtmlPage(
      '<html><body><a href="/home"><img src="/logo.png" alt="Return to homepage"></a></body></html>',
      'https://example.com/',
    );

    expect(parsed.links.find((link) => link.linkKind === 'anchor')?.text).toBe('Return to homepage');
  });

  it('classifies apex and www links as internal, but not arbitrary subdomains', () => {
    const parsed = parseHtmlPage(
      '<html><body><a href="https://www.example.com/about">WWW</a><a href="https://blog.example.com/post">Blog</a></body></html>',
      'https://example.com/',
    );

    expect(parsed.links.filter((link) => link.linkKind === 'anchor').map((link) => link.isInternal))
      .toEqual([true, false]);
  });



  it('extracts accessible names for image-only and ARIA-labelled headings', () => {
    const result = parseHtmlPage(
      '<h1><img src="/logo.svg" alt="Motorcycle school"></h1>' +
        '<h2 aria-label="Our services"><span aria-hidden="true">+</span></h2>' +
        '<h3 id="heading-label">Training options</h3>' +
        '<h4 aria-labelledby="heading-label">Visible fallback</h4>',
      'https://example.com/',
    );

    expect(result.headings).toEqual([
      { level: 1, text: 'Motorcycle school' },
      { level: 2, text: 'Our services' },
      { level: 3, text: 'Training options' },
      { level: 4, text: 'Training options' },
    ]);
  });

  it('excludes aria-hidden descendants from heading text and image alternatives', () => {
    const result = parseHtmlPage(
      '<h1><span aria-hidden="true">Decorative label</span><span>Visible heading</span></h1>' +
        '<h2><img src="/hidden.svg" alt="Hidden label" aria-hidden="true"></h2>' +
        '<h3><span aria-hidden="true"><img src="/hidden.svg" alt="Hidden label"></span><img src="/visible.svg" alt="Visible image label"></h3>',
      'https://example.com/',
    );

    expect(result.headings).toEqual([
      { level: 1, text: 'Visible heading' },
      { level: 2, text: '' },
      { level: 3, text: 'Visible image label' },
    ]);
  });

  it('bounds image alternative traversal for headings with many descendants', () => {
    const html = '<h1>' + '<span></span>'.repeat(25_000) + '</h1>';
    const result = parseHtmlPage(html, 'https://example.com/');

    expect(result.headings[0]?.text).toBe('');
    expect(result.diagnostics.textExtractionTruncated).toBe(true);
  });

  it('resolves multiple aria-labelledby references for headings in token order', () => {
    const result = parseHtmlPage(
      '<span id="first-label">First</span><span id="second-label">Second</span>' +
        '<h1 aria-labelledby="first-label second-label"></h1>',
      'https://example.com/',
    );

    expect(result.headings[0]?.text).toBe('First Second');
  });

  it('does not use ambiguous duplicate IDs to name an ARIA-labelled heading', () => {
    const result = parseHtmlPage(
      '<span id="label">First label</span><span id="label">Second label</span>' +
        '<h1 aria-labelledby="label"></h1>',
      'https://example.com/',
    );

    expect(result.headings[0]?.text).toBe('');
    expect(result.diagnostics.duplicateH1).toBe(0);
  });

  it('extracts metadata, headings, canonical and document language', () => {
    const result = parseHtmlPage(
      '<!doctype html><html lang="uk"><head><title> Головна </title><meta name="description" content="Опис"><meta name="robots" content="index,follow"><link rel="canonical" href="/home"></head><body><h1>Привіт</h1><h2>Розділ</h2></body></html>',
      'https://example.com/',
    );

    expect(result.title).toBe('Головна');
    expect(result.metaDescription).toBe('Опис');
    expect(result.metaRobots).toBe('index,follow');
    expect(result.canonical).toBe('https://example.com/home');
    expect(result.htmlLang).toBe('uk');
    expect(result.headings).toEqual([
      { level: 1, text: 'Привіт' },
      { level: 2, text: 'Розділ' },
    ]);
  });

  it('resolves relative links against the first valid base URL and classifies internal links', () => {
    const result = parseHtmlPage(
      '<html><head><base href="https://cdn.example.com/assets/"></head><body><a href="../page?b=2"> Go <strong>there</strong> </a><a href="https://other.test/">External</a><a href="mailto:a@example.com">Email</a></body></html>',
      'https://example.com/start',
    );

    expect(result.baseUrl).toBe('https://cdn.example.com/assets/');
    expect(result.links.map((link) => [link.resolvedUrl, link.isInternal])).toEqual([
      ['https://cdn.example.com/page?b=2', false],
      ['https://other.test/', false],
      [null, null],
    ]);
    expect(result.links[0]?.text).toBe('Go there');
  });

  it('does not fall through an invalid first base href to a later base element', () => {
    const result = parseHtmlPage(
      '<head><base href="javascript:alert(1)"><base href="https://cdn.example.com/assets/"></head><a href="/page">Page</a>',
      'https://example.com/start',
    );

    expect(result.baseUrl).toBe('https://example.com/start');
    expect(result.links[0]?.resolvedUrl).toBe('https://example.com/page');
  });

  it('resolves an empty first base href to the document URL and ignores later bases', () => {
    const result = parseHtmlPage(
      '<head><base href=""><base href="https://cdn.example.com/assets/"></head><a href="/page">Page</a>',
      'https://example.com/start',
    );

    expect(result.baseUrl).toBe('https://example.com/start');
    expect(result.links[0]?.resolvedUrl).toBe('https://example.com/page');
  });

  it('retains empty href attributes as links to the current document', () => {
    const result = parseHtmlPage(
      '<link rel="canonical" href=""><a href="">Home</a><a>Missing href</a>',
      'https://example.com/page?source=menu',
    );

    expect(result.canonical).toBe('https://example.com/page?source=menu');
    expect(result.links).toHaveLength(2);
    expect(result.links[0]).toMatchObject({
      href: '',
      resolvedUrl: 'https://example.com/page?source=menu',
      linkKind: 'link',
      isInternal: true,
    });
    expect(result.links[1]).toMatchObject({
      href: '',
      resolvedUrl: 'https://example.com/page?source=menu',
      linkKind: 'anchor',
      isInternal: true,
    });
  });

  it('normalizes whitespace in extracted titles, headings and link text', () => {
    const result = parseHtmlPage(
      '<title>  A&#10;   title  </title><h1>  Main&#10;   heading </h1><a href="/next">  Read&#10;   more </a>',
      'https://example.com/',
    );

    expect(result.title).toBe('A title');
    expect(result.headings[0]?.text).toBe('Main heading');
    expect(result.links[0]?.text).toBe('Read more');
  });

  it('extracts rel tokens and hreflang alternatives', () => {
    const result = parseHtmlPage(
      '<link rel="alternate nofollow" hreflang="fr" href="/fr/"><a href="/offer" rel="nofollow sponsored noopener">Offer</a>',
      'https://example.com/',
    );

    expect(result.hreflang).toEqual([
      { lang: 'fr', href: '/fr/', resolvedUrl: 'https://example.com/fr/' },
    ]);
    expect(result.links[1]?.rel).toEqual(['nofollow', 'sponsored', 'noopener']);
  });

  it('extracts Open Graph and Twitter metadata without losing repeated values', () => {
    const result = parseHtmlPage(
      '<meta property="og:title" content="Title"><meta property="og:image" content="/one.jpg"><meta property="og:image" content="/two.jpg"><meta name="twitter:card" content="summary_large_image">',
      'https://example.com/',
    );

    expect(result.openGraph['og:image']).toEqual(['/one.jpg', '/two.jpg']);
    expect(result.twitterMetadata['twitter:card']).toEqual(['summary_large_image']);
  });

  it('parses valid JSON-LD and retains invalid JSON-LD diagnostics', () => {
    const result = parseHtmlPage(
      '<script type="application/ld+json">{"@type":"Organization","name":"Example"}</script><script type="application/ld+json">{bad json}</script>',
      'https://example.com/',
    );

    expect(result.jsonLd).toHaveLength(2);
    expect(result.jsonLd[0]).toMatchObject({ valid: true, parsed: { '@type': 'Organization' } });
    expect(result.jsonLd[1]).toMatchObject({ valid: false, parsed: null });
    expect(result.jsonLd[1]?.error).toBeTruthy();
    expect(result.structuredData.types).toContain('organization');
    expect(result.structuredData.invalidJsonLdCount).toBe(1);
  });

  it('extracts ItemList and BreadcrumbList relationships without changing the source page template type', () => {
    const result = parseHtmlPage(
      '<script type="application/ld+json">' +
        JSON.stringify({
          '@context': 'https://schema.org',
          '@graph': [
            { '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', position: 1, item: { '@type': 'Product', name: 'Helmet', url: '/products/helmet' } }] },
            { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, item: { '@id': 'https://example.com/category' } }] },
          ],
        }) +
      '</script>',
      'https://example.com/category/helmets',
    );

    expect(result.structuredDataRelationships).toEqual([
      expect.objectContaining({ kind: 'breadcrumb', targetUrl: 'https://example.com/category', listType: 'BreadcrumbList' }),
      expect.objectContaining({ kind: 'item_list', targetUrl: 'https://example.com/products/helmet', itemType: 'product', listType: 'ItemList' }),
    ]);
    expect(result.pageTemplateSignal.type).toBe('product_listing');
  });

  it('extracts visible OpenCart-style breadcrumb navigation when JSON-LD is absent', () => {
    const result = parseHtmlPage(
      `<html><body>
        <ul class="breadcrumb">
          <li><a href="/">Головна</a></li>
          <li><a href="/aksesuary/">Аксесуари</a></li>
          <li><a href="/aksesuary/kofry/">Кофри</a></li>
          <li>Кофр передній Tesseract</li>
        </ul>
        <main><h1>Кофр передній Tesseract</h1></main>
      </body></html>`,
      'https://example.com/aksesuary/kofry/product-name',
    );

    expect(result.jsonLd).toHaveLength(0);
    expect(result.structuredDataRelationships.filter((item) => item.kind === 'breadcrumb')).toEqual([
      expect.objectContaining({
        targetUrl: 'https://example.com/',
        label: 'Головна',
        listType: 'BreadcrumbList',
      }),
      expect.objectContaining({
        targetUrl: 'https://example.com/aksesuary/',
        label: 'Аксесуари',
        listType: 'BreadcrumbList',
      }),
      expect.objectContaining({
        targetUrl: 'https://example.com/aksesuary/kofry/',
        label: 'Кофри',
        listType: 'BreadcrumbList',
      }),
    ]);
  });

  it('uses mainEntity links to identify the primary JSON-LD page entity regardless of graph order', () => {
    const webpage = {
      '@type': 'WebPage',
      '@id': 'https://example.com/story',
      mainEntity: { '@id': 'https://example.com/story#article' },
    };
    const article = {
      '@type': 'Article',
      '@id': 'https://example.com/story#article',
      mainEntityOfPage: { '@id': 'https://example.com/story' },
    };
    const organization = { '@type': 'Organization', '@id': 'https://example.com/#publisher' };
    const product = { '@type': 'Product', '@id': 'https://example.com/product/helmet' };

    for (const graph of [
      [webpage, article, organization, product],
      [product, organization, article, webpage],
    ]) {
      const result = parseHtmlPage(
        '<script type="application/ld+json">' + JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }) + '</script>',
        'https://example.com/story',
      );

      expect(result.structuredData.types).toEqual(expect.arrayContaining(['webpage', 'article', 'organization', 'product']));
      expect(result.structuredData.primaryTypes).toEqual(['article']);
      expect(result.pageTemplateSignal.type).toBe('article');
    }
  });

  it('does not guess between competing JSON-LD content entities without a main-entity relationship', () => {
    const article = { '@type': 'Article', '@id': 'https://example.com/page#article' };
    const product = { '@type': 'Product', '@id': 'https://example.com/page#product' };

    for (const graph of [[article, product], [product, article]]) {
      const result = parseHtmlPage(
        '<script type="application/ld+json">' + JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }) + '</script>',
        'https://example.com/page',
      );

      expect(result.structuredData.types).toEqual(['article', 'product']);
      expect(result.structuredData.primaryTypes).toEqual([]);
      expect(result.pageTemplateSignal.type).toBe('unknown');
    }
  });

  it('uses inline mainEntity objects without @id as the primary JSON-LD entity', () => {
    const webpage = {
      '@type': 'WebPage',
      mainEntity: { '@type': 'Product' },
    };
    const offer = { '@type': 'Offer', '@id': 'https://example.com/product#offer' };
    const brand = { '@type': 'Brand', '@id': 'https://example.com/#brand' };

    for (const graph of [[webpage, offer, brand], [brand, offer, webpage]]) {
      const result = parseHtmlPage(
        '<script type="application/ld+json">' + JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }) + '</script>',
        'https://example.com/product',
      );

      expect(result.structuredData.types).toEqual(expect.arrayContaining(['webpage', 'offer', 'brand']));
      expect(result.structuredData.primaryTypes).toEqual(['product']);
      expect(result.pageTemplateSignal.type).toBe('product');
    }
  });

  it('does not guess when explicit JSON-LD main-entity relationships identify competing content types', () => {
    const article = { '@type': 'Article', '@id': 'https://example.com/page#article' };
    const product = { '@type': 'Product', '@id': 'https://example.com/page#product' };
    const linkedPage = {
      '@type': 'WebPage',
      '@id': 'https://example.com/page',
      mainEntity: [
        { '@id': article['@id'] },
        { '@id': product['@id'] },
      ],
    };
    const reverseLinkedEntities = [
      { ...article, mainEntityOfPage: { '@id': 'https://example.com/page' } },
      { ...product, mainEntityOfPage: { '@id': 'https://example.com/page' } },
    ];

    for (const graph of [
      [linkedPage, article, product],
      reverseLinkedEntities,
    ]) {
      const result = parseHtmlPage(
        '<script type="application/ld+json">' + JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }) + '</script>',
        'https://example.com/page',
      );

      expect(result.structuredData.primaryTypes).toEqual([]);
      expect(result.pageTemplateSignal.type).toBe('unknown');
    }
  });

  it('recognizes Product items nested inside an ItemList JSON-LD structure', () => {
    const result = parseHtmlPage(
      '<script type="application/ld+json">' + JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, item: { '@type': 'Product', name: 'Helmet', url: '/products/helmet' } },
          { '@type': 'ListItem', position: 2, item: { '@type': 'Product', name: 'Gloves', url: '/products/gloves' } },
        ],
      }) + '</script>',
      'https://example.com/category',
    );

    expect(result.structuredData.hasProductListSchema).toBe(true);
    expect(result.pageTemplateSignal.type).toBe('product_listing');
  });

  it('does not let a secondary ItemList override an Article page template', () => {
    const article = { '@type': 'Article', '@id': 'https://example.com/story#article' };
    const collection = {
      '@type': 'ItemList',
      '@id': 'https://example.com/story#related-products',
      itemListElement: [{ '@type': 'ListItem', item: { '@type': 'Product', name: 'Helmet' } }],
    };

    const result = parseHtmlPage(
      '<script type="application/ld+json">' +
        JSON.stringify({ '@context': 'https://schema.org', '@graph': [collection, article] }) +
        '</script><main><article><h1>Motorcycle equipment guide</h1></article></main>',
      'https://example.com/story',
    );

    expect(result.structuredData.primaryTypes).toEqual([]);
    expect(result.pageTemplateSignal.type).toBe('article');
    expect(result.pageTemplateSignal.type).not.toBe('product_listing');
  });

  it('does not infer a product listing from a generic ItemList without Product entities', () => {
    for (const collectionType of ['ItemList', 'CollectionPage']) {
      const result = parseHtmlPage(
        '<script type="application/ld+json">' + JSON.stringify({
          '@context': 'https://schema.org',
          '@type': collectionType,
          name: 'Editorial resources',
          itemListElement: [{ '@type': 'ListItem', position: 1, item: { '@type': 'Article', headline: 'Guide' } }],
        }) + '</script>',
        'https://example.com/resources',
      );

      expect(result.structuredData.primaryTypes).toContain(collectionType.toLowerCase());
      expect(result.pageTemplateSignal.type).not.toBe('product_listing');
    }
  });

  it('uses ItemList or CollectionPage as the primary type over graph Product card entities', () => {
    for (const collectionType of ['ItemList', 'CollectionPage']) {
      const collection = { '@type': collectionType, '@id': 'https://example.com/category#list' };
      const product = { '@type': 'Product', '@id': 'https://example.com/product/helmet' };
      const result = parseHtmlPage(
        '<script type="application/ld+json">' + JSON.stringify({ '@context': 'https://schema.org', '@graph': [product, collection] }) + '</script>',
        'https://example.com/category',
      );

      expect(result.structuredData.primaryTypes).toEqual([collectionType.toLowerCase()]);
      expect(result.pageTemplateSignal.type).toBe('product_listing');
    }
  });

  it('classifies repeated Product Microdata entities as a product listing', () => {
    const result = parseHtmlPage(
      '<main><div class="product-grid">' +
        '<article class="product-card" itemscope itemtype="https://schema.org/Product"><span itemprop="name">Helmet</span></article>' +
        '<article class="product-card" itemscope itemtype="https://schema.org/Product"><span itemprop="name">Jacket</span></article>' +
      '</div></main>',
      'https://example.com/shop/',
    );

    expect(result.structuredData.types).toContain('product');
    expect(result.structuredData.productEntityCount).toBe(2);
    expect(result.pageTemplateSignal.type).toBe('product_listing');
    expect(result.pageTemplateSignal.evidence).toContain(
      'Виявлено кілька окремих Schema.org Product-сутностей (ознака товарного списку)',
    );
  });

  it('extracts Schema.org types from Microdata and RDFa', () => {
    const result = parseHtmlPage(
      '<div itemscope itemtype="https://schema.org/Product"><span itemprop="name">Helmet</span></div>' +
        '<div vocab="https://schema.org/" typeof="Product"><span property="name">Jacket</span></div>',
      'https://example.com/item',
    );

    expect(result.structuredData.types).toContain('product');
    expect(result.structuredData.microdataTypeCount).toBe(1);
    expect(result.structuredData.rdfaTypeCount).toBe(1);
    expect(result.structuredData.itemScopeCount).toBe(1);
    expect(result.pageTemplateSignal.type).toBe('product');
    expect(result.pageTemplateSignal.confidence).toBeGreaterThan(0.5);
  });

  it('does not promote nested Microdata Offer entities over a Product page entity', () => {
    const result = parseHtmlPage(
      '<main><div itemscope itemtype="https://schema.org/Product">' +
        '<span itemprop="name">Helmet</span>' +
        '<div itemprop="offers" itemscope itemtype="https://schema.org/Offer"><span itemprop="price">1200</span></div>' +
      '</div></main>',
      'https://example.com/products/helmet',
    );

    expect(result.structuredData.types).toEqual(expect.arrayContaining(['product', 'offer']));
    expect(result.structuredData.primaryTypes).toEqual(['product']);
    expect(result.pageTemplateSignal.type).toBe('product');
  });

  it('prefers an explicit JSON-LD main entity over secondary Microdata entities', () => {
    const result = parseHtmlPage(
      '<script type="application/ld+json">' + JSON.stringify({
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'WebPage', '@id': 'https://example.com/story', mainEntity: { '@id': 'https://example.com/story#article' } },
          { '@type': 'Article', '@id': 'https://example.com/story#article' },
        ],
      }) + '</script>' +
      '<main><article><h1>Guide</h1><div itemscope itemtype="https://schema.org/Product"><span itemprop="name">Related helmet</span></div></article></main>',
      'https://example.com/story',
    );

    expect(result.structuredData.primaryTypes).toEqual(['article']);
    expect(result.pageTemplateSignal.type).toBe('article');
  });

  it('keeps competing Microdata content types ambiguous without a JSON-LD primary entity', () => {
    const result = parseHtmlPage(
      '<div itemscope itemtype="https://schema.org/Article"></div>' +
      '<div itemscope itemtype="https://schema.org/Product"></div>',
      'https://example.com/mixed',
    );

    expect(result.structuredData.primaryTypes).toEqual([]);
    expect(result.pageTemplateSignal.type).toBe('unknown');
  });

  it('distinguishes missing image alt from an empty decorative alt', () => {
    const result = parseHtmlPage(
      '<img src="/missing-alt.jpg"><img src="/decorative.svg" alt=""><img data-src="/lazy.jpg" alt="Lazy"><img src="" data-src="/empty-src-lazy.jpg" alt="Empty src lazy"><img src=" " data-src="/whitespace-src-lazy.jpg" alt="Whitespace src lazy">',
      'https://example.com/',
    );

    expect(result.images).toEqual([
      expect.objectContaining({ src: '/missing-alt.jpg', alt: null, hasAlt: false }),
      expect.objectContaining({ src: '/decorative.svg', alt: '', hasAlt: true }),
      expect.objectContaining({ src: '/lazy.jpg', alt: 'Lazy', hasAlt: true }),
      expect.objectContaining({ src: '/empty-src-lazy.jpg', resolvedSrc: 'https://example.com/empty-src-lazy.jpg', alt: 'Empty src lazy', hasAlt: true }),
      expect.objectContaining({ src: '/whitespace-src-lazy.jpg', resolvedSrc: 'https://example.com/whitespace-src-lazy.jpg', alt: 'Whitespace src lazy', hasAlt: true }),
    ]);
  });

  it('isolates main-content headings and links from global and nested navigation chrome', () => {
    const result = parseHtmlPage(
      '<header><h1>Site header</h1><a href="/header">Header link</a></header>' +
        '<main><h1>Page purpose</h1><nav><a href="/menu">Menu link</a></nav>' +
        '<article><h2>Article section</h2><a href="/item">Item link</a></article></main>' +
        '<footer><a href="/footer">Footer link</a></footer>',
      'https://example.com/page',
    );

    expect(result.mainContent).toEqual({
      hasMainLandmark: true,
      headings: [
        { level: 1, text: 'Page purpose' },
        { level: 2, text: 'Article section' },
      ],
      links: [expect.objectContaining({ resolvedUrl: 'https://example.com/item', text: 'Item link' })],
      text: 'Page purpose Article section Item link',
      textTruncated: false,
      extractionComplete: true,
      listingItems: [],
      hasListingControls: false,
    });
  });

  it('falls back to bounded body content when no semantic main landmark exists', () => {
    const result = parseHtmlPage(
      '<header><h1>Global header</h1><a href="/header">Header link</a></header>' +
        '<nav><a href="/menu">Navigation link</a></nav>' +
        '<div><h1>Gun cases</h1><section><h2>Leather cases</h2>' +
        '<a href="/case-1">Case one</a><p>Protective case description.</p></section></div>' +
        '<aside><h2>Related links</h2><a href="/related">Related item</a></aside>' +
        '<footer><a href="/footer">Footer link</a></footer>',
      'https://example.com/gun-cases/',
    );

    expect(result.mainContent).toEqual({
      hasMainLandmark: false,
      headings: [
        { level: 1, text: 'Gun cases' },
        { level: 2, text: 'Leather cases' },
      ],
      links: [expect.objectContaining({
        resolvedUrl: 'https://example.com/case-1',
        text: 'Case one',
      })],
      text: 'Gun cases Leather cases Case one Protective case description.',
      textTruncated: false,
      extractionComplete: true,
      listingItems: [],
      hasListingControls: false,
    });
  });

  it('does not use the body fallback when a semantic main landmark is present but empty', () => {
    const result = parseHtmlPage(
      '<header>Global header</header><main></main>' +
        '<div><h1>Outside content</h1><p>Must not be promoted into main content.</p></div>' +
        '<footer>Global footer</footer>',
      'https://example.com/empty-main/',
    );

    expect(result.mainContent).toEqual({
      hasMainLandmark: true,
      headings: [],
      links: [],
      text: '',
      textTruncated: false,
      extractionComplete: true,
      listingItems: [],
      hasListingControls: false,
    });
  });

  it('counts semantic elements and reports duplicate SEO elements', () => {
    const result = parseHtmlPage(
      '<title>One</title><title>Two</title><meta name="description" content="A"><meta name="description" content="B"><link rel="canonical" href="/a"><link rel="canonical" href="/b"><main><article><h1>A</h1><h1>B</h1></article></main>',
      'https://example.com/',
    );

    expect(result.semanticStructure.elementCounts.main).toBe(1);
    expect(result.semanticStructure.elementCounts.article).toBe(1);
    expect(result.semanticStructure.landmarkCounts.main).toBe(1);
    expect(result.diagnostics).toMatchObject({
      duplicateTitleElements: 1,
      duplicateMetaDescriptions: 1,
      duplicateCanonicals: 1,
      duplicateH1: 1,
    });
  });

  it('identifies sections without a heading or accessible name', () => {
    const result = parseHtmlPage(
      '<h2 id="external-heading">External heading</h2><section><p>Unnamed</p></section><section aria-label="Features"><p>Named</p></section><section><h2>Benefits</h2></section><section aria-labelledby="external-heading"><p>Referenced</p></section>',
      'https://example.com/',
    );

    expect(result.semanticStructure.sectionsWithoutHeading).toBe(1);
  });

  it('identifies articles without a heading or accessible name', () => {
    const result = parseHtmlPage(
      '<article><p>Unnamed</p></article>' +
        '<article aria-label="Named article"><p>Named</p></article>' +
        '<article><h2>Article heading</h2></article>' +
        '<article aria-labelledby="external-article-heading"><p>Referenced</p></article>' +
        '<h2 id="external-article-heading">External article name</h2>',
      'https://example.com/',
    );

    expect(result.semanticStructure.articlesWithoutHeading).toBe(1);
  });

  it('does not use a nested article heading to name its outer article', () => {
    const result = parseHtmlPage(
      '<article><p>Outer content</p><article><h2>Inner heading</h2></article></article>',
      'https://example.com/',
    );

    expect(result.semanticStructure.articlesWithoutHeading).toBe(1);
  });

  it('requires aria-labelledby to resolve to an element with text before naming a section', () => {
    const result = parseHtmlPage(
      '<section aria-labelledby="missing-heading"><p>Missing reference</p></section>' +
        '<section aria-labelledby="empty-heading"><p>Empty reference</p></section>' +
        '<span id="empty-heading"></span>' +
        '<section aria-labelledby="valid-heading"><p>Valid reference</p></section>' +
        '<h2 id="valid-heading">Accessible section name</h2>',
      'https://example.com/',
    );

    expect(result.semanticStructure.sectionsWithoutHeading).toBe(2);
  });

  it('resolves multiple aria-labelledby ID references in token order', () => {
    const result = parseHtmlPage(
      '<section aria-labelledby="first-label second-label"><p>Multiple references</p></section>' +
        '<span id="first-label">First</span><span id="second-label">Second</span>' +
        '<section aria-labelledby="existing-label missing-label"><p>Partial references</p></section>' +
        '<span id="existing-label">Existing label</span>',
      'https://example.com/',
    );

    expect(result.semanticStructure.sectionsWithoutHeading).toBe(0);
  });

  it('does not treat an empty heading as a section heading', () => {
    const result = parseHtmlPage(
      '<section><h2></h2><p>Section content</p></section>' +
        '<section><h2>   </h2><p>Another section</p></section>',
      'https://example.com/',
    );

    expect(result.semanticStructure.sectionsWithoutHeading).toBe(2);
  });

  it('uses the accessible name of a heading when deciding whether a section is named', () => {
    const result = parseHtmlPage(
      '<section><h2 aria-label="Accessible section name"></h2></section>' +
        '<section><h2><img src="/heading.png" alt="Image heading"></h2></section>' +
        '<section><h2 aria-hidden="true">Hidden name</h2></section>',
      'https://example.com/',
    );

    expect(result.semanticStructure.sectionsWithoutHeading).toBe(1);
  });

  it('counts duplicate IDs by exact non-empty attribute value', () => {
    const result = parseHtmlPage(
      '<div id="same"></div><span id="same"></span><i id="same"></i>' +
        '<p id=""></p><p id="foo"></p><p id=" foo "></p><p id="Foo"></p>',
      'https://example.com/',
    );

    // IDs are compared as exact, case-sensitive attribute values. Empty IDs
    // are ignored, while whitespace is not silently trimmed into another ID.
    expect(result.diagnostics.duplicateIds).toBe(2);
    expect(result.diagnostics.duplicateIdSamples).toEqual([{ id: 'same', count: 3 }]);
  });

  it('does not trust aria-labelledby references to duplicated IDs', () => {
    const result = parseHtmlPage(
      '<section aria-labelledby="duplicate-label"><p>Ambiguous reference</p></section>' +
        '<span id="duplicate-label"></span><span id="duplicate-label">Later duplicate</span>',
      'https://example.com/',
    );

    expect(result.semanticStructure.sectionsWithoutHeading).toBe(1);
  });

  it('does not use a nested section heading to name its outer section', () => {
    const result = parseHtmlPage(
      '<section><p>Outer content</p><section><h2>Inner heading</h2></section></section>',
      'https://example.com/',
    );

    expect(result.semanticStructure.sectionsWithoutHeading).toBe(1);
  });

  it('uses sectioning context and accessible names to classify aside landmarks', () => {
    const result = parseHtmlPage(
      '<aside>Standalone complementary content</aside>' +
        '<main><aside>Inside main</aside></main>' +
        '<article><aside>Unnamed inside article</aside><aside aria-label="Related content">Named inside article</aside></article>' +
        '<aside><div><aside>Unnamed nested aside</aside></div></aside>' +
        '<nav><aside>Unnamed inside navigation</aside><aside title="Useful links">Named inside navigation</aside></nav>' +
        '<section><aside>Unnamed inside section</aside><aside aria-labelledby="section-aside-title">Named inside section</aside></section>' +
        '<h2 id="section-aside-title">Related resources</h2>',
      'https://example.com/',
    );

    expect(result.semanticStructure.elementCounts.aside).toBe(10);
    // Standalone, inside main, outer aside, and the three explicitly named
    // asides nested in sectioning content expose complementary landmarks.
    expect(result.semanticStructure.landmarkCounts.aside).toBe(6);
  });

  it('counts header and footer as landmarks only outside sectioning content', () => {
    const result = parseHtmlPage(
      '<header>Site header</header><main><article><header>Article header</header><footer>Article footer</footer></article><section><header>Section header</header><footer>Section footer</footer></section></main><footer>Site footer</footer>',
      'https://example.com/',
    );

    expect(result.semanticStructure.elementCounts.header).toBe(3);
    expect(result.semanticStructure.elementCounts.footer).toBe(3);
    expect(result.semanticStructure.landmarkCounts.header).toBe(1);
    expect(result.semanticStructure.landmarkCounts.footer).toBe(1);
    expect(result.semanticStructure.landmarkCounts.main).toBe(1);
  });

  it('ignores empty H1 elements when counting duplicate H1 diagnostics', () => {
    const result = parseHtmlPage(
      '<h1></h1><h1> Main heading </h1><h1>   </h1>',
      'https://example.com/',
    );

    expect(result.headings).toEqual([
      { level: 1, text: '' },
      { level: 1, text: 'Main heading' },
      { level: 1, text: '' },
    ]);
    expect(result.diagnostics.duplicateH1).toBe(0);
  });

  it('counts declared canonical links even when their href is not a valid web URL', () => {
    const result = parseHtmlPage(
      '<link rel="canonical" href="javascript:alert(1)"><link rel="canonical" href="/valid">',
      'https://example.com/page',
    );

    expect(result.canonical).toBe('https://example.com/valid');
    expect(result.diagnostics.duplicateCanonicals).toBe(1);
  });

  it('counts canonical and meta description declarations with missing or empty values', () => {
    const result = parseHtmlPage(
      '<link rel="canonical"><link rel="canonical" href="/valid"><meta name="description" content=""><meta name="description" content="Useful description">',
      'https://example.com/page',
    );

    expect(result.canonical).toBe('https://example.com/valid');
    expect(result.diagnostics.duplicateCanonicals).toBe(1);
    expect(result.metaDescription).toBe('Useful description');
    expect(result.diagnostics.duplicateMetaDescriptions).toBe(1);
  });

  it('reports DOM depth and nested main landmarks', () => {
    const result = parseHtmlPage(
      '<main><section><main><a href="/outer"><a href="/inner">Nested</a></a><button><button>Nested button</button></button><form><form>Nested form</form></form></main></section></main>',
      'https://example.com/',
    );

    expect(result.semanticStructure.maxDomDepth).toBeGreaterThan(0);
    expect(result.semanticStructure.nestingIssues).toContainEqual({
      code: 'nested-main',
      element: 'main',
      ancestor: 'main',
    });
  });

  it('detects main landmarks nested inside prohibited semantic containers', () => {
    const result = parseHtmlPage(
      '<article><main>Article main</main></article>' +
        '<aside><main>Aside main</main></aside>' +
        '<header><main>Header main</main></header>' +
        '<footer><main>Footer main</main></footer>' +
        '<nav><main>Navigation main</main></nav>',
      'https://example.com/',
    );

    expect(result.semanticStructure.nestingIssues).toEqual(expect.arrayContaining([
      { code: 'main-inside-article', element: 'main', ancestor: 'article' },
      { code: 'main-inside-aside', element: 'main', ancestor: 'aside' },
      { code: 'main-inside-header', element: 'main', ancestor: 'header' },
      { code: 'main-inside-footer', element: 'main', ancestor: 'footer' },
      { code: 'main-inside-nav', element: 'main', ancestor: 'nav' },
    ]));
  });

  it('uses HTML error recovery for malformed markup and returns parse diagnostics', () => {
    const result = parseHtmlPage('<html><head><title>Broken</title><body><p>One<p>Two</body></html>', 'https://example.com/');

    expect(result.title).toBe('Broken');
    expect(result.headings).toEqual([]);
    expect(result.semanticStructure.parseErrorCount).toBeGreaterThan(0);
  });

  it('rejects invalid and non-HTTP source URLs', () => {
    expect(() => parseHtmlPage('<p>x</p>', 'not-a-url')).toThrow('absolute URL');
    expect(() => parseHtmlPage('<p>x</p>', 'file:///tmp/page.html')).toThrow('HTTP or HTTPS');
  });

  it('bounds the traversal queue for documents with many sibling nodes', () => {
    const html = '<body>' + '<h2>Sibling</h2>'.repeat(1_500) + '</body>';
    const result = parseHtmlPage(html, 'https://example.com/', { maxNodes: 1_000 });

    expect(result.semanticStructure.traversalTruncated).toBe(true);
    expect(result.headings.filter((heading) => heading.level === 2).length).toBeLessThan(1_500);
  });

  it('bounds text extraction for elements with many child nodes', () => {
    const html = '<h2>' + '<span>x</span>'.repeat(25_000) + '</h2>';
    const result = parseHtmlPage(html, 'https://example.com/');

    expect(result.headings[0]?.text.length).toBeLessThan(25_000);
    expect(result.diagnostics.textExtractionTruncated).toBe(true);
  });


  it('tracks metadata traversal truncation separately from body traversal', () => {
    const bodyResult = parseHtmlPage(
      '<html><head><title>Page</title><meta name="robots" content="noindex"><link rel="canonical" href="/page"></head><body>' +
        '<div></div>'.repeat(1_500) +
        '</body></html>',
      'https://example.com/',
      { maxNodes: 1_000 },
    );
    expect(bodyResult.semanticStructure.traversalTruncated).toBe(true);
    expect(bodyResult.semanticStructure.metadataTraversalTruncated).toBe(false);
    expect(bodyResult.metaRobots).toBe('noindex');
    expect(bodyResult.canonical).toBe('https://example.com/page');

    const headResult = parseHtmlPage(
      '<html><head>' +
        '<meta name="description" content="Page">'.repeat(1_500) +
        '<meta name="robots" content="noindex"><link rel="canonical" href="/page">' +
        '</head><body></body></html>',
      'https://example.com/',
      { maxNodes: 1_000 },
    );
    expect(headResult.semanticStructure.traversalTruncated).toBe(true);
    expect(headResult.semanticStructure.metadataTraversalTruncated).toBe(true);
  });

  it('falls back to safe traversal defaults for non-finite limits', () => {
    const html = '<body>' + '<h2>Sibling</h2>'.repeat(1_500) + '</body>';
    const result = parseHtmlPage(html, 'https://example.com/', {
      maxNodes: Number.NaN,
      maxDepth: Number.POSITIVE_INFINITY,
    });

    expect(result.semanticStructure.traversalTruncated).toBe(false);
    expect(result.headings).toHaveLength(1_500);
  });

  it('floors fractional traversal limits to whole nodes and levels', () => {
    const html = '<body>' + '<h2>Sibling</h2>'.repeat(1_500) + '</body>';
    const result = parseHtmlPage(html, 'https://example.com/', {
      maxNodes: 1_000.9,
      maxDepth: 16.9,
    });

    expect(result.semanticStructure.traversalTruncated).toBe(true);
    expect(result.headings.length).toBeLessThan(1_500);
  });

  it('bounds DOM traversal and marks truncated extraction', () => {
    const html = '<main>' + '<section>'.repeat(30) + '<h1>Deep</h1>' + '</section>'.repeat(30) + '</main>';
    const result = parseHtmlPage(html, 'https://example.com/', { maxDepth: 16 });

    expect(result.semanticStructure.traversalTruncated).toBe(true);
  });
  it('detects header and footer elements nested inside header/footer containers', () => {
    const result = parseHtmlPage(
      '<header><header>Nested header</header><footer>Footer in header</footer></header>' +
        '<footer><header>Header in footer</header><footer>Nested footer</footer></footer>' +
        '<article><header>Valid article header</header><footer>Valid article footer</footer></article>',
      'https://example.com/',
    );

    expect(result.semanticStructure.nestingIssues).toEqual(expect.arrayContaining([
      { code: 'nested-header', element: 'header', ancestor: 'header' },
      { code: 'footer-inside-header', element: 'footer', ancestor: 'header' },
      { code: 'header-inside-footer', element: 'header', ancestor: 'footer' },
      { code: 'nested-footer', element: 'footer', ancestor: 'footer' },
    ]));
    expect(result.semanticStructure.nestingIssues).toHaveLength(4);
  });


  it('uses CMS hints and semantic structure without treating CSS classes as template evidence', () => {
    const result = parseHtmlPage(`
      <html>
        <head><meta name="generator" content="WordPress 6.7"></head>
        <body>
          <header class="site-header"><nav class="primary-menu"><ul><li><a href="/one">One</a></li><li><a href="/two">Two</a></li></ul></nav></header>
          <main>
          <form class="catalog-filter"><select name="category"><option>All</option></select></form>
          <article class="product-card"><h2>Helmet</h2></article>
          <article class="product-card"><h2>Gloves</h2></article>
          <div class="product-grid"><div class="product-item">One</div><div class="product-item">Two</div></div>
          </main>
        </body>
      </html>
    `, 'https://example.com/shop/');

    expect(result.pageTemplateSignal.type).toBe('product_listing');
    expect(result.pageTemplateSignal.platformHints).toContain('WordPress');
    expect(result.pageTemplateSignal.structuralFingerprint).toContain('article');
    expect(result.pageTemplateSignal.structuralFingerprint).not.toContain('nav');
    expect(result.pageTemplateSignal.structuralFingerprint).not.toContain('header');
    expect(result.pageTemplateSignal.structuralFingerprint).not.toContain('nav');
    expect(result.pageTemplateSignal.structuralFingerprint).not.toContain('ul');
    expect(result.pageTemplateSignal.structuralFingerprint).not.toContain('li');
    expect(result.pageTemplateSignal.structuralFingerprint).not.toContain('a');
    const withoutMenu = parseHtmlPage(
      '<main><form><select><option>All</option></select></form><article><h2>One</h2></article>' +
        '<article><h2>Two</h2></article><div><div>One</div><div>Two</div></div></main>',
      'https://example.com/shop/',
    );
    expect(result.pageTemplateSignal.structuralFingerprint)
      .toEqual(withoutMenu.pageTemplateSignal.structuralFingerprint);
    expect(result.pageTemplateSignal.evidence).not.toContain('Виявлено повторювані картки товарів');
    expect(result.pageTemplateSignal.evidence).toContain('Виявлено елементи фільтрації');
  });

  it('detects common CMS script fingerprints without relying on the generator meta tag', () => {
    const result = parseHtmlPage(
      '<script src="/wp-includes/js/jquery.js"></script><main><h1>Page</h1></main>',
      'https://example.com/',
    );

    expect(result.pageTemplateSignal.platformHints).toContain('WordPress');
  });

  it('preserves structured type observations by source syntax', () => {
    const parsed = parseHtmlPage(
      '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product"}</script>' +
        '<div itemscope itemtype="https://schema.org/Product"></div>' +
        '<div vocab="https://schema.org" typeof="Article"></div>',
      'https://example.com/item',
    );

    expect(parsed.structuredData.jsonLdTypes).toContain('product');
    expect(parsed.structuredData.microdataTypes).toContain('product');
    expect(parsed.structuredData.rdfaTypes).toContain('article');
    expect(parsed.structuredData.microdataTypes).not.toContain('article');
    expect(parsed.structuredData.rdfaTypes).not.toContain('product');
  });


  it('extracts normalized main text without global chrome or non-content text', () => {
    const result = parseHtmlPage(
      '<header>Global header</header><nav>Navigation text</nav>' +
      '<main><h1>Motorcycle service</h1><p>We repair and maintain motorcycles.</p>' +
      '<span hidden>Hidden content</span><span aria-hidden="true">Decorative content</span>' +
      '<script>ignoredScriptText()</script><style>.hidden { display:none }</style>' +
      '<footer>Local footer</footer></main><footer>Global footer</footer>',
      'https://example.com/service',
    );

    expect(result.mainContent?.text).toBe('Motorcycle service We repair and maintain motorcycles.');
    expect(result.mainContent?.textTruncated).toBe(false);
    expect(result.mainContent?.text).not.toContain('Global header');
    expect(result.mainContent?.text).not.toContain('Navigation text');
    expect(result.mainContent?.text).not.toContain('ignoredScriptText');
    expect(result.mainContent?.text).not.toContain('Hidden content');
    expect(result.mainContent?.text).not.toContain('Decorative content');
    expect(result.mainContent?.text).not.toContain('Global footer');
  });

  it('bounds main text and reports truncation explicitly', () => {
    const longText = 'service offering '.repeat(1_000);
    const result = parseHtmlPage(
      '<main><h1>Services</h1><p>' + longText + '</p></main>',
      'https://example.com/services',
    );

    expect(result.mainContent?.text).toHaveLength(12_000);
    expect(result.mainContent?.textTruncated).toBe(true);
  });

});
