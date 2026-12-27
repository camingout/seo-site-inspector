import { describe, expect, it } from 'vitest';
import { createTemplateAuditPlan, expandTemplateAuditPlan, includeTemplateBreadcrumbGroup, includeTemplateHreflangGroup } from './template-audit.js';

describe('createTemplateAuditPlan', () => {
  it('groups sibling content URLs and selects a bounded representative sample', () => {
    const entries = Array.from({ length: 30 }, (_, index) => ({
      loc: `https://example.com/blog/article-title-${String(index).padStart(2, '0')}`,
      lastmod: `2026-01-${String((index % 28) + 1).padStart(2, '0')}`,
    }));
    const plan = createTemplateAuditPlan(entries, 'https://example.com/');
    expect(plan.inventoryUrlCount).toBe(31);
    expect(plan.templates).toHaveLength(2);
    expect(plan.templates.find((group) => group.key === '/blog/:slug')?.urlCount).toBe(30);
    expect(plan.templates.find((group) => group.key === '/blog/:slug')?.selectedUrls).toHaveLength(1);
  });

  it('samples one deep product-like URL bucket per top-level hierarchy instead of every category slug bucket', () => {
    const entries = [
      { loc: 'https://example.com/' },
      ...Array.from({ length: 40 }, (_, index) => ({ loc: `https://example.com/accessories/cases/touring-case-model-${index}.html` })),
      ...Array.from({ length: 30 }, (_, index) => ({ loc: `https://example.com/accessories/covers/cover-model-${index}.html` })),
      ...Array.from({ length: 20 }, (_, index) => ({ loc: `https://example.com/helmets/arai/helmet-model-${index}.html` })),
      ...Array.from({ length: 15 }, (_, index) => ({ loc: `https://example.com/blog/article-title-${index}.html` })),
    ];
    const plan = createTemplateAuditPlan(entries, 'https://example.com/');
    const selected = plan.templates.filter((group) => group.selectedUrls.length > 0);
    const deepShopGroups = selected.filter((group) =>
      group.key.startsWith('/accessories/') || group.key.startsWith('/helmets/'),
    );
    expect(deepShopGroups).toHaveLength(2);
    expect(deepShopGroups.map((group) => group.key)).toEqual([
      '/accessories/cases/:slug.html',
      '/helmets/arai/:slug.html',
    ]);
    expect(selected.find((group) => group.key === '/blog/:slug.html')?.selectedUrls).toHaveLength(1);
  });

  it('records breadcrumb ancestors as selected URLs without labeling them hreflang', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/' },
      { loc: 'https://example.com/shop/category/item-one.html' },
      { loc: 'https://example.com/shop/category/item-two.html' },
    ], 'https://example.com/');
    const source = 'https://example.com/shop/category/item-one.html';
    const updated = includeTemplateBreadcrumbGroup(plan, source, [
      'https://example.com/shop/category/',
      'https://example.com/shop/',
    ]);
    const template = updated.templates.find((group) => group.selectedUrls.includes(source));
    expect(template?.selectedUrls).toEqual(expect.arrayContaining([
      source,
      'https://example.com/shop/category/',
      'https://example.com/shop/',
    ]));
    expect(template?.breadcrumbGroups).toEqual(expect.arrayContaining([
      expect.arrayContaining([source, 'https://example.com/shop/category/', 'https://example.com/shop/']),
    ]));
    expect(template?.hreflangGroups).toBeUndefined();
    expect(updated.selectedUrlCount).toBe(plan.selectedUrlCount + 2);
  });

  it('keeps the homepage and distinct path structures separate', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/' },
      { loc: 'https://example.com/about' },
      { loc: 'https://example.com/contact' },
      { loc: 'https://example.com/shop/item-000001' },
      { loc: 'https://example.com/shop/item-000002' },
    ], 'https://example.com/');
    expect(plan.inventoryUrlCount).toBe(5);
    expect(plan.templates.find((item) => item.key === '/')?.selectedUrls).toHaveLength(1);
    expect(plan.templates.find((item) => item.key === '/:page')?.urlCount).toBe(2);
    expect(plan.templates.find((item) => item.key === '/shop/:slug')?.urlCount).toBe(2);
  });

  it('separates flat URL families by extension before HTML signals are inspected', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/moto-helmets' },
      { loc: 'https://example.com/moto-jackets' },
      { loc: 'https://example.com/alpinestars-smx.html' },
      { loc: 'https://example.com/dainese-torque.html' },
      { loc: 'https://example.com/arai-profile.html' },
    ], 'https://example.com/');

    expect(plan.inventoryUrlCount).toBe(6);
    expect(plan.templates).toHaveLength(3);
    expect(plan.templates.find((group) => group.key === '/:page')?.urlCount).toBe(2);
    expect(plan.templates.find((group) => group.key === '/:page.html')?.urlCount).toBe(3);
    expect(plan.templates.find((group) => group.key === '/:page.html')?.selectedUrls).toHaveLength(1);
  });

  it('uses nested URL shape without treating .html as a universal product signal', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/catalog/item-one.html' },
      { loc: 'https://example.com/catalog/item-two.html' },
      { loc: 'https://example.com/catalog/brands' },
    ], 'https://example.com/');

    expect(plan.templates.find((item) => item.key === '/catalog/:slug.html')?.urlCount).toBe(2);
    expect(plan.templates.find((item) => item.key === '/catalog/brands')?.urlCount).toBe(1);
  });


  it('separates flat routes with different file extensions without relying on sitemap filenames', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/category-one' },
      { loc: 'https://example.com/category-two' },
      { loc: 'https://example.com/product-one.html' },
      { loc: 'https://example.com/product-two.html' },
      { loc: 'https://example.com/legacy-one.php' },
      { loc: 'https://example.com/legacy-two.php' },
    ], 'https://example.com/');

    expect(plan.templates.find((item) => item.key === '/:page')?.urlCount).toBe(2);
    expect(plan.templates.find((item) => item.key === '/:page.html')?.urlCount).toBe(2);
    expect(plan.templates.find((item) => item.key === '/:page.php')?.urlCount).toBe(2);
    expect(plan.selectedUrlCount).toBe(4); // homepage plus one from each URL family
  });

  it('adds and prioritizes the audited start URL when it is missing from the sitemap', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/blog/article-one' },
      { loc: 'https://example.com/blog/article-two' },
    ], 'https://example.com/uk/');

    expect(plan.inventoryUrlCount).toBe(3);
    expect(plan.templates.find((group) => group.key === '/')?.selectedUrls).toEqual([
      'https://example.com/uk/',
    ]);
  });

  it('deduplicates normalized URLs and excludes unrelated hosts', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/page' },
      { loc: 'https://example.com/page' },
      { loc: 'https://other.example/page' },
      { loc: 'not a url' },
    ], 'https://example.com/');
    expect(plan.inventoryUrlCount).toBe(2);
    expect(plan.selectedUrlCount).toBe(2);
  });


  it('enforces one global maximum of 25 pages across many distinct templates', () => {
    const entries = [
      { loc: 'https://example.com/' },
      ...Array.from({ length: 35 }, (_, index) => ({
        loc: `https://example.com/section-${index}/unique-page`,
      })),
    ];
    const plan = createTemplateAuditPlan(entries, 'https://example.com/');

    expect(plan.selectedUrlCount).toBe(25);
    expect(plan.templates.reduce((sum, group) => sum + group.selectedUrls.length, 0)).toBe(25);
    expect(plan.templates.find((group) => group.key === '/')?.selectedUrls).toEqual([
      'https://example.com/',
    ]);
    expect(plan.templates.filter((group) => group.selectedUrls.length > 0)).toHaveLength(25);
    expect(plan.templates.some((group) => group.selectedUrls.length === 0)).toBe(true);
  });

  it('respects a smaller caller-provided total crawl limit', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/' },
      ...Array.from({ length: 20 }, (_, index) => ({
        loc: `https://example.com/blog/article-${String(index).padStart(2, '0')}`,
      })),
    ], 'https://example.com/', 10);

    expect(plan.selectedUrlCount).toBe(2);
    expect(plan.templates.find((group) => group.key === '/')?.selectedUrls).toEqual([
      'https://example.com/',
    ]);
  });

  it('selects one representative group per template instead of filling the remaining budget', () => {
    const entries = [
      { loc: 'https://example.com/' },
      ...Array.from({ length: 40 }, (_, index) => ({
        loc: `https://example.com/blog/article-${String(index).padStart(3, '0')}`,
      })),
      ...Array.from({ length: 40 }, (_, index) => ({
        loc: `https://example.com/products/item-${String(index).padStart(3, '0')}`,
      })),
    ];
    const plan = createTemplateAuditPlan(entries, 'https://example.com/');

    expect(plan.selectedUrlCount).toBe(3);
    expect(plan.templates.find((group) => group.key === '/blog/:slug')?.selectedUrls.length).toBe(1);
    expect(plan.templates.find((group) => group.key === '/products/:slug')?.selectedUrls.length).toBe(1);
    expect(plan.templates.find((group) => group.key === '/')?.selectedUrls[0]).toBe('https://example.com/');
  });
  it('selects all known locale versions of a representative as one atomic unit', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/' },
      { loc: 'https://example.com/en/' },
      { loc: 'https://example.com/ru/' },
      { loc: 'https://example.com/en/gun-cases.html' },
      { loc: 'https://example.com/ru/gun-cases.html' },
      { loc: 'https://example.com/en/pouch-med.html' },
      { loc: 'https://example.com/ru/pouch-med.html' },
    ], 'https://example.com/', 5);

    expect(plan.templates.find((group) => group.key === '/')?.selectedUrls.sort()).toEqual([
      'https://example.com/',
      'https://example.com/en/',
      'https://example.com/ru/',
    ].sort());
    const productGroup = plan.templates.find((group) => group.key === '/:page.html');
    expect(productGroup?.selectedUrls).toHaveLength(2);
    expect(productGroup?.selectedUrls).toContain('https://example.com/en/gun-cases.html');
    expect(productGroup?.selectedUrls).toContain('https://example.com/ru/gun-cases.html');
    expect(plan.selectedUrlCount).toBe(5);
  });

  it('defers an entire multilingual representative when it cannot fit the remaining budget', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/' },
      { loc: 'https://example.com/en/' },
      { loc: 'https://example.com/ru/' },
      { loc: 'https://example.com/en/category.html' },
      { loc: 'https://example.com/ru/category.html' },
    ], 'https://example.com/', 4);

    expect(plan.selectedUrlCount).toBe(3);
    expect(plan.templates.find((group) => group.key === '/:page.html')?.selectedUrls).toEqual([]);
    expect(plan.templates.find((group) => group.key === '/:page.html')?.selectionReason).toContain('не вмістилася');
  });


  it('does not collapse a single language-looking route into the homepage', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/' },
      { loc: 'https://example.com/it/' },
      { loc: 'https://example.com/products/item-one' },
      { loc: 'https://example.com/products/item-two' },
    ], 'https://example.com/');

    expect(plan.templates.find((group) => group.key === '/')?.selectedUrls).toEqual([
      'https://example.com/',
    ]);
    expect(plan.templates.find((group) => group.key === '/:page')?.candidateUrls).toContain('https://example.com/it/');
  });

  it('recognizes script-qualified locale prefixes when multiple locales are present', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/en/products/helmet' },
      { loc: 'https://example.com/zh-hans/products/helmet' },
    ], 'https://example.com/');

    const productTemplate = plan.templates.find((group) => group.key === '/products/helmet');
    expect(productTemplate?.urlCount).toBe(2);
    expect(productTemplate?.selectedUrls).toHaveLength(2);
  });


  it('does not reselect an hreflang URL from another template during adaptive expansion', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/' },
      { loc: 'https://example.com/products/item-one' },
      { loc: 'https://example.com/products/item-two' },
      { loc: 'https://example.com/services/item-one' },
      { loc: 'https://example.com/services/item-two' },
      { loc: 'https://example.com/services/item-three' },
    ], 'https://example.com/');
    const productTemplate = plan.templates.find((item) => item.key === '/products/:slug')!;
    const serviceTemplate = plan.templates.find((item) => item.key === '/services/:slug')!;
    const sourceUrl = 'https://example.com/products/item-one';
    const hreflangUrl = 'https://example.com/services/item-two';
    const admittedPlan = includeTemplateHreflangGroup(plan, sourceUrl, [hreflangUrl]);
    const selectedUrls = admittedPlan.templates.flatMap((item) => item.selectedUrls);
    const signal = {
      type: 'webpage' as const,
      confidence: 0.8,
      evidence: ['Main content'],
      schemaTypes: [],
      platformHints: [],
      structuralFingerprint: ['main'],
    };
    const result = expandTemplateAuditPlan(
      admittedPlan,
      selectedUrls.map((requestedUrl) => ({ requestedUrl, parsed: { pageTemplateSignal: signal } })),
      selectedUrls,
      admittedPlan.selectedUrlCount,
      25,
    );

    expect(result.promotedUrls).not.toContain(hreflangUrl);
    expect(result.promotedUrls).toContain('https://example.com/services/item-three');
    expect(result.plan.templates.find((item) => item.key === productTemplate.key)?.selectedUrls)
      .toContain(hreflangUrl);
    expect(result.plan.templates.find((item) => item.key === serviceTemplate.key)?.selectedUrls)
      .not.toContain(hreflangUrl);
    expect(result.plan.selectedUrlCount).toBe(new Set(result.plan.templates.flatMap((item) => item.selectedUrls)).size);
  });

  it('stops adaptive sampling after a second representative confirms the same semantic template', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/' },
      ...Array.from({ length: 12 }, (_, index) => ({ loc: `https://example.com/page-${index}.html` })),
    ], 'https://example.com/');
    const group = plan.templates.find((item) => item.key === '/:page.html')!;
    const signal = {
      type: 'article' as const,
      confidence: 0.9,
      evidence: ['Article structure'],
      schemaTypes: ['article'],
      platformHints: [],
      structuralFingerprint: ['article', 'content'],
    };
    const selected = [group.candidateGroups[0]![0]!];
    let currentPlan = plan;

    const firstResult = expandTemplateAuditPlan(
      currentPlan,
      selected.map((requestedUrl) => ({ requestedUrl, parsed: { pageTemplateSignal: signal } })),
      selected,
      currentPlan.selectedUrlCount,
      25,
    );
    expect(firstResult.promotedUrls).toEqual([group.candidateGroups[1]![0]!]);
    currentPlan = firstResult.plan;
    selected.push(group.candidateGroups[1]![0]!);

    const secondResult = expandTemplateAuditPlan(
      currentPlan,
      selected.map((requestedUrl) => ({ requestedUrl, parsed: { pageTemplateSignal: signal } })),
      selected,
      currentPlan.selectedUrlCount,
      25,
    );
    expect(secondResult.promotedUrls).toEqual([]);
    expect(secondResult.plan.templates.find((item) => item.key === '/:page.html')?.detectedSignals).toHaveLength(1);
    expect(secondResult.plan.selectedUrlCount).toBe(3);
  });

  it('does not partially promote a locale group when it cannot fit the remaining budget', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/' },
      { loc: 'https://example.com/en/' },
      { loc: 'https://example.com/ru/' },
      { loc: 'https://example.com/en/item-a.html' },
      { loc: 'https://example.com/ru/item-a.html' },
      { loc: 'https://example.com/en/item-b.html' },
      { loc: 'https://example.com/ru/item-b.html' },
    ], 'https://example.com/', 5);
    const product = plan.templates.find((item) => item.key === '/:page.html')!;
    const selected = product.selectedUrls;
    const signal = {
      type: 'product' as const, confidence: 0.9, evidence: ['Schema.org Product'],
      schemaTypes: ['product'], platformHints: [], structuralFingerprint: ['product-card'],
    };
    const result = expandTemplateAuditPlan(
      plan, selected.map((requestedUrl) => ({ requestedUrl, parsed: { pageTemplateSignal: signal } })),
      selected, 4, 5,
    );
    expect(result.promotedUrls).toEqual([]);
    expect(result.plan.selectedUrlCount).toBe(plan.selectedUrlCount);
  });

});
