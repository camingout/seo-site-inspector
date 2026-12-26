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

  it('retains the family group for contextual evidence without source provenance', () => {
    expect(getIeaEvidenceIndependenceGroups('internal_link_relationships'))
      .toEqual(['internal_link_relationships']);
  });
});
