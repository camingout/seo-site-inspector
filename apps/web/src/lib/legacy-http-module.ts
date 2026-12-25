import type { SeoAuditReport, ReportFinding } from '@seo-inspector/report-engine';
const HTTP_SEVERITY_PENALTY_FACTORS = { error: 0.275, warning: 0.1, notice: 0.03 } as const;

export interface LegacyHttpUrlRow {
  normalized_url: string;
  crawl_status: string;
  http_status: number | null;
  failure_reason: string | null;
  redirect_target: string | null;
}

type HttpOutcome = {
  url: string;
  status: 'passed' | 'failed' | 'insufficient_data';
  severity: 'error' | 'warning' | 'notice';
  message: string;
  recommendation: string | null;
  evidence: Record<string, unknown>;
};

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * Restores the HTTP availability module in legacy report snapshots using
 * already-persisted URL observations. It never fetches URLs or writes to DB.
 */
export function restoreLegacyHttpAvailability(
  report: SeoAuditReport,
  rows: LegacyHttpUrlRow[],
): SeoAuditReport {
  const existingModule = report.healthScore.modules.find(
    (module) => module.module === 'http_status_availability',
  );
  if (!existingModule || existingModule.status === 'not_applicable' ||
      (existingModule.totalChecks > 0 && existingModule.status !== 'not_tested')) {
    return report;
  }

  const attempted = rows.filter((row) => row.crawl_status === 'completed' || row.crawl_status === 'failed');
  if (attempted.length === 0) return report;

  const outcomes: HttpOutcome[] = attempted.map((row) => {
    const status = row.http_status;
    const fetchFailed = row.crawl_status === 'failed' || Boolean(row.failure_reason?.trim());
    const incompleteResponse = status !== null && (
      status < 200 || (status >= 300 && status < 400) || [204, 205, 206, 304].includes(status)
    );
    const failed = fetchFailed || (status !== null && (
      status < 200 || status >= 400 || (status >= 300 && status < 400) ||
      [204, 205, 206, 304].includes(status)
    ));
    const resultStatus: HttpOutcome['status'] = failed
      ? 'failed'
      : status === null ? 'insufficient_data' : 'passed';
    const severity: HttpOutcome['severity'] = fetchFailed || (status !== null && status >= 400)
      ? 'error'
      : incompleteResponse ? 'warning' : 'notice';
    const message = fetchFailed
      ? 'Не вдалося отримати HTTP-відповідь сторінки'
      : status === null
        ? 'HTTP-статус сторінки не вдалося визначити'
        : status >= 400
          ? `Сторінка повертає HTTP ${status}`
          : incompleteResponse
            ? `HTTP ${status}: відповідь не є повним успішним документом сторінки`
            : `HTTP ${status}: сервер успішно відповів`;
    const recommendation = failed
      ? fetchFailed
        ? 'Перевірте DNS, TLS, мережеву доступність і стабільність сервера для цього URL.'
        : status !== null && status >= 400
          ? 'Відновіть сторінку або налаштуйте коректну постійну переадресацію, якщо URL змінився.'
          : 'Переконайтеся, що URL повертає повну відповідь сторінки; усуньте некоректний 3xx без переходу або статус без повного представлення.'
      : null;

    return {
      url: row.normalized_url,
      status: resultStatus,
      severity,
      message,
      recommendation,
      evidence: {
        status,
        redirectTarget: row.redirect_target,
        failureReason: row.failure_reason,
        source: 'persisted_url_observation',
      },
    };
  });

  const failures = outcomes.filter((item) => item.status === 'failed');
  const insufficient = outcomes.filter((item) => item.status === 'insufficient_data').length;
  const tested = outcomes.length - insufficient;
  const weight = existingModule.weight;
  const severityRank = { error: 0, warning: 1, notice: 2 } as const;
  const highestSeverity = failures.reduce<HttpOutcome['severity'] | null>(
    (highest, item) => highest === null || severityRank[item.severity] < severityRank[highest]
      ? item.severity : highest,
    null,
  );
  const failureRatio = failures.length / outcomes.length;
  const penalty = highestSeverity === null
    ? 0
    : round(Math.min(weight, weight * HTTP_SEVERITY_PENALTY_FACTORS[highestSeverity] * failureRatio));
  const failedUrls = [...new Set(failures.map((item) => item.url))].sort();
  const restoredModule = {
    ...existingModule,
    score: round(weight - penalty),
    penalty,
    status: failures.length > 0 ? 'issues_found' as const
      : insufficient > 0 ? 'partially_tested' as const : 'passed' as const,
    totalChecks: outcomes.length,
    testedChecks: tested,
    insufficientDataChecks: insufficient,
    skippedChecks: 0,
    failedChecks: failures.length > 0 ? 1 : 0,
    affectedPages: failedUrls.length,
    explanation: failures.length > 0
      ? `1 правил(а) виявили проблеми; знято ${penalty} із ${weight} балів ваги модуля.`
      : insufficient > 0
        ? `Виконано ${tested} із ${outcomes.length} перевірок; без достатніх даних: ${insufficient}, пропущено: 0.`
        : 'Усі виконані перевірки модуля пройдено.',
  };

  const modules = report.healthScore.modules.map((module) =>
    module.module === 'http_status_availability' ? restoredModule : module,
  );
  const moduleCoverage = restoredModule.totalChecks > 0
    ? restoredModule.testedChecks / restoredModule.totalChecks : 0;
  const applicableWeight = report.healthScore.applicableWeight;
  const testedWeight = round(report.healthScore.testedWeight + weight * moduleCoverage);
  const previousEarnedPoints = report.healthScore.overallScore === null
    ? 0
    : report.healthScore.overallScore * report.healthScore.testedWeight / 100;
  const earnedPoints = previousEarnedPoints + restoredModule.score! * moduleCoverage;
  const overallScore = testedWeight > 0
    ? round(Math.min(100, Math.max(0, (earnedPoints / testedWeight) * 100)))
    : null;
  const coverage = applicableWeight > 0 ? round((testedWeight / applicableWeight) * 100) : 100;

  const newFindings: ReportFinding[] = [];
  const failureGroups = new Map<string, HttpOutcome[]>();
  for (const failure of failures) {
    const key = JSON.stringify([failure.severity, failure.message, failure.recommendation]);
    const group = failureGroups.get(key) ?? [];
    group.push(failure);
    failureGroups.set(key, group);
  }
  for (const group of failureGroups.values()) {
    const first = group[0];
    if (!first) continue;
    newFindings.push({
      check: 'crawl_http_status_availability',
      category: 'http & status codes',
      scope: 'page',
      status: 'failed',
      severity: first.severity,
      message: first.message,
      recommendation: first.recommendation,
      occurrences: group.length,
      affectedUrls: [...new Set(group.map((item) => item.url))].sort(),
      evidence: group.map((item) => ({ url: item.url, evidence: item.evidence }))
        .sort((a, b) => a.url.localeCompare(b.url)),
    });
  }

  const findings = [...report.findings, ...newFindings];
  const actionableIssues = [
    ...(report.actionableIssues ?? []),
    ...newFindings.map((finding) => {
      const urls = [...new Set(finding.affectedUrls)].sort();
      const representativeUrl = urls[0] ?? report.audit.siteUrl;
      return {
        id: `legacy-http:${finding.check}:${finding.severity}:${representativeUrl}`,
        checks: [finding.check],
        title: finding.message,
        explanation: finding.message,
        recommendedAction: finding.recommendation,
        severity: finding.severity,
        scope: finding.scope,
        disposition: 'problem' as const,
        observationConfidence: 'confirmed' as const,
        causeConfidence: 'unknown' as const,
        representativeUrl,
        similarUrls: urls.slice(1),
        affectedUrlCount: urls.length,
        evidence: finding.evidence,
        causeNote: 'Причину потрібно перевірити окремо; відновлений HTTP-результат підтверджує лише спостережуваний симптом.',
      };
    }),
  ];
  const httpPassed = outcomes.filter((item) => item.status === 'passed').length;
  const httpFailed = failures.length;
  const httpInsufficient = insufficient;
  const existingPageAffected = new Set(report.findings
    .filter((finding) => finding.scope === 'page')
    .flatMap((finding) => finding.affectedUrls));
  for (const url of failedUrls) existingPageAffected.add(url);

  const newRecommendations = newFindings
    .filter((finding) => finding.recommendation !== null)
    .map((finding) => ({
      check: finding.check,
      severity: finding.severity,
      text: finding.recommendation as string,
      affectedUrls: finding.affectedUrls,
    }));

  return {
    ...report,
    summary: {
      ...report.summary,
      totalChecks: report.summary.totalChecks + outcomes.length,
      passedChecks: report.summary.passedChecks + httpPassed,
      failedChecks: report.summary.failedChecks + httpFailed,
      insufficientDataChecks: report.summary.insufficientDataChecks + httpInsufficient,
      findingGroups: findings.length,
      affectedPages: existingPageAffected.size,
    },
    healthScore: {
      ...report.healthScore,
      overallScore,
      coverage,
      applicableWeight: round(applicableWeight),
      testedWeight: round(testedWeight),
      modules,
      explanation: overallScore === null
        ? 'Оцінку не розраховано: немає модулів із достатніми результатами перевірок.'
        : `Оцінка ${overallScore}/100 розрахована за ${coverage}% покриття перевірок. Критичні проблеми: ${report.healthScore.criticalIssues}.`,
    },
    findings,
    actionableIssues,
    recommendations: [...report.recommendations, ...newRecommendations],
  };
}
