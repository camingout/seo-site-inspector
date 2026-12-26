import { describe, expect, it } from 'vitest';
import {
  IEA_FACT_OWNERSHIP_POLICY_VERSION,
  createIeaFactIdentity,
  getIeaFactOwnership,
  getIeaEvidenceIndependenceGroups,
  getIeaEvidenceFamilyCalibration,
  isIeaQualifyingEvidenceFamily,
} from './fact-identity.js';

describe('IEA fact ownership and identity', () => {
  it('exposes a versioned family ownership map without scoring values', () => {
    expect(IEA_FACT_OWNERSHIP_POLICY_VERSION).toBe('2026-12-26.v5');
    expect(getIeaFactOwnership('offer_price')).toBe('role_specific_content_facts');
    expect(getIeaFactOwnership('breadcrumb_target')).toBe('breadcrumb_hierarchy_context');
    expect(getIeaFactOwnership('main_content_link_target')).toBe('internal_link_relationships');
    expect(getIeaFactOwnership('url_language_prefix')).toBe('url_path_structure');
    expect(getIeaFactOwnership('repeated_meaningful_template_structure')).toBe('inactive');
    expect(getIeaFactOwnership('unassigned_predicate')).toBeNull();
  });

  it('separates qualifying evidence from contextual corroboration', () => {
    expect(isIeaQualifyingEvidenceFamily('structured_semantic_data')).toBe(true);
    expect(isIeaQualifyingEvidenceFamily('main_content_semantics')).toBe(true);
    expect(isIeaQualifyingEvidenceFamily('role_specific_content_facts')).toBe(true);
    expect(isIeaQualifyingEvidenceFamily('breadcrumb_hierarchy_context')).toBe(false);
    expect(isIeaQualifyingEvidenceFamily('internal_link_relationships')).toBe(false);
    expect(isIeaQualifyingEvidenceFamily('url_path_structure')).toBe(false);
    expect(getIeaEvidenceFamilyCalibration('url_path_structure')).toEqual({
      use: 'supporting_only',
      independenceGroup: 'url_path_structure',
    });
  });

  it('does not count facts from the same structured markup as independent evidence', () => {
    expect(getIeaEvidenceIndependenceGroups('structured_semantic_data', ['json_ld']))
      .toEqual(['structured_markup']);
    expect(getIeaEvidenceIndependenceGroups('role_specific_content_facts', ['json_ld']))
      .toEqual(['structured_markup']);
    expect(getIeaEvidenceIndependenceGroups('role_specific_content_facts', ['microdata']))
      .toEqual(['structured_markup']);
    expect(getIeaEvidenceIndependenceGroups('role_specific_content_facts', ['json_ld', 'microdata']))
      .toEqual(['structured_markup']);
  });

  it('keeps visible main-content evidence independent from structured markup', () => {
    expect(getIeaEvidenceIndependenceGroups('main_content_semantics'))
      .toEqual(['visible_main_content']);
    expect(getIeaEvidenceIndependenceGroups('role_specific_content_facts', ['main_content']))
      .toEqual(['visible_main_content']);
    expect(getIeaEvidenceIndependenceGroups('role_specific_content_facts', ['dom_structure']))
      .toEqual(['visible_dom_structure']);
    expect(getIeaEvidenceIndependenceGroups('structured_semantic_data', ['json_ld']))
      .not.toBe(getIeaEvidenceIndependenceGroups('main_content_semantics'));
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

  it('preserves case-sensitive URL paths while normalizing URL hosts', () => {
    const upperPath = createIeaFactIdentity({
      scope: 'page',
      subject: 'https://example.com/',
      predicate: 'main_content_link_target',
      value: 'https://EXAMPLE.com/Products/Helmet',
    });
    const lowerPath = createIeaFactIdentity({
      scope: 'page',
      subject: 'https://example.com/',
      predicate: 'main_content_link_target',
      value: 'https://example.com/products/helmet',
    });
    const sameUrlDifferentHostCase = createIeaFactIdentity({
      scope: 'page',
      subject: 'https://example.com/',
      predicate: 'main_content_link_target',
      value: 'https://example.COM/Products/Helmet',
    });

    expect(upperPath.factKey).not.toBe(lowerPath.factKey);
    expect(upperPath.factKey).toBe(sameUrlDifferentHostCase.factKey);
    expect(upperPath.contradictionKey).toBeNull();
  });

  it('preserves case-sensitive parent URL path segments', () => {
    const upper = createIeaFactIdentity({
      scope: 'page',
      subject: 'https://example.com/Products/Helmet',
      predicate: 'url_directory',
      value: 'Products',
    });
    const lower = createIeaFactIdentity({
      scope: 'page',
      subject: 'https://example.com/Products/Helmet',
      predicate: 'url_directory',
      value: 'products',
    });

    expect(upper.factKey).not.toBe(lower.factKey);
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

  it('does not treat multi-valued facts as contradictions', () => {
    const first = createIeaFactIdentity({
      scope: 'page', subject: 'https://example.com/', predicate: 'schema_type', value: 'WebPage',
    });
    const second = createIeaFactIdentity({
      scope: 'page', subject: 'https://example.com/', predicate: 'schema_type', value: 'Organization',
    });
    expect(first.factKey).not.toBe(second.factKey);
    expect(first.contradictionKey).toBeNull();
    expect(second.contradictionKey).toBeNull();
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
