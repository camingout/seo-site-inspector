import { describe, expect, it } from 'vitest';
import { buildAuditCsv } from '@/lib/audit-export';

describe('audit CSV export', () => {
  it('exports report summary, module scores and every affected URL', () => {
    const csv = buildAuditCsv({
      start_url: 'https://example.com/',
      mode: 'combined',
      status: 'completed',
      created_at: '2026-12-22T10:00:00.000Z',
      completed_at: '2026-12-22T10:05:00.000Z',
      report_kind: 'final_full',
      report: {
        healthScore: {
          overallScore: 82,
          coverage: 96,
          explanation: 'Покриття достатнє',
          modules: [{
            module: 'metadata',
            status: 'warning',
            explanation: 'Є проблеми з метаданими',
            testedChecks: 4,
            affectedPages: 2,
          }],
        },
        findings: [{
          check: 'missing_title',
          category: 'metadata',
          severity: 'warning',
          message: 'Відсутній title',
          recommendation: 'Додати унікальний title',
          occurrences: 2,
          affectedUrls: ['https://example.com/a', 'https://example.com/b'],
        }],
      } as never,
    });

    expect(csv).toContain('\uFEFF');
    expect(csv).toContain('82');
    expect(csv).toContain('metadata');
    expect(csv).toContain('https://example.com/a');
    expect(csv).toContain('https://example.com/b');
    expect(csv).toContain('Фінальний Full Audit');
  });

  it('escapes CSV quotes and neutralizes spreadsheet formulas', () => {
    const csv = buildAuditCsv({
      start_url: 'https://example.com/',
      mode: 'combined',
      status: 'completed',
      created_at: '2026-12-22T10:00:00.000Z',
      completed_at: null,
      report_kind: 'provisional_express',
      report: {
        healthScore: { overallScore: null, coverage: 0, explanation: '=IMPORTXML("x")', modules: [] },
        findings: [{
          check: 'unsafe_text',
          category: 'metadata',
          severity: 'notice',
          message: '=HYPERLINK("https://evil.example","click")',
          recommendation: 'Текст із "лапками"',
          occurrences: 1,
          affectedUrls: ['https://example.com/'],
        }],
      } as never,
    });

    expect(csv).toContain("\"'=IMPORTXML(\"\"x\"\")\"");
    expect(csv).toContain("\"'=HYPERLINK(\"\"https://evil.example\"\",\"\"click\"\")\"");
    expect(csv).toContain('"Текст із ""лапками"""');
    expect(csv).toContain('Попередній Express Audit');
  });
});
