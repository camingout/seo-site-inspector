import { classifyCheckResult } from '@seo-inspector/checks-engine';
import type { CheckResult } from '@seo-inspector/checks-engine';
import { deriveSiteDiagnosticInsights, siteDiagnosticsSchema } from '@seo-inspector/shared';
import type {
  ActionableIssue,
  GenerateReportInput,
  ReportFinding,
  SeoAuditReport,
} from './types.js';

const SEVERITY_ORDER: Record<CheckResult['severity'], number> = {
  critical: 0,
  error: 1,
  warning: 2,
  notice: 3,
  recommendation: 4,
};

function findingKey(result: CheckResult, resultClass: string): string {
  return JSON.stringify([
    result.check,
    result.category,
    result.scope,
    result.severity,
    result.status,
    resultClass,
    result.message,
    result.recommendation,
  ]);
}

function resolveDisposition(
  resultClass: ReportFinding['resultClass'],
): NonNullable<ActionableIssue['disposition']> {
  if (resultClass === 'critical_problem' || resultClass === 'serious_problem') {
    return 'problem';
  }
  if (resultClass === 'recommendation') return 'recommendation';
  if (resultClass === 'heuristic_signal') return 'heuristic_signal';
  return 'coverage_note';
}

function compareFindings(a: ReportFinding, b: ReportFinding): number {
  return (
    SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
    b.affectedUrls.length - a.affectedUrls.length ||
    a.check.localeCompare(b.check)
  );
}

function assessTemplateFinding(
  finding: ReportFinding,
  audit: GenerateReportInput['audit'],
): ReportFinding {
  if (audit.auditType !== 'template_deep' || !audit.templateAudit || finding.scope !== 'page') {
    return finding;
  }

  const affected = new Set(finding.affectedUrls);
  const representativeGroupMap = new Map<
    string,
    {
      template: NonNullable<GenerateReportInput['audit']['templateAudit']>['templates'][number];
      urls: string[];
    }
  >();
  for (const template of audit.templateAudit.templates) {
    const checked = new Set(template.checkedUrls);
    const groups = templa...[truncated]