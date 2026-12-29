import { createPostgresClient } from '@seo-inspector/database';
import type { SeoAuditReport } from '@seo-inspector/report-engine';

import { isAuditId } from '@/lib/audit-progress';
import { restoreLegacyHttpAvailability, type LegacyHttpUrlRow } from '@/lib/legacy-http-module';
import {
  getFindingModulePages,
  getFindingModuleSeverities,
  getSitemapFindingDetails,
  isInternalLinkFinding,
  isReportSeverity,
  paginateReportFindings,
} from '@/lib/audit-report';

export const runtime = 'nodejs';

interface ReportRow {
  site_url: string;
  status: string;
  report: SeoAuditReport | string | null;
  report_kind: 'final_full' | 'provisional_express' | null;
}

function parseReport(value: SeoAuditReport | string): SeoAuditReport {
  return (typeof value === 'string' ? JSON.parse(value) : value) as SeoAuditReport;
}

/** Returns a compact report summary and a bounded page of findings. */
export async function GET(
  request: Request,
  context: {
    params: Promise<{ auditId: string }>;
  },
): Promise<Response> {
  const { auditId } = await context.params;
  if (!isAuditId(auditId)) {
    return Response.json({ error: 'Invalid audit ID' }, { status: 400 });
  }

  const params = new URL(request.url).searchParams;
  const pageValue = params.get('page') ?? '1';
  const pageSizeValue = params.get('pageSize') ?? '20';
  if (!/^\d+$/.test(pageValue) || !/^\d+$/.test(pageSizeValue)) {
    return Response.json({ error: 'Invalid pagination parameters' }, { status: 400 });
  }
  const page = Number(pageValue);
  const pageSize = Number(pageSizeValue);
  const linkPageSize = 20;
  const affectedUrlPageSize = 20;
  for (const [key, value] of params.entries()) {
    if (
      key.startsWith('affectedPage:') &&
      (!/^\d+$/.test(value) ||
        !Number.isSafeInteger(Number(value)) ||
        Number(value) < 1 ||
        Number(value) > 10000)
    ) {
      return Response.json(
        { error: 'Affected URL pagination value is out of range' },
        { status: 400 },
      );
    }
    if (
      key.startsWith('linkPage:') &&
      (!/^\d+$/.test(value) ||
        !Number.isSafeInteger(Number(value)) ||
        Number(value) < 1 ||
        Number(value) > 10000)
    ) {
      return Response.json({ error: 'Link pagination value is out of range' }, { status: 400 });
    }
  }
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100
  ) {
    return Response.json({ error: 'Pagination values are out of range' }, { status: 400 });
  }

  const severityValue = params.get('severity');
  if (severityValue !== null && !isReportSeverity(severityValue)) {
    return Response.json({ error: 'Invalid severity filter' }, { status: 400 });
  }

  const client = createPostgresClient();
  try {
    const rows = await client.unsafe<ReportRow[]>(
      'SELECT a.start_url AS site_url, a.status::text AS status, ' +
        'COALESCE(r.report, provisional.report) AS report, ' +
        "CASE WHEN r.report IS NOT NULL THEN 'final_full' " +
        "WHEN provisional.report IS NOT NULL THEN 'provisional_express' ELSE NULL END AS report_kind " +
        'FROM audits a ' +
        'LEFT JOIN audit_reports r ON r.audit_id = a.id ' +
        'LEFT JOIN LATERAL (SELECT report FROM audit_provisional_reports ' +
        'WHERE audit_id = a.id ORDER BY generated_at DESC LIMIT 1) provisional ON TRUE ' +
        'WHERE a.id = $1::uuid LIMIT 1',
      [auditId],
    );
    const row = rows[0];
    if (!row) return Response.json({ error: 'Audit not found' }, { status: 404 });
    if (!row.report) {
      return Response.json(
        {
          error: row.status === 'failed' ? 'Audit did not produce a report' : 'Report is not ready',
        },
        { status: row.status === 'failed' ? 404 : 409 },
      );
    }

    let report = parseReport(row.report);
    const httpModule = report.healthScore?.modules?.find(
      (module) => module.module === 'http_status_availability',
    );
    // Older immutable report snapshots predate the per-URL HTTP check. Recover
    // that module from URL observations already stored by the crawler.
    if (
      row.report_kind === 'final_full' &&
      httpModule &&
      httpModule.status !== 'not_applicable' &&
      (httpModule.totalChecks === 0 || httpModule.status === 'not_tested')
    ) {
      const urlRows = await client.unsafe<LegacyHttpUrlRow[]>(
        'SELECT normalized_url, crawl_status::text AS crawl_status, http_status, ' +
          'failure_reason, redirect_target FROM urls WHERE audit_id = $1::uuid ORDER BY normalized_url',
        [auditId],
      );
      report = restoreLegacyHttpAvailability(report, urlRows);
    }
    const result = paginateReportFindings(report.findings, page, pageSize, severityValue);
    const severityCounts = Object.fromEntries(
      ['critical', 'error', 'warning', 'notice', 'recommendation'].map((severity) => [
        severity,
        report.findings.filter(
          (finding) =>
            finding.status === 'failed' &&
            (
              finding.resultClass === 'critical_problem' ||
              finding.resultClass === 'serious_problem' ||
              (finding.resultClass === undefined && finding.severity !== 'recommendation')
            ) &&
            finding.severity === severity,
        ).length,
      ]),
    );

    return Response.json({
      audit: { ...report.audit, siteUrl: row.site_url },
      reportKind: row.report_kind,
      generatedAt: report.generatedAt,
      schemaVersion: report.schemaVersion,
      summary: report.summary,
      healthScore: report.healthScore,
      sitemapCoverage: report.sitemapCoverage,
      sitemapProfile: report.sitemapProfile ?? null,
      siteDiagnostics: report.siteDiagnostics ?? null,
      relationshipRootCauses: report.relationshipRootCauses ?? [],
      actionableIssues: report.actionableIssues ?? [],
      modulePages: getFindingModulePages(report.findings, pageSize, severityValue),
      moduleSeverities: getFindingModuleSeverities(report.findings, severityValue),
      severityCounts,
      findings: result.findings.map((finding, findingIndex) => {
        const linkPage = Number(params.get('linkPage:' + findingIndex) ?? '1');
        const linkOffset = (linkPage - 1) * linkPageSize;
        const affectedUrlPage = Number(params.get('affectedPage:' + findingIndex) ?? '1');
        const affectedUrlOffset = (affectedUrlPage - 1) * affectedUrlPageSize;
        return {
          check: finding.check,
          ...(finding.templateAssessment ? { templateAssessment: finding.templateAssessment } : {}),
          category: finding.category,
          scope: finding.scope,
          status: finding.status,
          severity: finding.severity,
          resultClass: finding.resultClass,
          confidence: finding.confidence,
          visibility: finding.visibility,
          message: finding.message,
          recommendation: finding.recommendation,
          occurrences: finding.occurrences,
          affectedUrlCount: finding.affectedUrls.length,
          affectedUrls: finding.affectedUrls.slice(
            affectedUrlOffset,
            affectedUrlOffset + affectedUrlPageSize,
          ),
          affectedUrlsPage: affectedUrlPage,
          affectedUrlsPageSize: affectedUrlPageSize,
          affectedUrlsHasMore:
            affectedUrlOffset + affectedUrlPageSize < finding.affectedUrls.length,
          ...([
            'sitemap_duplicate_urls',
            'sitemap_duplicate_documents',
            'sitemap_duplicate_references',
            'sitemap_document_aliases',
            'sitemap_document_redirect',
          ].includes(finding.check)
            ? {
                sitemapDetails: getSitemapFindingDetails(finding).slice(0, 50),
                sitemapDetailsTotal: getSitemapFindingDetails(finding).length,
              }
            : {}),
          ...(finding.check.startsWith('seo_relationship_')
            ? {
                relationshipDetails: finding.evidence.slice(0, 50).map((item) => ({
                  url: item.url,
                  evidence: item.evidence,
                })),
              }
            : {}),
          ...(finding.check.startsWith('hreflang_') || finding.check === 'html_lang_consistency'
            ? {
                hreflangDetails: finding.evidence.slice(0, 50).map((item) => ({
                  url: item.url,
                  evidence: item.evidence,
                })),
              }
            : {}),
          ...(isInternalLinkFinding(finding.check)
            ? {
                linkDetails: finding.evidence
                  .slice(linkOffset, linkOffset + linkPageSize)
                  .map((item) => ({
                    sourceUrl:
                      typeof item.evidence.sourceUrl === 'string' ? item.evidence.sourceUrl : null,
                    targetUrl:
                      typeof item.evidence.targetUrl === 'string'
                        ? item.evidence.targetUrl
                        : item.url,
                    anchorTexts: Array.isArray(item.evidence.anchorTexts)
                      ? item.evidence.anchorTexts
                          .filter((value): value is string => typeof value === 'string')
                          .slice(0, 5)
                      : [],
                    occurrences: Number(item.evidence.occurrences ?? 1),
                    targetStatus:
                      typeof item.evidence.targetStatus === 'number'
                        ? item.evidence.targetStatus
                        : null,
                    finalUrl:
                      typeof item.evidence.finalUrl === 'string' ? item.evidence.finalUrl : null,
                    redirectChain: Array.isArray(item.evidence.redirectChain)
                      ? item.evidence.redirectChain.slice(0, 5)
                      : [],
                    robotsStatus:
                      typeof item.evidence.robotsStatus === 'string'
                        ? item.evidence.robotsStatus
                        : null,
                    robotsMatchedRule:
                      typeof item.evidence.robotsMatchedRule === 'string'
                        ? item.evidence.robotsMatchedRule
                        : null,
                  })),
                linkDetailsTotal: finding.evidence.length,
                linkDetailsPage: linkPage,
                linkDetailsPageSize: linkPageSize,
                linkDetailsHasMore: linkOffset + linkPageSize < finding.evidence.length,
              }
            : {}),
          ...(finding.check === 'crawl_page_errors'
            ? {
                crawlFailureDetails: {
                  failureCount: Number(finding.evidence[0]?.evidence.failureCount ?? 0),
                  failures: Array.isArray(finding.evidence[0]?.evidence.failures)
                    ? (
                        finding.evidence[0].evidence.failures as Array<{
                          requestedUrl: string;
                          finalUrl: string | null;
                          status: number | null;
                          error: string | null;
                        }>
                      ).slice(0, 50)
                    : [],
                },
              }
            : {}),
          ...(finding.check === 'sitemap_fetch_errors'
            ? {
                sitemapFetchFailureDetails: {
                  failureCount: Number(finding.evidence[0]?.evidence.failureCount ?? 0),
                  failures: Array.isArray(finding.evidence[0]?.evidence.failures)
                    ? (
                        finding.evidence[0].evidence.failures as Array<{
                          url: string;
                          sourceSitemap?: string;
                          reason: string;
                          code: string;
                        }>
                      )
                        .slice(0, 50)
                        .map((failure) => ({
                          url: failure.url,
                          sourceSitemap: failure.sourceSitemap ?? null,
                          reason: failure.reason,
                          code: failure.code,
                        }))
                    : [],
                },
              }
            : {}),
          ...(finding.check === 'sitemap_invalid_lastmod'
            ? {
                sitemapWarningDetails: finding.evidence
                  .flatMap((item) => {
                    const warnings = Array.isArray(item.evidence.warnings)
                      ? item.evidence.warnings
                      : [];
                    return warnings.filter(
                      (
                        warning,
                      ): warning is {
                        url: string;
                        reason: string;
                        sourceSitemap?: string;
                      } =>
                        typeof warning === 'object' &&
                        warning !== null &&
                        typeof (warning as { url?: unknown }).url === 'string' &&
                        typeof (warning as { reason?: unknown }).reason === 'string',
                    );
                  })
                  .slice(0, 20)
                  .map((warning) => ({
                    url: warning.url,
                    reason: warning.reason,
                    sourceSitemap: warning.sourceSitemap ?? null,
                  })),
                sitemapWarningDetailsTotal: finding.evidence.reduce((total, item) => {
                  const warnings = Array.isArray(item.evidence.warnings)
                    ? item.evidence.warnings
                    : [];
                  return total + warnings.length;
                }, 0),
              }
            : {}),
          ...(finding.check === 'crawl_skipped_urls'
            ? {
                crawlDetails: {
                  skippedCount: Number(finding.evidence[0]?.evidence.skippedCount ?? 0),
                  skippedUrls: Array.isArray(finding.evidence[0]?.evidence.skippedUrls)
                    ? (
                        finding.evidence[0].evidence.skippedUrls as Array<{
                          url: string;
                          reason: string;
                        }>
                      ).slice(0, 10)
                    : [],
                  overflowInternalLinkCount: Number(
                    finding.evidence[0]?.evidence.overflowInternalLinkCount ?? 0,
                  ),
                  overflowInternalLinkSamples: Array.isArray(
                    finding.evidence[0]?.evidence.overflowInternalLinkSamples,
                  )
                    ? (
                        finding.evidence[0].evidence.overflowInternalLinkSamples as Array<{
                          url: string;
                          reason: string;
                        }>
                      ).slice(0, 10)
                    : [],
                },
              }
            : {}),
        };
      }),
      pagination: {
        page: result.page,
        pageSize: result.pageSize,
        total: result.total,
        totalPages: result.totalPages,
      },
    });
  } catch {
    return Response.json({ error: 'Unable to read audit report' }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
