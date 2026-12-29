import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createPostgresClient: vi.fn(),
  unsafe: vi.fn(),
  end: vi.fn(),
}));

vi.mock('@seo-inspector/database', () => ({
  createPostgresClient: mocks.createPostgresClient,
}));

import { GET } from './route.js';

const auditId = '22000000-0000-4000-8000-000000000001';
const report = {
  audit: { id: auditId, siteUrl: 'https://example.com/' },
  generatedAt: '2026-12-21T12:00:00.000Z',
  schemaVersion: '1',
  summary: {},
  healthScore: null,
  sitemapCoverage: null,
  sitemapProfile: {
    inventory: 'partial',
    sampledUrlCount: 8,
    documentCount: 2,
    fetchFailureCount: 1,
    truncated: true,
    lastmod: { validCount: 4, invalidCount: 1, missingCount: 3, validCoveragePercent: 50 },
    pathDepthDistribution: [
      { depth: 1, urlCount: 5 },
      { depth: 2, urlCount: 3 },
    ],
    localePrefixHints: [{ prefix: 'uk', urlCount: 4 }],
  },
  siteDiagnostics: {
    generatedAt: '2026-12-21T12:00:00.000Z',
    signals: [
      {
        kind: 'google_presence',
        status: 'available',
        checkedAt: '2026-12-21T11:55:00.000Z',
        source: 'Google Search Console',
        note: null,
        checkedUrlCount: 10,
        indexedUrlCount: 4,
        evidenceUrls: ['https://example.com/'],
      },
    ],
    insights: [
      {
        code: 'google_presence_sample',
        severity: 'info',
        confidence: 'medium',
        message: 'Діагностичне спостереження',
        evidence: ['Перевірено URL: 10'],
      },
    ],
  },
  findings: [],
};

function request() {
  return new Request(`https://inspector.example/api/audits/${auditId}/report`);
}

describe('GET /api/audits/[auditId]/report', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createPostgresClient.mockReturnValue({
      unsafe: mocks.unsafe,
      end: mocks.end,
    });
    mocks.end.mockResolvedValue(undefined);
  });

  it('prefers the final Full report when both final and provisional reports exist', async () => {
    mocks.unsafe.mockResolvedValue([
      {
        site_url: 'https://example.com/',
        status: 'completed',
        report,
        report_kind: 'final_full',
      },
    ]);

    const response = await GET(request(), { params: Promise.resolve({ auditId }) });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.reportKind).toBe('final_full');
    expect(payload.audit).toEqual(report.audit);
    expect(payload.sitemapProfile).toEqual(report.sitemapProfile);
    expect(payload.siteDiagnostics).toEqual(report.siteDiagnostics);
    expect(mocks.unsafe.mock.calls[0]?.[0]).toContain('audit_provisional_reports');
    expect(mocks.unsafe.mock.calls[0]?.[0]).toContain('COALESCE(r.report, provisional.report)');
    expect(mocks.end).toHaveBeenCalled();
  });

  it('returns explicit relationship root cause groups for the report overview', async () => {
    const relationshipRootCauses = [
      {
        id: 'http-target:https://example.com/missing/',
        confidence: 'confirmed',
        findingCount: 2,
        affectedUrls: ['https://example.com/en/', 'https://example.com/uk/'],
        findings: [
          {
            check: 'seo_relationship_canonical_target_http_error',
            message: 'Canonical target returns HTTP 404',
            relationshipRoles: ['consequence'],
            affectedUrls: ['https://example.com/en/'],
          },
          {
            check: 'seo_relationship_hreflang_target_http_error',
            message: 'Hreflang target returns HTTP 404',
            relationshipRoles: ['consequence'],
            affectedUrls: ['https://example.com/uk/'],
          },
        ],
      },
    ];
    mocks.unsafe.mockResolvedValue([
      {
        site_url: 'https://example.com/',
        status: 'completed',
        report: { ...report, relationshipRootCauses },
        report_kind: 'final_full',
      },
    ]);

    const response = await GET(request(), { params: Promise.resolve({ auditId }) });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.relationshipRootCauses).toEqual(relationshipRootCauses);
  });

  it('preserves Template Deep Audit metadata and representative-level finding assessments', async () => {
    const templateAudit = {
      inventoryUrlCount: 120,
      selectedUrlCount: 4,
      checkedUrlCount: 4,
      templates: [
        {
          key: '/product/:slug',
          label: 'Product detail',
          urlCount: 60,
          selectedUrls: ['https://example.com/product/a', 'https://example.com/ru/product/a'],
          checkedUrls: ['https://example.com/product/a', 'https://example.com/ru/product/a'],
          checkedUrlCount: 2,
          selectionReason: 'Повна мовна група',
          detectedSignals: [
            {
              type: 'product',
              confidence: 0.92,
              evidence: ['schema:Product', 'product price'],
              representativeUrls: ['https://example.com/product/a'],
            },
          ],
          hreflangGroups: [['https://example.com/product/a', 'https://example.com/ru/product/a']],
          hreflangOnlyUrls: ['https://example.com/ru/product/a'],
        },
      ],
    };
    const templateFinding = {
      check: 'metadata_missing_title',
      category: 'Metadata',
      scope: 'page',
      severity: 'warning',
      message: 'Missing title on representative page',
      recommendation: 'Add a unique title.',
      occurrences: 1,
      affectedUrls: ['https://example.com/product/a'],
      evidence: [],
      templateAssessment: {
        classification: 'likely_systemic_problem',
        templateKeys: ['/product/:slug'],
        matchedRepresentativeCount: 1,
        checkedRepresentativeCount: 2,
        templateUrlCount: 60,
      },
    };
    mocks.unsafe.mockResolvedValue([
      {
        status: 'completed',
        report: {
          ...report,
          audit: { ...report.audit, auditType: 'template_deep', templateAudit },
          findings: [templateFinding],
        },
        report_kind: 'final_full',
      },
    ]);

    const response = await GET(request(), { params: Promise.resolve({ auditId }) });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.audit.auditType).toBe('template_deep');
    expect(payload.audit.templateAudit).toEqual(templateAudit);
    expect(payload.findings[0].templateAssessment).toEqual(templateFinding.templateAssessment);
    expect(payload.findings[0].affectedUrls).toEqual(templateFinding.affectedUrls);
  });

  it('returns the provisional Express report while Full Audit is running', async () => {
    mocks.unsafe.mockResolvedValue([
      {
        status: 'running',
        report,
        report_kind: 'provisional_express',
      },
    ]);

    const response = await GET(request(), { params: Promise.resolve({ auditId }) });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.reportKind).toBe('provisional_express');
    expect(payload.generatedAt).toBe(report.generatedAt);
  });

  it('retains access to a provisional report when Full Audit has failed', async () => {
    mocks.unsafe.mockResolvedValue([
      {
        status: 'failed',
        report,
        report_kind: 'provisional_express',
      },
    ]);

    const response = await GET(request(), { params: Promise.resolve({ auditId }) });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.reportKind).toBe('provisional_express');
  });

  it('keeps the existing not-ready response when no report exists', async () => {
    mocks.unsafe.mockResolvedValue([
      {
        status: 'running',
        report: null,
        report_kind: null,
      },
    ]);

    const response = await GET(request(), { params: Promise.resolve({ auditId }) });
    expect(response.status).toBe(409);
  });
  it('restores a legacy HTTP module from persisted URL observations', async () => {
    const legacyReport = {
      ...report,
      summary: {
        totalChecks: 4,
        passedChecks: 4,
        failedChecks: 0,
        skippedChecks: 0,
        insufficientDataChecks: 0,
        findingGroups: 0,
        affectedPages: 0,
      },
      healthScore: {
        version: '1.0',
        overallScore: null,
        coverage: 0,
        applicableWeight: 100,
        testedWeight: 0,
        criticalIssues: 0,
        explanation: 'Legacy score',
        modules: [
          {
            module: 'http_status_availability',
            weight: 15,
            score: null,
            penalty: 0,
            status: 'not_tested',
            totalChecks: 0,
            testedChecks: 0,
            insufficientDataChecks: 0,
            skippedChecks: 0,
            failedChecks: 0,
            affectedPages: 0,
            explanation: 'У цьому аудиті модуль не перевірявся.',
          },
        ],
      },
      findings: [],
      recommendations: [],
    };
    mocks.unsafe
      .mockResolvedValueOnce([
        {
          status: 'completed',
          report: legacyReport,
          report_kind: 'final_full',
        },
      ])
      .mockResolvedValueOnce([
        {
          normalized_url: 'https://example.com/',
          crawl_status: 'completed',
          http_status: 200,
          failure_reason: null,
          redirect_target: null,
        },
      ]);

    const response = await GET(request(), { params: Promise.resolve({ auditId }) });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.healthScore.modules[0]).toMatchObject({
      module: 'http_status_availability',
      score: 15,
      totalChecks: 1,
      testedChecks: 1,
      status: 'passed',
    });
    expect(mocks.unsafe).toHaveBeenCalledTimes(2);
    expect(mocks.unsafe.mock.calls[1]?.[0]).toContain('FROM urls');
  });

  it('returns the first findings page for each report module', async () => {
    const findings = Array.from({ length: 101 }, (_, index) => ({
      check: 'finding_' + index,
      category: index === 100 ? 'Semantic structure' : 'Metadata',
      scope: 'page',
      severity: 'warning',
      message: 'Finding ' + index,
      recommendation: null,
      occurrences: 1,
      affectedUrls: ['https://example.com/' + index],
      evidence: [],
    }));
    mocks.unsafe.mockResolvedValue([
      {
        status: 'completed',
        report: { ...report, findings },
        report_kind: 'final_full',
      },
    ]);

    const response = await GET(
      new Request(`https://inspector.example/api/audits/${auditId}/report?page=1&pageSize=100`),
      { params: Promise.resolve({ auditId }) },
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.findings).toHaveLength(100);
    expect(payload.modulePages).toEqual({ metadata: 1, semantic_structure: 2 });
    expect(payload.moduleSeverities).toEqual({});
  });

  it('returns all 16 affected URLs instead of truncating the visible list at five', async () => {
    const affectedUrls = Array.from(
      { length: 16 },
      (_, index) => `https://example.com/page-${index + 1}/`,
    );
    mocks.unsafe.mockResolvedValue([
      {
        status: 'completed',
        report: {
          ...report,
          findings: [
            {
              check: 'metadata_missing_title',
              category: 'Metadata',
              scope: 'page',
              severity: 'warning',
              message: 'Missing title',
              recommendation: null,
              occurrences: 16,
              affectedUrls,
              evidence: [],
            },
          ],
        },
        report_kind: 'final_full',
      },
    ]);

    const response = await GET(request(), { params: Promise.resolve({ auditId }) });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.findings[0].affectedUrlCount).toBe(16);
    expect(payload.findings[0].affectedUrls).toEqual(affectedUrls);
    expect(payload.findings[0].affectedUrlsHasMore).toBe(false);
  });

  it('paginates affected URLs in batches of 20 when a finding has more than 20 pages', async () => {
    const affectedUrls = Array.from(
      { length: 26 },
      (_, index) => `https://example.com/page-${index + 1}/`,
    );
    mocks.unsafe.mockResolvedValue([
      {
        status: 'completed',
        report: {
          ...report,
          findings: [
            {
              check: 'metadata_missing_title',
              category: 'Metadata',
              scope: 'page',
              severity: 'warning',
              message: 'Missing title',
              recommendation: null,
              occurrences: 26,
              affectedUrls,
              evidence: [],
            },
          ],
        },
        report_kind: 'final_full',
      },
    ]);

    const response = await GET(
      new Request(`https://inspector.example/api/audits/${auditId}/report?affectedPage:0=2`),
      { params: Promise.resolve({ auditId }) },
    );
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.findings[0].affectedUrlCount).toBe(26);
    expect(payload.findings[0].affectedUrls).toEqual(affectedUrls.slice(20));
    expect(payload.findings[0].affectedUrlsPage).toBe(2);
    expect(payload.findings[0].affectedUrlsHasMore).toBe(false);
  });
});
