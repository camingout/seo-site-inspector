import { describe, expect, it } from 'vitest';
import type { CheckResult } from '@seo-inspector/checks-engine';
import type { HealthScoreResult } from '@seo-inspector/scoring-engine';
import { generateSeoAuditReport } from './report.js';

const healthScore: HealthScoreResult = {
  version: '1.0',
  overallScore: 82,
  coverage: 90,
  applicableWeight: 100,
  testedWeight: 90,
  criticalIssues: 1,
  modules: [],
  explanation: 'Оцінка 82/100.',
};

function check(overrides: Partial<CheckResult> = {}): CheckResult {
  return {
    check: 'missing_title',
    category: 'metadata',
    scope: 'page',
    severity: 'error',
    status: 'failed',
    url: 'https://example.com/a/',
    message: 'Відсутній Title',
    recommendation: 'Додайте Title',
    evidence: { title: null },
    ruleVersion: '1.0',
    ...overrides,
  };
}

const audit = {
  id: 'audit-1',
  siteUrl: 'https://example.com/',
  startedAt: '2026-12-18T00:00:00.000Z',
  completedAt: '2026-12-18T00:01:00.000Z',
  totalPages: 3,
  discoveredUrls: 4,
  crawledPages: 3,
};

describe('generateSeoAuditReport', () => {
  it('groups repeated failures by rule and retains unique URLs and evidence', () => {
    const results = [
      check(),
      check({ url: 'https://example.com/b/', evidence: { title: '' } }),
      check({ status: 'passed', url: 'https://example.com/c/' }),
      check({ status: 'skipped', check: 'missing_h1' }),
      check({ status: 'insufficient_data', check: 'missing_canonical' }),
    ];

    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: results,
      healthScore,
    });

    expect(report.summary).toEqual({
      totalChecks: 5,
      passedChecks: 1,
      failedChecks: 2,
      skippedChecks: 1,
      insufficientDataChecks: 1,
      criticalProblemChecks: 0,
      seriousProblemChecks: 2,
      recommendationChecks: 0,
      heuristicSignalChecks: 0,
      coverageNoteChecks: 1,
      informationChecks: 2,
      findingGroups: 2,
      affectedPages: 2,
    });
    const titleFinding = report.findings.find((finding) => finding.check === 'missing_title');
    expect(titleFinding?.occurrences).toBe(2);
    expect(titleFinding?.affectedUrls).toEqual([
      'https://example.com/a/',
      'https://example.com/b/',
    ]);
    expect(titleFinding?.evidence).toHaveLength(2);
    expect(report.recommendations).toHaveLength(2);
    expect(report.healthScore).toBe(healthScore);
  });

  it('normalizes report severity from the shared result class', () => {
    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [
        check({
          check: 'hreflang_reciprocity',
          category: 'internationalization',
          severity: 'warning',
          message: 'Hreflang alternate is not reciprocal',
        }),
        check({
          check: 'generic_critical_check',
          severity: 'warning',
          classification: {
            resultClass: 'critical_problem',
            confidence: 'high',
            visibility: 'main',
            guidance: { source: 'internal' },
          },
        }),
        check({
          check: 'missing_meta_description',
          severity: 'error',
        }),
        check({
          check: 'title_quality',
          severity: 'error',
        }),
      ],
      healthScore,
    });

    expect(
      report.findings.find((finding) => finding.check === 'hreflang_reciprocity')?.severity,
    ).toBe('error');
    expect(
      report.findings.find((finding) => finding.check === 'generic_critical_check')?.severity,
    ).toBe('critical');
    expect(
      report.actionableIssues.find((issue) =>
        issue.checks.includes('hreflang_reciprocity'),
      )?.severity,
    ).toBe('error');
    expect(
      report.findings.find((finding) => finding.check === 'missing_meta_description')?.severity,
    ).toBe('recommendation');
    expect(
      report.findings.find((finding) => finding.check === 'title_quality')?.severity,
    ).toBe('notice');
  });

  it('counts only confirmed problems as affected pages', () => {
    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [
        check({ url: 'https://example.com/title/' }),
        check({
          check: 'missing_h1',
          severity: 'warning',
          url: 'https://example.com/heading/',
        }),
        check({
          check: 'html_extraction_incomplete',
          severity: 'warning',
          url: 'https://example.com/partial/',
        }),
      ],
      healthScore,
    });

    expect(report.summary.affectedPages).toBe(1);
    expect(report.actionableIssues.map((issue) => issue.disposition)).toContain('coverage_note');
    expect(report.actionableIssues.map((issue) => issue.disposition)).toContain('recommendation');
  });

  it('retains every evidence item when several source pages link to the same target', () => {
    const targetUrl = 'https://example.com/missing/';
    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [
        check({
          check: 'internal_link_broken',
          scope: 'link',
          url: targetUrl,
          evidence: {
            sourceUrl: 'https://example.com/a/',
            targetUrl,
            anchorTexts: ['Каталог'],
            occurrences: 1,
          },
        }),
        check({
          check: 'internal_link_broken',
          scope: 'link',
          url: targetUrl,
          evidence: {
            sourceUrl: 'https://example.com/b/',
            targetUrl,
            anchorTexts: ['Детальніше'],
            occurrences: 2,
          },
        }),
      ],
      healthScore,
    });

    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.occurrences).toBe(2);
    expect(report.findings[0]?.affectedUrls).toEqual([targetUrl]);
    expect(report.findings[0]?.evidence).toHaveLength(2);
    expect(report.findings[0]?.evidence.map((item) => item.evidence.sourceUrl)).toEqual([
      'https://example.com/a/',
      'https://example.com/b/',
    ]);
  });

  it('keeps incomplete link diagnostics out of failed-check counts', () => {
    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [
        check({
          check: 'internal_link_not_crawled',
          category: 'internal links',
          scope: 'link',
          severity: 'notice',
          status: 'insufficient_data',
          url: 'https://example.com/not-crawled/',
          message: 'Не вдалося перевірити ціль внутрішнього посилання',
          recommendation: 'Ціль не була перевірена в межах цього обходу.',
          evidence: {
            sourceUrl: 'https://example.com/a/',
            targetUrl: 'https://example.com/not-crawled/',
          },
        }),
        check({
          check: 'internal_link_target_unverified',
          category: 'internal links',
          scope: 'link',
          severity: 'notice',
          status: 'insufficient_data',
          url: 'https://example.com/robots-unavailable/',
          message: 'Не вдалося перевірити дозвіл robots.txt для цільового URL',
          recommendation: 'Повторіть перевірку, коли robots.txt стане доступним.',
          evidence: {
            sourceUrl: 'https://example.com/b/',
            targetUrl: 'https://example.com/robots-unavailable/',
          },
        }),
        check({
          check: 'missing_canonical',
          status: 'insufficient_data',
          url: 'https://example.com/no-canonical-data/',
        }),
      ],
      healthScore,
    });

    expect(report.findings).toHaveLength(3);
    expect(report.findings.map((finding) => finding.check)).toEqual(
      expect.arrayContaining([
        'missing_canonical',
        'internal_link_not_crawled',
        'internal_link_target_unverified',
      ]),
    );
    expect(report.summary).toMatchObject({
      totalChecks: 3,
      failedChecks: 0,
      insufficientDataChecks: 3,
      criticalProblemChecks: 0,
      seriousProblemChecks: 0,
      recommendationChecks: 0,
      heuristicSignalChecks: 0,
      coverageNoteChecks: 3,
      informationChecks: 0,
      findingGroups: 3,
      affectedPages: 0,
    });
    expect(report.recommendations).toHaveLength(3);
    expect(report.findings.filter((finding) => finding.scope === 'link')).toHaveLength(2);
  });

  it('groups findings only when they share an explicit root cause ID', () => {
    const sharedRootCauseId = 'http-target:https://example.com/missing/';
    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [
        check({
          check: 'seo_relationship_canonical_target_http_error',
          url: 'https://example.com/source-a/',
          evidence: {
            rootCauseId: sharedRootCauseId,
            confidence: 'confirmed',
            relationshipRole: 'consequence',
          },
        }),
        check({
          check: 'seo_relationship_hreflang_target_http_error',
          url: 'https://example.com/source-b/',
          evidence: {
            rootCauseId: sharedRootCauseId,
            confidence: 'confirmed',
            relationshipRole: 'consequence',
          },
        }),
        check({
          check: 'seo_relationship_language_conflict',
          url: 'https://example.com/unrelated/',
          evidence: { confidence: 'confirmed', relationshipRole: 'adjacent' },
        }),
      ],
      healthScore,
    });

    expect(report.relationshipRootCauses).toEqual([
      {
        id: sharedRootCauseId,
        confidence: 'confirmed',
        findingCount: 2,
        affectedUrls: ['https://example.com/source-a/', 'https://example.com/source-b/'],
        findings: [
          {
            check: 'seo_relationship_canonical_target_http_error',
            message: 'Відсутній Title',
            relationshipRoles: ['consequence'],
            affectedUrls: ['https://example.com/source-a/'],
          },
          {
            check: 'seo_relationship_hreflang_target_http_error',
            message: 'Відсутній Title',
            relationshipRoles: ['consequence'],
            affectedUrls: ['https://example.com/source-b/'],
          },
        ],
      },
    ]);
  });

  it('prioritizes severity before affected page count', () => {
    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [
        check({ check: 'many_warnings', severity: 'warning', url: 'https://example.com/a/' }),
        check({ check: 'critical_rule', severity: 'critical', url: 'https://example.com/b/' }),
      ],
      healthScore,
    });

    expect(report.findings.map((finding) => finding.check)).toEqual([
      'critical_rule',
      'many_warnings',
    ]);
  });

  it('keeps separate groups when recommendations or messages differ', () => {
    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [
        check(),
        check({ url: 'https://example.com/b/', recommendation: 'Перепишіть Title' }),
      ],
      healthScore,
    });

    expect(report.findings).toHaveLength(2);
  });

  it('exposes sitemap coverage metrics even when the check passes and creates no finding', () => {
    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [
        check({
          check: 'sitemap_discovered_url_coverage',
          category: 'sitemap',
          scope: 'site',
          severity: 'notice',
          status: 'passed',
          message: 'Усі виявлені URL присутні в sitemap',
          recommendation: null,
          evidence: {
            discoveredUrlCount: 12,
            inSitemapCount: 12,
            missingFromSitemapCount: 0,
            missingFromSitemapPercent: 0,
            missingUrls: [],
            missingUrlsTruncated: false,
            coverageComplete: true,
          },
        }),
      ],
      healthScore,
    });

    expect(report.findings).toEqual([]);
    expect(report.sitemapCoverage).toEqual({
      status: 'passed',
      discoveredUrlCount: 12,
      inSitemapCount: 12,
      missingFromSitemapCount: 0,
      missingFromSitemapPercent: 0,
      missingUrls: [],
      missingUrlsTruncated: false,
      coverageComplete: true,
    });
  });

  it('classifies findings only against checked Template Deep Audit representatives', () => {
    const templateAudit = {
      inventoryUrlCount: 60,
      selectedUrlCount: 3,
      checkedUrlCount: 3,
      templates: [
        {
          key: '/product/:slug',
          label: 'Product',
          urlCount: 60,
          selectedUrls: [
            'https://example.com/product/a/',
            'https://example.com/product/b/',
            'https://example.com/product/c/',
          ],
          checkedUrls: [
            'https://example.com/product/a/',
            'https://example.com/product/b/',
            'https://example.com/product/c/',
          ],
          checkedUrlCount: 3,
          selectionReason: 'Representative group',
        },
      ],
    };
    const templateAuditInput = {
      ...audit,
      auditType: 'template_deep' as const,
      templateAudit,
    };
    const generatedAt = '2026-12-18T00:02:00.000Z';

    const confirmed = generateSeoAuditReport({
      audit: templateAuditInput,
      generatedAt,
      checkResults: templateAudit.templates[0]!.checkedUrls.map((url) => check({ url })),
      healthScore,
    });
    expect(confirmed.findings[0]?.templateAssessment).toEqual({
      classification: 'likely_systemic_problem',
      templateKeys: ['/product/:slug'],
      matchedRepresentativeCount: 3,
      checkedRepresentativeCount: 3,
    });

    const likely = generateSeoAuditReport({
      audit: templateAuditInput,
      generatedAt,
      checkResults: templateAudit.templates[0]!.checkedUrls.slice(0, 2).map((url) =>
        check({ url }),
      ),
      healthScore,
    });
    expect(likely.findings[0]?.templateAssessment?.classification).toBe('likely_systemic_problem');

    const individual = generateSeoAuditReport({
      audit: templateAuditInput,
      generatedAt,
      checkResults: [check({ url: templateAudit.templates[0]!.checkedUrls[0]! })],
      healthScore,
    });
    expect(individual.findings[0]?.templateAssessment?.classification).toBe('individual_url_issue');

    const fullAudit = generateSeoAuditReport({
      audit,
      generatedAt,
      checkResults: [check()],
      healthScore,
    });
    expect(fullAudit.findings[0]?.templateAssessment).toBeUndefined();
  });

  it('keeps locale variants together when their HTML signals differ', () => {
    const englishOne = 'https://example.com/en/product/chain/';
    const ukrainianOne = 'https://example.com/uk/product/chain/';
    const englishTwo = 'https://example.com/en/product/helmet/';
    const ukrainianTwo = 'https://example.com/uk/product/helmet/';
    const templateAudit = {
      inventoryUrlCount: 4,
      selectedUrlCount: 4,
      checkedUrlCount: 4,
      templates: [
        {
          key: '/product/:slug',
          label: 'Product',
          urlCount: 4,
          selectedUrls: [englishOne, ukrainianOne, englishTwo, ukrainianTwo],
          checkedUrls: [englishOne, ukrainianOne, englishTwo, ukrainianTwo],
          checkedUrlCount: 4,
          representativeGroups: [
            [englishOne, ukrainianOne],
            [englishTwo, ukrainianTwo],
          ],
          selectionReason: 'Complete hreflang groups',
          detectedSignals: [
            {
              key: 'product-schema-fingerprint',
              type: 'product',
              confidence: 0.92,
              evidence: ['Schema.org Product'],
              representativeUrls: [englishOne, englishTwo],
            },
            {
              key: 'webpage-structural-fingerprint',
              type: 'webpage',
              confidence: 0.61,
              evidence: ['Generic page structure'],
              representativeUrls: [ukrainianOne, ukrainianTwo],
            },
          ],
        },
      ],
    };

    const report = generateSeoAuditReport({
      audit: { ...audit, auditType: 'template_deep', templateAudit },
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [check({ url: englishOne })],
      healthScore,
    });

    expect(report.findings[0]?.templateAssessment).toEqual({
      classification: 'individual_url_issue',
      templateKeys: ['/product/:slug'],
      matchedRepresentativeCount: 1,
      checkedRepresentativeCount: 2,
    });
  });

  it('does not combine different HTML signal groups into one systemic template finding', () => {
    const firstUrl = 'https://example.com/page-one/';
    const secondUrl = 'https://example.com/page-two/';
    const templateAudit = {
      inventoryUrlCount: 20,
      selectedUrlCount: 2,
      checkedUrlCount: 2,
      templates: [
        {
          key: '/:page',
          label: 'Flat page',
          urlCount: 20,
          selectedUrls: [firstUrl, secondUrl],
          checkedUrls: [firstUrl, secondUrl],
          checkedUrlCount: 2,
          selectionReason: 'Representative group',
          detectedSignals: [
            {
              type: 'article',
              confidence: 0.91,
              evidence: ['Schema.org Article'],
              representativeUrls: [firstUrl],
            },
            {
              type: 'product',
              confidence: 0.88,
              evidence: ['Schema.org Product', 'product gallery'],
              representativeUrls: [secondUrl],
            },
          ],
        },
      ],
    };

    const report = generateSeoAuditReport({
      audit: { ...audit, auditType: 'template_deep', templateAudit },
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [check({ url: firstUrl }), check({ url: secondUrl })],
      healthScore,
    });

    expect(report.findings[0]?.templateAssessment).toEqual({
      classification: 'individual_url_issue',
      templateKeys: ['/:page'],
      matchedRepresentativeCount: 2,
      checkedRepresentativeCount: 2,
    });
  });

  it('deduplicates checked representatives shared by template groups', () => {
    const sharedUrl = 'https://example.com/shared/';
    const firstUrl = 'https://example.com/first/';
    const secondUrl = 'https://example.com/second/';
    const templateAudit = {
      inventoryUrlCount: 3,
      selectedUrlCount: 3,
      checkedUrlCount: 3,
      templates: [
        {
          key: '/first-template',
          label: 'First template',
          urlCount: 2,
          selectedUrls: [sharedUrl, firstUrl],
          checkedUrls: [sharedUrl, firstUrl],
          checkedUrlCount: 2,
          selectionReason: 'Representative group',
        },
        {
          key: '/second-template',
          label: 'Second template',
          urlCount: 2,
          selectedUrls: [sharedUrl, secondUrl],
          checkedUrls: [sharedUrl, secondUrl],
          checkedUrlCount: 2,
          selectionReason: 'Representative group',
        },
      ],
    };

    const report = generateSeoAuditReport({
      audit: { ...audit, auditType: 'template_deep', templateAudit },
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [sharedUrl, firstUrl, secondUrl].map((url) => check({ url })),
      healthScore,
    });

    expect(report.findings[0]?.templateAssessment).toMatchObject({
      classification: 'likely_systemic_problem',
      matchedRepresentativeCount: 3,
      checkedRepresentativeCount: 3,
    });
  });

  it('does not assess findings outside selected representatives or site-scoped findings', () => {
    const firstUrl = 'https://example.com/selected-a/';
    const secondUrl = 'https://example.com/selected-b/';
    const outsideUrl = 'https://example.com/not-selected/';
    const templateAudit = {
      inventoryUrlCount: 3,
      selectedUrlCount: 2,
      checkedUrlCount: 2,
      templates: [
        {
          key: '/:page',
          label: 'Flat page',
          urlCount: 3,
          selectedUrls: [firstUrl, secondUrl],
          checkedUrls: [firstUrl, secondUrl],
          checkedUrlCount: 2,
          selectionReason: 'Representative group',
        },
      ],
    };

    const report = generateSeoAuditReport({
      audit: { ...audit, auditType: 'template_deep', templateAudit },
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [
        check({ url: outsideUrl }),
        check({ scope: 'site', url: 'https://example.com/' }),
      ],
      healthScore,
    });

    expect(report.findings).toHaveLength(2);
    expect(report.findings.every((finding) => finding.templateAssessment === undefined)).toBe(true);
  });

  it('returns a valid empty report when no checks were executed', () => {
    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [],
      healthScore,
    });

    expect(report.summary.totalChecks).toBe(0);
    expect(report.findings).toEqual([]);
    expect(report.recommendations).toEqual([]);
  });

  it('counts only page-scoped URLs as affected pages', () => {
    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [
        check({ scope: 'site', url: 'https://example.com/' }),
        check({ scope: 'page', url: 'https://example.com/a/' }),
        check({ scope: 'page', url: 'https://example.com/b/' }),
      ],
      healthScore,
    });

    expect(report.summary.affectedPages).toBe(2);
    expect(report.summary.failedChecks).toBe(3);
    expect(report.summary.findingGroups).toBe(2);
  });

  it('rejects invalid audit page counts', () => {
    expect(() =>
      generateSeoAuditReport({
        audit: { ...audit, totalPages: -1 },
        generatedAt: '2026-12-18T00:02:00.000Z',
        checkResults: [],
        healthScore,
      }),
    ).toThrow(RangeError);
  });

  it('creates one actionable issue with a representative URL and similar pages', () => {
    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [
        check({ url: 'https://example.com/a/', evidence: { mainCount: 2 } }),
        check({ url: 'https://example.com/b/', evidence: { mainCount: 2 } }),
        check({ url: 'https://example.com/c/', evidence: { mainCount: 2 } }),
      ],
      healthScore,
    });

    expect(report.actionableIssues).toHaveLength(1);
    expect(report.actionableIssues[0]).toMatchObject({
      title: 'Відсутній Title',
      representativeUrl: 'https://example.com/a/',
      similarUrls: ['https://example.com/b/', 'https://example.com/c/'],
      affectedUrlCount: 3,
      disposition: 'problem',
      observationConfidence: 'confirmed',
      causeConfidence: 'unknown',
      causeNote: 'Проблему на цій сторінці підтверджено, але її першопричину не встановлено.',
    });
    expect(report.actionableIssues[0]?.evidence).toHaveLength(3);
  });

  it('labels repeated symptoms as a CMS/template hypothesis', () => {
    const urls = ['https://example.com/one/', 'https://example.com/two/'];
    const templateAudit = {
      inventoryUrlCount: 20,
      selectedUrlCount: 2,
      checkedUrlCount: 2,
      templates: [
        {
          key: '/:page',
          label: 'Unclassified pages',
          urlCount: 20,
          selectedUrls: urls,
          checkedUrls: urls,
          checkedUrlCount: 2,
          selectionReason: 'Representative sample',
        },
      ],
    };
    const report = generateSeoAuditReport({
      audit: { ...audit, auditType: 'template_deep', templateAudit },
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: urls.map((url) => check({ url })),
      healthScore,
    });

    expect(report.findings[0]?.templateAssessment?.classification).toBe('likely_systemic_problem');
    expect(report.actionableIssues[0]).toMatchObject({
      disposition: 'problem',
      observationConfidence: 'confirmed',
      causeConfidence: 'hypothesis',
      affectedUrlCount: 2,
      causeNote:
        'Однаковий симптом повторюється на кількох репрезентативних сторінках. Спільна причина в CMS або компоненті є гіпотезою, а не підтвердженим фактом.',
    });
  });

  it('shows only critical problems in the main summary', () => {
    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [
        check({ check: 'critical_issue', severity: 'critical' }),
        check({ check: 'serious_issue', severity: 'error' }),
        check({ check: 'recommendation_issue', severity: 'recommendation' }),
        check({ check: 'heuristic_issue', severity: 'warning' }),
        check({ check: 'incomplete_check', status: 'insufficient_data' }),
      ],
      healthScore,
    });

    expect(report.actionableIssues).toHaveLength(5);
    const byCheck = new Map(report.actionableIssues.map((issue) => [issue.checks[0], issue]));
    expect(byCheck.get('critical_issue')).toMatchObject({
      resultClass: 'critical_problem',
      visibility: 'main',
      disposition: 'problem',
    });
    expect(byCheck.get('serious_issue')).toMatchObject({
      resultClass: 'serious_problem',
      visibility: 'details',
      disposition: 'problem',
    });
    expect(byCheck.get('recommendation_issue')).toMatchObject({
      resultClass: 'recommendation',
      visibility: 'details',
      disposition: 'recommendation',
    });
    expect(byCheck.get('heuristic_issue')).toMatchObject({
      resultClass: 'heuristic_signal',
      visibility: 'details',
      disposition: 'heuristic_signal',
    });
    const incompleteIssue = report.actionableIssues.find(
      (issue) => issue.checks[0] === 'incomplete_check',
    );
    expect(incompleteIssue).toMatchObject({
      resultClass: 'coverage_note',
      visibility: 'details',
      disposition: 'coverage_note',
    });
  });

  it('keeps insufficient-data link observations as coverage notes, not problems', () => {
    const report = generateSeoAuditReport({
      audit,
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: [
        check({
          check: 'internal_link_not_crawled',
          category: 'internal links',
          scope: 'link',
          severity: 'notice',
          status: 'insufficient_data',
          message: 'Ціль посилання не перевірена',
          recommendation: 'Перевірте ціль окремо.',
        }),
      ],
      healthScore,
    });

    expect(report.actionableIssues[0]).toMatchObject({
      disposition: 'coverage_note',
      observationConfidence: 'insufficient_data',
      causeConfidence: 'unknown',
    });
  });

  it('confirms template causes only with a shared representative fingerprint', () => {
    const urls = ['https://example.com/item-a/', 'https://example.com/item-b/'];
    const templateAudit = {
      inventoryUrlCount: 10,
      selectedUrlCount: 2,
      checkedUrlCount: 2,
      templates: [
        {
          key: '/item/:slug',
          label: 'Item pages',
          urlCount: 10,
          selectedUrls: urls,
          checkedUrls: urls,
          checkedUrlCount: 2,
          selectionReason: 'Representative sample',
          detectedSignals: [
            {
              key: 'same-item-template-v1',
              type: 'product',
              confidence: 0.94,
              evidence: ['Product schema', 'product price block'],
              representativeUrls: urls,
            },
          ],
        },
      ],
    };
    const report = generateSeoAuditReport({
      audit: { ...audit, auditType: 'template_deep', templateAudit },
      generatedAt: '2026-12-18T00:02:00.000Z',
      checkResults: urls.map((url) => check({ url })),
      healthScore,
    });

    expect(report.actionableIssues[0]).toMatchObject({
      causeConfidence: 'confirmed',
      affectedUrlCount: 2,
      pageGroup: {
        key: '/item/:slug',
        label: 'Item pages',
        classification: 'confirmed_template_problem',
      },
    });
  });
});
