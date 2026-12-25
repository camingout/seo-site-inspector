import type { IeaExtractionCompleteness, IeaPageRole } from '@seo-inspector/shared';

export const IEA_REPRESENTATIVE_URL_BUDGET = 25;

export type IeaRepresentativeRole = Exclude<IeaPageRole, 'unknown'>;

export interface IeaRepresentativePageInput {
  /** Already-normalized URL from the observed crawl inventory. */
  pageUrl: string;
  roleAssessment: {
    selectedRole: IeaPageRole;
    confidence: 'high' | 'medium' | 'low' | 'unsupported';
    normalizedScore: number;
    hardGatesPassed: boolean;
  };
  completeness: IeaExtractionCompleteness;
  /** Shared stable key for this page and its already-observed hreflang counterparts. */
  hreflangGroupId?: string | null;
}

export interface IeaRoleRepresentativeSelection {
  role: IeaRepresentativeRole;
  status: 'selected' | 'no_qualified_page' | 'not_selected_budget';
  representativeUrl: string | null;
  selectedGroupUrls: string[];
  reason: string;
}

export interface IeaRepresentativeSelection {
  policyVersion: 'iea-one-representative-per-role-v1';
  maxUrlBudget: 25;
  selectedUrls: string[];
  roleSelections: IeaRoleRepresentativeSelection[];
  skippedHreflangGroupCount: number;
}

/**
 * Selects one observed representative for each confidently selected page role.
 * Hreflang counterparts are atomic and count individually against the same
 * 25-URL ceiling. This is a pure snapshot operation: it never fetches pages,
 * assigns roles, or uses CSS, slugs, markup similarity, or global navigation.
 */
export function selectIeaRoleRepresentatives(
  pages: readonly IeaRepresentativePageInput[],
): IeaRepresentativeSelection {
  const roleOrder: readonly IeaRepresentativeRole[] = [
    'home',
    'category_listing',
    'product_detail',
    'article',
    'service_detail',
    'contact',
    'about_organization',
    'other',
  ];
  const uniquePages = new Map<string, IeaRepresentativePageInput>();
  for (const page of pages) {
    if (!uniquePages.has(page.pageUrl)) uniquePages.set(page.pageUrl, page);
  }
  const inventory = [...uniquePages.values()].sort((a, b) => a.pageUrl.localeCompare(b.pageUrl));
  const groups = new Map<string, IeaRepresentativePageInput[]>();
  for (const page of inventory) {
    const groupKey = page.hreflangGroupId?.trim()
      ? `hreflang:${page.hreflangGroupId.trim()}`
      : `page:${page.pageUrl}`;
    const group = groups.get(groupKey) ?? [];
    group.push(page);
    groups.set(groupKey, group);
  }

  const completenessRank = (page: IeaRepresentativePageInput): number =>
    Number(page.completeness.document === 'complete')
    + Number(page.completeness.mainContent === 'complete')
    + Number(page.completeness.structuredData === 'complete');

  const isQualified = (page: IeaRepresentativePageInput, role: IeaRepresentativeRole): boolean =>
    page.roleAssessment.selectedRole === role
    && page.roleAssessment.hardGatesPassed
    && page.roleAssessment.normalizedScore >= 65
    && (page.roleAssessment.confidence === 'high' || page.roleAssessment.confidence === 'medium');

  const selectedUrls = new Set<string>();
  const selectedGroupKeys = new Set<string>();
  const roleSelections: IeaRoleRepresentativeSelection[] = [];
  const skippedHreflangGroupKeys = new Set<string>();

  for (const role of roleOrder) {
    const candidates = inventory
      .filter((page) => isQualified(page, role))
      .sort((left, right) =>
        completenessRank(right) - completenessRank(left)
        || right.roleAssessment.normalizedScore - left.roleAssessment.normalizedScore
        || left.pageUrl.localeCompare(right.pageUrl),
      );

    if (candidates.length === 0) {
      roleSelections.push({
        role,
        status: 'no_qualified_page',
        representativeUrl: null,
        selectedGroupUrls: [],
        reason: 'У наявному snapshot немає сторінки з вибраною роллю, що проходить hard gates.',
      });
      continue;
    }

    let selected: { page: IeaRepresentativePageInput; groupUrls: string[] } | null = null;
    let budgetBlocked = false;

    for (const candidate of candidates) {
      const groupKey = candidate.hreflangGroupId?.trim()
        ? `hreflang:${candidate.hreflangGroupId.trim()}`
        : `page:${candidate.pageUrl}`;
      const groupUrls = (groups.get(groupKey) ?? [candidate])
        .map((page) => page.pageUrl)
        .sort((a, b) => a.localeCompare(b));
      const additionalUrls = groupUrls.filter((url) => !selectedUrls.has(url));

      if (selectedGroupKeys.has(groupKey) || selectedUrls.has(candidate.pageUrl)) {
        selected = { page: candidate, groupUrls };
        break;
      }

      if (selectedUrls.size + additionalUrls.length > IEA_REPRESENTATIVE_URL_BUDGET) {
        budgetBlocked = true;
        if (groupUrls.length > 1) skippedHreflangGroupKeys.add(groupKey);
        continue;
      }

      for (const url of groupUrls) selectedUrls.add(url);
      selectedGroupKeys.add(groupKey);
      selected = { page: candidate, groupUrls };
      break;
    }

    if (selected) {
      roleSelections.push({
        role,
        status: 'selected',
        representativeUrl: selected.page.pageUrl,
        selectedGroupUrls: selected.groupUrls,
        reason: 'Обрано сторінку з найповнішим extraction, потім із найвищим нормалізованим балом; hreflang-групу включено атомарно.',
      });
    } else {
      roleSelections.push({
        role,
        status: budgetBlocked ? 'not_selected_budget' : 'no_qualified_page',
        representativeUrl: null,
        selectedGroupUrls: [],
        reason: budgetBlocked
          ? 'Повна hreflang-група не вміщується у залишок бюджету 25 URL; групу пропущено без часткового вибору.'
          : 'Не знайдено придатної спостереженої сторінки.',
      });
    }
  }

  return {
    policyVersion: 'iea-one-representative-per-role-v1',
    maxUrlBudget: IEA_REPRESENTATIVE_URL_BUDGET,
    selectedUrls: [...selectedUrls].sort((a, b) => a.localeCompare(b)),
    roleSelections,
    skippedHreflangGroupCount: skippedHreflangGroupKeys.size,
  };
}
