import { describe, expect, it } from 'vitest';
import {
  IEA_FACT_OWNERSHIP_POLICY_VERSION,
  createIeaFactIdentity,
  getIeaFactOwnership,
} from './fact-identity.js';

describe('IEA fact ownership and identity', () => {
  it('exposes a versioned family ownership map without scoring values', () => {
    expect(IEA_FACT_OWNERSHIP_POLICY_VERSION).toBe('2026-12-24.v1');
    expect(getIeaFactOwnership('offer_price')).toBe('role_specific_content_facts');
    expect(getIeaFactOwnership('breadcrumb_target')).toBe('breadcrumb_hierarchy_context');
    expect(getIeaFactOwnership('main_content_link_target')).toBe('internal_link_relationships');
    expect(getIeaFactOwnership('url_language_prefix')).toBe('url_path_structure');
    expect(getIeaFactOwnership('repeated_meaningful_template_structure')).toBe('inactive');
    expect(getIeaFactOwnership('unassigned_predicate')).toBeNull();
  });

  it('normalizes values and produces source-independent fact identity', () => {
    const visible = createIeaFactIdentity({
      scope: 'page',
      subject: 'https://example.com/item',
      predicate: 'offer_price',
      value: '  USD  25.00 ',
    });
    const structured = createIeaFactIdentity({
      scope: 'page',
      subject: 'https://example.com/item',
      predicate: 'offer_price',
      value: 'usd 25.00',
    });

    expect(visible).toEqual(structured);
  });

  it('groups different values for one subject and predicate as one contradiction', () => {
    const visible = createIeaFactIdentity({
      scope: 'page',
      subject: 'https://example.com/item',
      predicate: 'offer_price',
      value: '25.00',
    });
    const structured = createIeaFactIdentity({
      scope: 'page',
      subject: 'https://example.com/item',
      predicate: 'offer_price',
      value: '29.00',
    });

    expect(visible.factKey).not.toBe(structured.factKey);
    expect(visible.contradictionKey).toBe(structured.contradictionKey);
  });

  it('keeps distinct entities and scopes separate', () => {
    const first = createIeaFactIdentity({
      scope: 'page',
      subject: 'https://example.com/item-a',
      predicate: 'product_name',
      value: 'Helmet',
    });
    const second = createIeaFactIdentity({
      scope: 'page',
      subject: 'https://example.com/item-b',
      predicate: 'product_name',
      value: 'Helmet',
    });
    const siteEntity = createIeaFactIdentity({
      scope: 'site_entity',
      subject: 'https://example.com',
      predicate: 'organization_identity',
      value: 'Example Ltd',
    });

    expect(first.factKey).not.toBe(second.factKey);
    expect(first.contradictionKey).not.toBe(second.contradictionKey);
    expect(siteEntity.factKey).not.toBe(createIeaFactIdentity({
      scope: 'page',
      subject: 'https://example.com',
      predicate: 'organization_identity',
      value: 'Example Ltd',
    }).factKey);
  });

  it('rejects empty subjects and predicates', () => {
    expect(() => createIeaFactIdentity({
      scope: 'page',
      subject: ' ',
      predicate: 'offer_price',
      value: '25',
    })).toThrow('non-empty subject and predicate');
  });
});
