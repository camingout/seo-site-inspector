import { describe, expect, it } from 'vitest';
import { createTemplateAuditPlan } from './template-audit.js';

describe('createTemplateAuditPlan', () => {
  it('groups sibling content URLs and selects a bounded representative sample', () => {
    const entries = Array.from({ length: 30 }, (_, index) => ({
      loc: `https://example.com/blog/article-title-${String(index).padStart(2, '0')}`,
      lastmod: `2026-01-${String((index % 28) + 1).padStart(2, '0')}`,
    }));
    const plan = createTemplateAuditPlan(entries, 'https://example.com/');
    expect(plan.inventoryUrlCount).toBe(30);
    expect(plan.templates).toHaveLength(1);
    expect(plan.templates[0]?.key).toBe('/blog/:slug');
    expect(plan.templates[0]?.urlCount).toBe(30);
    expect(plan.templates[0]?.selectedUrls).toHaveLength(5);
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
    expect(plan.templates.find((item) => item.key === '/:category')?.urlCount).toBe(2);
    expect(plan.templates.find((item) => item.key === '/shop/:slug')?.urlCount).toBe(2);
  });

  it('separates flat .html product URLs from non-html category pages', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/moto-helmets' },
      { loc: 'https://example.com/moto-jackets' },
      { loc: 'https://example.com/alpinestars-smx.html' },
      { loc: 'https://example.com/dainese-torque.html' },
      { loc: 'https://example.com/arai-profile.html' },
    ], 'https://example.com/');

    expect(plan.inventoryUrlCount).toBe(5);
    expect(plan.templates.find((item) => item.key === '/:category')?.urlCount).toBe(2);
    expect(plan.templates.find((item) => item.key === '/:product.html')?.urlCount).toBe(3);
    expect(plan.templates.find((item) => item.key === '/:product.html')?.selectedUrls).toHaveLength(3);
  });

  it('keeps .html product templates distinct from non-html URLs at the same nested path', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/catalog/item-one.html' },
      { loc: 'https://example.com/catalog/item-two.html' },
      { loc: 'https://example.com/catalog/brands' },
    ], 'https://example.com/');

    expect(plan.templates.find((item) => item.key === '/catalog/:product.html')?.urlCount).toBe(2);
    expect(plan.templates.find((item) => item.key === '/catalog/brands')?.urlCount).toBe(1);
  });

  it('deduplicates normalized URLs and excludes unrelated hosts', () => {
    const plan = createTemplateAuditPlan([
      { loc: 'https://example.com/page' },
      { loc: 'https://example.com/page' },
      { loc: 'https://other.example/page' },
      { loc: 'not a url' },
    ], 'https://example.com/');
    expect(plan.inventoryUrlCount).toBe(1);
    expect(plan.selectedUrlCount).toBe(1);
  });
});
