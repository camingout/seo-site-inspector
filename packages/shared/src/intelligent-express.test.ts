import { describe, expect, it } from 'vitest';
import {
  ieaPageRoleAssessmentSchema,
  ieaSiteTypeAssessmentSchema,
  intelligentExpressAuditResultSchema,
} from './intelligent-express.js';

describe('Intelligent Express Audit contracts', () => {
  it('requires an explicit reason when page-role classification abstains', () => {
    const result = ieaPageRoleAssessmentSchema.safeParse({
      pageUrl: 'https://example.com/',
      selectedRole: 'unknown',
      confidence: 'unsupported',
      normalizedScore: 0,
      candidates: [],
      abstentionReason: null,
      hardGatesPassed: false,
    });

    expect(result.success).toBe(false);
  });

  it('does not allow a selected role when any hard gate failed', () => {
    const result = ieaPageRoleAssessmentSchema.safeParse({
      pageUrl: 'https://example.com/product',
      selectedRole: 'product_detail',
      confidence: 'high',
      normalizedScore: 90,
      candidates: [],
      abstentionReason: null,
      hardGatesPassed: false,
    });

    expect(result.success).toBe(false);
  });

  it('derives mixed site type only from at least two qualifying types', () => {
    const result = ieaSiteTypeAssessmentSchema.safeParse({
      selectedType: 'mixed',
      qualifyingTypes: ['ecommerce', 'service'],
      rules: [],
      samplePageCount: 4,
      inventoryComplete: true,
    });

    expect(result.success).toBe(true);
  });

  it('rejects a numeric confidence field for site type', () => {
    const result = ieaSiteTypeAssessmentSchema.safeParse({
      selectedType: 'ecommerce',
      qualifyingTypes: ['ecommerce'],
      rules: [],
      samplePageCount: 4,
      inventoryComplete: true,
      confidence: 0.9,
    });

    expect(result.success).toBe(false);
  });

  it('enforces the strict 25-page selection and analysis ceiling', () => {
    const result = intelligentExpressAuditResultSchema.safeParse({
      schemaVersion: '1.0',
      policyVersion: 'iea-policy-v1',
      matrixVersion: 'iea-matrix-v1',
      generatedAt: '2026-12-24T00:00:00.000Z',
      outcome: 'completed',
      provisional: false,
      inventory: {
        discoveredHtmlUrlCount: 50,
        eligibleObservedUrlCount: 30,
        selectedUrlCount: 26,
        analyzedUrlCount: 26,
        inventoryComplete: true,
        skippedHreflangGroupCount: 0,
      },
      siteType: {
        selectedType: 'unknown',
        qualifyingTypes: [],
        rules: [],
        samplePageCount: 0,
        inventoryComplete: true,
      },
      pageRoles: [],
      roleCoverage: [],
      findings: [],
      limitations: [],
    });

    expect(result.success).toBe(false);
  });
});
