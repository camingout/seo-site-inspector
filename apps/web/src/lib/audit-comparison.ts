import type { SeoAuditReport } from '@seo-inspector/report-engine';

type Severity = 'critical' | 'error' | 'warning' | 'notice' | 'recommendation';
type Finding = SeoAuditReport['findings'][number];

function normalizeUrl(value: string, siteUrl: string): string {
  try {
    const url = new URL(value, siteUrl);
    return url.pathname.replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';
  } catch {
    return value.trim().toLowerCase();
  }
}

function findingIdentity(finding: Finding): string {
  return [finding.check, finding.category, finding.scope].map((part) => String(part).trim().toLowerCase()).join('|');
}

export interface AuditComparison {
  previousAudit: { id: string; createdAt: string; reportKind: 'final_full' | 'provisional_express'; score: number | null; crawledPages: number };
  currentAudit: { id: string; createdAt: string; reportKind: 'final_full' | 'provisional_express'; score: number | null; crawledPages: number };
  compatibility: 'comparable' | 'different_scope';
  scopeNote: string | null;
  scoreDelta: number | null;
  severityCounts: {
    previous: Record<Severity, number>;
    current: Record<Severity, number>;
    delta: Record<Severity, number>;
  };
  counts: { resolved: number; new: number; persisting: number; unknown: number; changed: number };
  findings: Array<{ status: 'resolved' | 'new' | 'persisting' | 'changed' | 'unknown'; check: string; category: string; severity: Severity; message: string; previousUrls: number; currentUrls: number; resolvedUrls: number; newUrls: number }>;
}

export function compareAuditReports(
  previous: SeoAuditReport,
  current: SeoAuditReport,
  previousCheckedUrls: string[],
  currentCheckedUrls: string[],
  previousKind: 'final_full' | 'provisional_express',
  currentKind: 'final_full' | 'provisional_express',
): AuditComparison {
  const previousByKey = new Map<string, Finding[]>();
  const currentByKey = new Map<string, Finding[]>();
  for (const finding of previous.findings) {
    const key = findingIdentity(finding);
    previousByKey.set(key, [...(previousByKey.get(key) ?? []), finding]);
  }
  for (const finding of current.findings) {
    const key = findingIdentity(finding);
    currentByKey.set(key, [...(currentByKey.get(key) ?? []), finding]);
  }

  const previousCrawled = previous.audit.crawledPages;
  const currentCrawled = current.audit.crawledPages;
  const previousInventory = new Set(previousCheckedUrls.map((url) => normalizeUrl(url, previous.audit.siteUrl)));
  const currentInventory = new Set(currentCheckedUrls.map((url) => normalizeUrl(url, current.audit.siteUrl)));
  const comparableKinds = previousKind === currentKind;
  const sharedInventoryCount = [...previousInventory].filter((url) => currentInventory.has(url)).length;
  const coverageSimilarity = Math.max(previousInventory.size, currentInventory.size) > 0
    ? sharedInventoryCount / Math.max(previousInventory.size, currentInventory.size)
    : 0;
  const sameCoverage = previousCrawled > 0 && currentCrawled > 0
    && previousInventory.size > 0 && currentInventory.size > 0 && coverageSimilarity >= 0.5;
  const compatibility = comparableKinds && sameCoverage ? 'comparable' : 'different_scope';
  const scopeNote = compatibility === 'comparable'
    ? null
    : previousKind !== currentKind
      ? 'Типи аудитів відрізняються (Express і Full). Кількість виправлень не слід трактувати як повне порівняння.'
      : 'Обсяг перевірених сторінок відрізняється або недостатній. Відсутність проблеми не доводить її виправлення.';

  const keys = new Set([...previousByKey.keys(), ...currentByKey.keys()]);
  const findings: AuditComparison['findings'] = [];
  const previousSeverityCounts: Record<Severity, number> = {
    critical: 0, error: 0, warning: 0, notice: 0, recommendation: 0,
  };
  const currentSeverityCounts: Record<Severity, number> = {
    critical: 0, error: 0, warning: 0, notice: 0, recommendation: 0,
  };
  const counts = { resolved: 0, new: 0, persisting: 0, unknown: 0, changed: 0 };

  for (const key of keys) {
    const oldGroups = previousByKey.get(key) ?? [];
    const newGroups = currentByKey.get(key) ?? [];
    const oldUrls = new Set(oldGroups.flatMap((item) => item.affectedUrls).map((url) => normalizeUrl(url, previous.audit.siteUrl)));
    const newUrls = new Set(newGroups.flatMap((item) => item.affectedUrls).map((url) => normalizeUrl(url, current.audit.siteUrl)));
    for (const finding of oldGroups) previousSeverityCounts[finding.severity] += 1;
    for (const finding of newGroups) currentSeverityCounts[finding.severity] += 1;
    const sample = newGroups[0] ?? oldGroups[0];
    const resolvedUrls = [...oldUrls].filter((url) => !newUrls.has(url)).length;
    const newUrlsCount = [...newUrls].filter((url) => !oldUrls.has(url)).length;
    const sharedUrls = [...oldUrls].filter((url) => newUrls.has(url)).length;
    let status: AuditComparison['findings'][number]['status'];

    const oldUrlsWereChecked = oldUrls.size > 0 && [...oldUrls].every((url) => currentInventory.has(url));
    const newUrlsWerePreviouslyChecked = newUrls.size > 0 && [...newUrls].every((url) => previousInventory.has(url));
    if (!oldGroups.length) status = newUrls.size === 0 || newUrlsWerePreviouslyChecked ? 'new' : 'unknown';
    else if (!newGroups.length) status = compatibility === 'comparable' && (oldUrls.size === 0 || oldUrlsWereChecked) ? 'resolved' : 'unknown';
    else if (resolvedUrls || newUrlsCount || oldGroups[0].severity !== newGroups[0].severity) status = 'changed';
    else status = 'persisting';

    counts[status] += 1;
    findings.push({
      status,
      check: sample.check,
      category: sample.category,
      severity: sample.severity,
      message: sample.message,
      previousUrls: oldUrls.size,
      currentUrls: newUrls.size,
      resolvedUrls: compatibility === 'comparable' && oldUrlsWereChecked ? resolvedUrls : 0,
      newUrls: newUrlsCount,
    });
    void sharedUrls;
  }

  return {
    previousAudit: { id: previous.audit.id, createdAt: previous.audit.completedAt, reportKind: previousKind, score: previous.healthScore.overallScore, crawledPages: previousCrawled },
    currentAudit: { id: current.audit.id, createdAt: current.audit.completedAt, reportKind: currentKind, score: current.healthScore.overallScore, crawledPages: currentCrawled },
    compatibility,
    scopeNote,
    scoreDelta: previous.healthScore.overallScore === null || current.healthScore.overallScore === null
      ? null : Math.round((current.healthScore.overallScore - previous.healthScore.overallScore) * 10) / 10,
    severityCounts: {
      previous: previousSeverityCounts,
      current: currentSeverityCounts,
      delta: {
        critical: currentSeverityCounts.critical - previousSeverityCounts.critical,
        error: currentSeverityCounts.error - previousSeverityCounts.error,
        warning: currentSeverityCounts.warning - previousSeverityCounts.warning,
        notice: currentSeverityCounts.notice - previousSeverityCounts.notice,
        recommendation: currentSeverityCounts.recommendation - previousSeverityCounts.recommendation,
      },
    },
    counts,
    findings: findings.sort((a, b) => {
      const order = { new: 0, changed: 1, persisting: 2, resolved: 3, unknown: 4 };
      return order[a.status] - order[b.status] || a.severity.localeCompare(b.severity);
    }),
  };
}
