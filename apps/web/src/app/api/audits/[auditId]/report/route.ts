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
...[truncated]