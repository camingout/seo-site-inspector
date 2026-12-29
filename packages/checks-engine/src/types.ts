export type CheckSeverity = 'critical' | 'error' | 'warning' | 'notice' | 'recommendation';
export type CheckStatus = 'passed' | 'failed' | 'skipped' | 'insufficient_data';
export type CheckScope = 'page' | 'site' | 'link';

export type CheckResultClass =
  | 'critical_problem'
  | 'serious_problem'
  | 'recommendation'
  | 'heuristic_signal'
  | 'information'
  | 'coverage_note';
export type CheckConfidence = 'high' | 'medium' | 'low';
export type CheckVisibility = 'main' | 'details' | 'hidden';

export interface CheckResultClassification {
  resultClass: CheckResultClass;
  confidence: CheckConfidence;
  visibility: CheckVisibility;
  guidance: {
    source: 'google' | 'web_standard' | 'internal';
    reference?: string;
  };
}

export interface CheckContext {
  url: string;
  page: {
    title: string | null;
    metaDescription: string | null;
    canonical: string | null;
    metaRobots: string | null;
    htmlLang?: string | null;
    hreflang?: Array<{ lang: string; href: string; resolvedUrl: string | null }>;
    headings: Array<{ level: number; text: string }>;
    images: Array<{ alt: string | null; hasAlt: boolean }>;
    semanticStructure?: {
      elementCounts: Record<string, number>;
      landmarkCounts: Record<string, number>;
      nestingIssues: Array<{ code: string; element: string; ancestor: string }>;
      sectionsWithoutHeading?: number;
      articlesWithoutHeading?: number;
    };
    diagnostics: {
      duplicateTitleElements: number;
      duplicateMetaDescriptions: number;
      duplicateCanonicals: number;
      duplicateH1: number;
      duplicateIds?: number;
      duplicateIdSamples?: Array<{ id: string; count: number }>;
      htmlParseErrorCount?: number;
      traversalTruncated?: boolean;
      metadataTraversalTruncated?: boolean;
      textExtractionTruncated?: boolean;
    };
  };
}

export interface CheckResult {
  check: string;
  category: string;
  scope: CheckScope;
  severity: CheckSeverity;
  status: CheckStatus;
  url: string;
  message: string;
  recommendation: string | null;
  evidence: Record<string, unknown>;
  ruleVersion: string;
  /** Optional explicit override during migration to the shared result contract. */
  classification?: Partial<CheckResultClassification>;
  /** Explicit root-cause key shared by checks that describe the same underlying issue. */
  scoringGroupId?: string;
}

export interface CheckDefinition {
  id: string;
  name: string;
  description: string;
  category: string;
  scope: CheckScope;
  defaultEnabled: boolean;
  version: string;
  severity: CheckSeverity;
  run(context: CheckContext): CheckResult;
}

export interface CheckRunOptions {
  enabledChecks?: string[];
  disabledChecks?: string[];
}
