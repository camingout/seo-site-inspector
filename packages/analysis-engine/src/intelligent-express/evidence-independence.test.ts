import { describe, expect, it } from 'vitest';
import { getIeaEvidenceIndependenceGroups } from './fact-identity.js';

describe('IEA evidence independence groups', () => {
  it('keeps structured-only facts in the structured markup group', () => {
    expect(getIeaEvidenceIndependenceGroups('role_specific_content_facts', ['json_ld']))
      .toEqual(['structured_markup']);
  });

  it('keeps visible-only facts in the visible main-content group', () => {
    expect(getIeaEvidenceIndependenceGroups('role_specific_content_facts', ['main_content']))
      .toEqual(['visible_main_content']);
  });

  it('preserves both independent source groups when one fact is observed in both representations', () => {
    expect(getIeaEvidenceIndependenceGroups(
      'role_specific_content_facts',
      ['json_ld', 'main_content'],
    )).toEqual(['structured_markup', 'visible_main_content']);
  });

  it('does not treat duplicate structured formats as independent groups', () => {
    expect(getIeaEvidenceIndependenceGroups(
      'role_specific_content_facts',
      ['json_ld', 'microdata', 'rdfa'],
    )).toEqual(['structured_markup']);
  });

  it('does not infer independent sources for role facts with missing provenance', () => {
    expect(getIeaEvidenceIndependenceGroups('role_specific_content_facts'))
      .toEqual(['unattributed_role_specific_content_facts']);
  });

  it('treats structured semantic facts as structured markup even without explicit provenance', () => {
    expect(getIeaEvidenceIndependenceGroups('structured_semantic_data'))
      .toEqual(['structured_markup']);
  });

  it('retains both groups when main-content semantics are also present in structured markup', () => {
    expect(getIeaEvidenceIndependenceGroups(
      'main_content_semantics',
      ['json_ld', 'main_content'],
    )).toEqual(['structured_markup', 'visible_main_content']);
  });

  it('retains the family group for contextual evidence without source provenance', () => {
    expect(getIeaEvidenceIndependenceGroups('internal_link_relationships'))
      .toEqual(['internal_link_relationships']);
  });
});
