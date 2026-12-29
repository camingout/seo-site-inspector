import type {
  CheckConfidence,
  CheckResult,
  CheckResultClass,
  CheckVisibility,
} from '@seo-inspector/checks-engine';
import type { HealthScoreResult } from '@seo-inspector/scoring-engine';
import type { SiteDiagnostics } from '@seo-inspector/shared';

export type TemplateRepresentativeOutcome =
  | 'checked'
  | 'http_error'
  | 'redirect'
  | 'non_html'
  | 'no_content'
  | 'partial_content'
  | 'fetch_failed'
  | 'skipped'
  | 'not_parsed'
  | 'not_attempted';

export type TemplateFindingClassification =
  'confirmed_template_problem' | 'likely_systemic_problem' | 'individual_url_issue';

export type ExpressAuditScopeReason =
  | 'robots_missing_and_sitemap_missing'
  | 'sitemap_inventory_incomplete'
  | 'site_exceeds_express_threshold';

export interface TemplateAuditReportMetadata {
  inventoryUrlCount: number;
  selectedUrlCount: number;
  checkedUrlCount: number;
  templates: Array<{
    key: string;
    label: string;
    urlCount: number;
    selectedUrls: string[];
    checkedUrls: string[];
    checkedUrlCount: number;
    /** Atomic logical page samples; locale variants of one page share a group. */
    representativeGroups?: string[][];
    representativeResults?: Array<{
      url: string;
      outcome: TemplateRepresentativeOutcome;
      httpStatus: number | null;
      contentType: string | null;
      reason: string | null;
    }>;
    selectionReason: string;
    hreflangGroups?: string[][];
    hreflangOnlyUrls?: string[];
    detectedSignals?: Array<{
      key?: string;
      type: string;
      confidence: number;
      evidence: string[];
      representativeUrls: string[];
    }>;
  }>;
}

export interface CrawlRetryReportDiagnostic {
  url: string;
  attempts: Array<{
    status: 429 | 503;
    attempt: number;
    retryAfter: string | null;
    cooldownMs: number;
    reason: 'retry_after' | 'fallback_backoff' | 'retry_budget_exhausted';
    exhausted: boolean;
  }>;
}

export interface ReportAuditMetadata {
  auditType?: 'full' | 'template_deep';
  /** Bounded HTTP 429/503 retry history retained for audit transparency. */
  crawlRetryDiagnostics?: CrawlRetryReportDiagnostic[];
  templateAudit?: TemplateAuditReportMetadata;
  id: string;
  siteUrl: string;
  startedAt: string;
  completedAt: string;
  /** Legacy alias for the unique URL inventory; currently equal to discoveredUrls. */
  totalPages: number;
  /** Number of unique URLs discovered from all crawl sources, including skipped URLs. */
  discoveredUrls: number;
  /** Number of HTML documents successfully parsed and passed to page checks. */
  crawledPages: number;
  /** Number of discovered URLs for which processing was attempted (completed + failed). */
  attemptedUrls?: number;
  /** Number of URLs whose queue processing completed, including HTTP errors and non-HTML responses. */
  completedUrls?: number;
  /** Number of URLs that failed during fetching or processing at the crawler level. */
  failedUrls?: number;
  /** Number of URLs intentionally not fetched, for example by robots.txt or crawl limits. */
  skippedUrls?: number;
  /** Number of fetched URLs that returned an HTTP status of 400 or higher. */
  httpErrorUrls?: number;
  /** Explicitly bounded crawl scope used when standard discovery is unavailable. */
  auditScope?: {
    kind: 'express';
    reason: ExpressAuditScopeReason;
    maxPages: 25;
    maxDepth: 1;
    selectionStrategy: 'homepage_then_first_unique_in_scope_links_in_document_order';
    message: string;
  };
}

export interface SitemapProfile {
  inventory: 'complete' | 'partial';
  sampledUrlCount: number;
  documentCount: number;
  fetchFailureCount: number;
  truncated: boolean;
  /** Time when sitemap discovery and parsing completed. */
  fetchedAt?: string | null;
  lastmod: {
    validCount: number;
    invalidCount: number;
    missingCount: number;
    validCoveragePercent: number;
    /** Earliest valid page-level lastmod, normalized to UTC. */
    oldestAt?: string | null;
    /** Latest valid page-level lastmod, normalized to UTC. */
    newestAt?: string | null;
  };
  pathDepthDistribution: Array<{ depth: number; urlCount: number }>;
  localePrefixHints: Array<{ prefix: string; urlCount: number }>;
}

export interface GenerateReportInput {
  audit: ReportAuditMetadata;
  generatedAt: string;
  checkResults: CheckResult[];
  healthScore: HealthScoreResult;
  sitemapProfile?: SitemapProfile;
  /** Independent diagnostic observations; never used by the technical scorer. */
  siteDiagnostics?: SiteDiagnostics;
}

export interface ReportFindingEvidence {
  url: string;
  evidence: Record<string, unknown>;
}

export interface ReportFinding {
  status: 'failed' | 'insufficient_data';
  resultClass?: CheckResultClass;
  confidence?: CheckConfidence;
  visibility?: CheckVisibility;
  templateAssessment?: {
    classification: TemplateFindingClassification;
    templateKeys: string[];
    matchedRepresentativeCount: number;
    checkedRepresentativeCount: number;
  };
  check: string;
  category: string;
  scope: CheckResult['scope'];
  severity: CheckResult['severity'];
  message: string;
  recommendation: string | null;
  occurrences: number;
  affectedUrls: string[];
  evidence: ReportFindingEvidence[];
}

export interface RelationshipRootCauseFinding {
  check: string;
  message: string;
  relationshipRoles: string[];
  affectedUrls: string[];
}

export interface RelationshipRootCauseGroup {
  id: string;
  confidence: 'confirmed' | 'probable' | 'unknown';
  findingCount: number;
  affectedUrls: string[];
  findings: RelationshipRootCauseFinding[];
}

export type ActionableIssueCauseConfidence = 'confirmed' | 'probable' | 'hypothesis' | 'unknown';

export interface ActionableIssue {
  /** Stable within the generated report; not a database identifier. */
  id: string;
  /** Underlying check identifiers retained for traceability. */
  checks: string[];
  title: string;
  explanation: string;
  recommendedAction: string | null;
  severity: CheckResult['severity'];
  scope: CheckResult['scope'];
  disposition: 'problem' | 'recommendation' | 'heuristic_signal' | 'coverage_note';
  resultClass?: CheckResultClass;
  confidence?: CheckConfidence;
  visibility?: CheckVisibility;
  observationConfidence: 'confirmed' | 'insufficient_data';
  causeConfidence: ActionableIssueCauseConfidence;
  /** One URL used to explain the complete evidence chain. */
  representativeUrl: string;
  /** Other observed URLs with the same finding signature. */
  similarUrls: string[];
  affectedUrlCount: number;
  evidence: ReportFindingEvidence[];
  pageGroup?: {
    key: string;
    label: string;
    classification: TemplateFindingClassification;
  };
  causeNote: string;
}

export interface ReportSummary {
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  skippedChecks: number;
  insufficientDataChecks: number;
  criticalProblemChecks?: number;
  seriousProblemChecks?: number;
  recommendationChecks?: number;
  heuristicSignalChecks?: number;
  coverageNoteChecks?: number;
  informationChecks?: number;
  findingGroups: number;
  affectedPages: number;
}

export interface SitemapCoverageSummary {
  status: CheckResult['status'];
  discoveredUrlCount: number;
  inSitemapCount: number;
  missingFromSitemapCount: number;
  missingFromSitemapPercent: number;
  missingUrls: string[];
  missingUrlsTruncated: boolean;
  coverageComplete: boolean;
}

export interface SeoAuditReport {
  schemaVersion: '1.0';
  generatedAt: string;
  audit: ReportAuditMetadata;
  summary: ReportSummary;
  healthScore: HealthScoreResult;
  sitemapCoverage: SitemapCoverageSummary | null;
  /** Descriptive sitemap inventory metadata; never contributes to Health Score. */
  sitemapProfile?: SitemapProfile;
  /** Cross-source diagnostics, intentionally separate from technical findings and score. */
  siteDiagnostics?: SiteDiagnostics;
  findings: ReportFinding[];
  /** User-facing issue model derived from findings; never changes checks or score. */
  actionableIssues: ActionableIssue[];
  /** Findings sharing an explicit analyzer rootCauseId; no URL-only inference is performed. */
  relationshipRootCauses?: RelationshipRootCauseGroup[];
  recommendations: Array<{
    check: string;
    severity: CheckResult['severity'];
    text: string;
    affectedUrls: string[];
  }>;
}
