import { describe, expect, it } from 'vitest';
import { selectIeaRoleRepresentatives, type IeaRepresentativePageInput } from './representative-selector.js';

function page(overrides: Partial<IeaRepresentativePageInput> = {}): IeaRepresentativePageInput {
  return {
    pageUrl: 'https://example.com/service-a',
    roleAssessment: {
      selectedRole: 'service_detail',
      confidence: 'high',
      normalizedScore: 88,
      hardGatesPassed: true,
    },
    completeness: {
      document: 'complete',
      structuredData: 'complete',
      mainContent: 'complete',
    },
    ...overrides,
  };
}

describe('selectIeaRoleRepresentatives', () => {
  it('selects one representative per qualified role and prefers complete, stronger evidence', () => {
    const result = selectIeaRoleRepresentatives([
      page({ pageUrl: 'https://example.com/service-b', roleAssessment: { selectedRole: 'service_detail', confidence: 'medium', normalizedScore: 72, hardGatesPassed: true } }),
      page({ pageUrl: 'https://example.com/service-a', roleAssessment: { selectedRole: 'service_detail', confidence: 'high', normalizedScore: 88, hardGatesPassed: true } }),
      page({ pageUrl: 'https://example.com/article', roleAssessment: { selectedRole: 'article', confidence: 'medium', normalizedScore: 70, hardGatesPassed: true } }),
    ]);

    expect(result.roleSelections.find((item) => item.role === 'service_detail')?.representativeUrl)
      .toBe('https://example.com/service-a');
    expect(result.roleSelections.find((item) => item.role === 'article')?.status).toBe('selected');
    expect(result.selectedUrls).toHaveLength(2);
  });

  it('prefers complete extraction before a higher role score', () => {
    const result = selectIeaRoleRepresentatives([
      page({
        pageUrl: 'https://example.com/service-a',
        roleAssessment: { selectedRole: 'service_detail', confidence: 'high', normalizedScore: 96, hardGatesPassed: true },
        completeness: { document: 'partial', structuredData: 'partial', mainContent: 'partial' },
      }),
      page({
        pageUrl: 'https://example.com/service-b',
        roleAssessment: { selectedRole: 'service_detail', confidence: 'medium', normalizedScore: 70, hardGatesPassed: true },
      }),
    ]);

    expect(result.roleSelections.find((item) => item.role === 'service_detail')?.representativeUrl)
      .toBe('https://example.com/service-b');
  });

  it('includes every observed hreflang counterpart atomically', () => {
    const result = selectIeaRoleRepresentatives([
      page({ pageUrl: 'https://example.com/uk/service', hreflangGroupId: 'service-main' }),
      page({
        pageUrl: 'https://example.com/ru/service',
        hreflangGroupId: 'service-main',
        roleAssessment: { selectedRole: 'service_detail', confidence: 'medium', normalizedScore: 75, hardGatesPassed: true },
      }),
    ]);

    expect(result.selectedUrls).toEqual([
      'https://example.com/ru/service',
      'https://example.com/uk/service',
    ]);
    expect(result.roleSelections.find((item) => item.role === 'service_detail')?.selectedGroupUrls)
      .toHaveLength(2);
  });

  it('does not select low-confidence, unknown, or hard-gate-failing role results', () => {
    const result = selectIeaRoleRepresentatives([
      page({ roleAssessment: { selectedRole: 'service_detail', confidence: 'low', normalizedScore: 61, hardGatesPassed: false } }),
      page({ pageUrl: 'https://example.com/unknown', roleAssessment: { selectedRole: 'unknown', confidence: 'unsupported', normalizedScore: 20, hardGatesPassed: false } }),
    ]);

    expect(result.roleSelections.find((item) => item.role === 'service_detail')?.status).toBe('no_qualified_page');
    expect(result.selectedUrls).toEqual([]);
  });

  it('keeps selection within the strict 25-URL budget and skips an oversized language group', () => {
    const pages = Array.from({ length: 26 }, (_, index) => page({
      pageUrl: `https://example.com/service-${index + 1}`,
      roleAssessment: { selectedRole: 'service_detail', confidence: 'high', normalizedScore: 90, hardGatesPassed: true },
      hreflangGroupId: index === 0 ? 'oversized' : null,
    }));
    const result = selectIeaRoleRepresentatives(pages);

    expect(result.selectedUrls.length).toBeLessThanOrEqual(25);
    expect(result.roleSelections.find((item) => item.role === 'service_detail')?.status).toBe('selected');
    expect(result.roleSelections.find((item) => item.role === 'service_detail')?.representativeUrl)
      .toBe('https://example.com/service-2');
    expect(result.skippedHreflangGroupCount).toBe(1);
  });

  it('uses stable URL ordering for otherwise equal candidates and de-duplicates inventory URLs', () => {
    const result = selectIeaRoleRepresentatives([
      page({ pageUrl: 'https://example.com/z-service' }),
      page({ pageUrl: 'https://example.com/a-service' }),
      page({ pageUrl: 'https://example.com/a-service' }),
    ]);

    expect(result.roleSelections.find((item) => item.role === 'service_detail')?.representativeUrl)
      .toBe('https://example.com/a-service');
    expect(result.selectedUrls).toEqual(['https://example.com/a-service']);
  });
});
