import { createPostgresClient } from '@seo-inspector/database';
import type { SeoAuditReport } from '@seo-inspector/report-engine';
import { isAuditId } from '@/lib/audit-progress';

export const runtime = 'nodejs';

interface ExportRow {
  start_url: string;
  mode: string;
  status: string;
  created_at: Date | string;
  completed_at: Date | string | null;
  report: SeoAuditReport | string | null;
  report_kind: 'final_full' | 'provisional_express' | null;
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' :
    typeof value === 'string' ? value :
    typeof value === 'number' || typeof value === 'boolean' ? String(value) :
    JSON.stringify(value);
  // Prevent spreadsheet formula execution for untrusted report content.
  if (/^[\s\u0000-\u001f]*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

function csvRow(values: unknown[]): string {
  return values.map(csvCell).join(',');
}

function toIso(value: Date | string | null): string {
  if (value === null) return '';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

export function buildAuditCsv(row: ExportRow): string {
  const report = typeof row.report === 'string' ? JSON.parse(row.report) as SeoAuditReport : row.report;
  if (!report) throw new Error('Report is not available');

  const lines = [
    csvRow(['Розділ', 'Перевірка', 'Модуль', 'Статус / критичність', 'Опис', 'Рекомендація', 'Кількість випадків', 'Кількість URL', 'URL']),
    csvRow(['Аудит', '', '', row.report_kind === 'provisional_express' ? 'Попередній Express Audit' : 'Фінальний Full Audit', row.start_url, '', '', '', '']),
    csvRow(['Метадані', 'Режим', '', row.mode, 'Статус аудиту: ' + row.status, '', '', '', '']),
    csvRow(['Метадані', 'Створено', '', toIso(row.created_at), 'Завершено: ' + toIso(row.completed_at), '', '', '', '']),
    csvRow(['Підсумок', 'Health Score', '', report.healthScore.overallScore ?? 'Недостатньо даних', 'Покриття перевірок: ' + report.healthScore.coverage + '%', report.healthScore.explanation, '', '', '']),
  ];

  for (const scoreModule of report.healthScore.modules ?? []) {
    lines.push(csvRow([
      'Модуль', scoreModule.module, scoreModule.module, scoreModule.status,
      scoreModule.explanation, '', scoreModule.testedChecks, scoreModule.affectedPages, '',
    ]));
  }

  for (const finding of report.findings ?? []) {
    const urls = finding.affectedUrls ?? [];
    if (urls.length === 0) {
      lines.push(csvRow([
        'Проблема', finding.check, finding.category, finding.severity,
        finding.message, finding.recommendation, finding.occurrences, finding.affectedUrls?.length ?? 0, '',
      ]));
      continue;
    }
    for (const url of urls) {
      lines.push(csvRow([
        'Проблема', finding.check, finding.category, finding.severity,
        finding.message, finding.recommendation, finding.occurrences, urls.length, url,
      ]));
    }
  }

  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export async function GET(_request: Request, context: {
  params: Promise<{ auditId: string }>;
}): Promise<Response> {
  const { auditId } = await context.params;
  if (!isAuditId(auditId)) return Response.json({ error: 'Invalid audit ID' }, { status: 400 });

  const client = createPostgresClient();
  try {
    const rows = await client.unsafe<ExportRow[]>(
      'SELECT a.start_url, a.mode::text AS mode, a.status::text AS status, a.created_at, a.completed_at, ' +
      'COALESCE(r.report, provisional.report) AS report, ' +
      "CASE WHEN r.report IS NOT NULL THEN 'final_full' WHEN provisional.report IS NOT NULL THEN 'provisional_express' ELSE NULL END AS report_kind " +
      'FROM audits a LEFT JOIN audit_reports r ON r.audit_id = a.id ' +
      'LEFT JOIN LATERAL (SELECT report FROM audit_provisional_reports WHERE audit_id = a.id ORDER BY generated_at DESC LIMIT 1) provisional ON TRUE ' +
      'WHERE a.id = $1::uuid LIMIT 1',
      [auditId],
    );
    const row = rows[0];
    if (!row) return Response.json({ error: 'Audit not found' }, { status: 404 });
    if (!row.report) return Response.json({ error: 'Report is not ready' }, { status: 409 });

    const csv = buildAuditCsv(row);
    const host = new URL(row.start_url).hostname.replace(/[^a-zA-Z0-9.-]/g, '_');
    const date = toIso(row.created_at).slice(0, 10) || 'audit';
    return new Response(csv, {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="seo-audit-${host}-${date}.csv"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch {
    return Response.json({ error: 'Unable to export audit report' }, { status: 500 });
  } finally {
    await client.end({ timeout: 5 });
  }
}
