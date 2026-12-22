export interface AuditExportRow {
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

export function buildAuditCsv(row: AuditExportRow): string {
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

