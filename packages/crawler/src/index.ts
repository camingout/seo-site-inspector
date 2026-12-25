export const PACKAGE_NAME = '@seo-inspector/crawler';

export { normalizeUrl } from './url-normalizer.js';
export type { NormalizeUrlOptions } from './url-normalizer.js';
export { parseSitemap, SitemapParseError } from './sitemap-parser.js';
export type { ParsedSitemap, SitemapDocumentType, SitemapLocation, SitemapInvalidEntry, SitemapInvalidLastmod, SitemapAlternateLink } from './sitemap-parser.js';
export { discoverUrls, discoverUrlsWithDiagnostics } from './discovery.js';
export type { DiscoveryInput, DiscoveryResult, DiscoverySource, DiscoveredUrl } from './discovery.js';
export { isWithinCrawlScope } from './url-scope.js';
export { validateCrawlTargetUrl, validateResolvedAddresses } from './target-validation.js';
export type { CrawlTargetValidation } from './target-validation.js';
export { validateRedirectTarget } from './redirect-validation.js';
export type { RedirectTargetValidation } from './redirect-validation.js';
export { fetchHttpPage, HttpFetcherError } from './http-fetcher.js';
export type { HttpFetcherOptions, HttpFetchResult, HttpRedirectHop, HttpFetcherErrorCode, HttpFetcherDiagnostics } from './http-fetcher.js';

export { fetchSitemapTree } from './sitemap-fetcher.js';
export type {
  SitemapFetchOptions,
  SitemapDocumentResult,
  SitemapFetchFailure,
  SitemapFetchWarning,
  SitemapDuplicateEntry,
  SitemapDuplicateDocument,
  SitemapReferenceSource,
  SitemapReference,
  SitemapDuplicateReference,
  SitemapDocumentAlias,
  SitemapTreeResult,
} from './sitemap-fetcher.js';

export { parseRobotsTxt, evaluateRobotsAccess } from './robots-parser.js';
export { fetchRobotsTxt } from './robots-fetcher.js';
export type { RobotsFetchOptions, RobotsFetchResult, RobotsFetchStatus } from './robots-fetcher.js';
export type { RobotsRule, RobotsGroup, ParsedRobotsTxt, RobotsDecision } from './robots-parser.js';

export { discoverSiteUrls } from './site-discovery.js';
export type { SiteDiscoveryOptions, SiteDiscoveryResult, SiteDiscoveryUrl, RobotsAccessStatus } from './site-discovery.js';

export { parseHtmlPage } from './html-parser.js';
export { extractStructuredDataRelationships } from './structured-data-relationships.js';
export type { StructuredDataRelationship, StructuredDataRelationshipKind } from './structured-data-relationships.js';
export { summarizeStructuredData, inferPageTemplateSignal } from './page-template-signals.js';
export type { StructuredDataSummary, PageTemplateSignal, PageTemplateType } from './page-template-signals.js';
export type {
  HtmlParserOptions,
  HtmlParseDiagnostic,
  ParsedHeading,
  ParsedLink,
  ParsedImage,
  ParsedJsonLd,
  ParsedPage,
  ParsedMainContent,
} from './html-parser.js';
export { UrlQueue } from './url-queue.js';
export type { UrlQueueItem, UrlQueueOptions, UrlQueueSnapshot, UrlQueueOverflowSample, UrlQueueStatus } from './url-queue.js';

export { initializeCrawl, processCrawlBatch, runCrawl, validateSitemapPageLimit, SitemapPageLimitError, MAX_AUDIT_PAGES } from './crawl-runner.js';
export type { CrawlMode, CrawlRunnerOptions, CrawlRunnerResult, CrawledPageResult, CrawlSessionState, CrawlBatchResult, TemplateAuditSession } from './crawl-runner.js';

export { createTemplateAuditPlan, includeTemplateHreflangGroup, MAX_TEMPLATE_AUDIT_PAGES, TEMPLATE_AUDIT_UNSELECTED_REASON } from './template-audit.js';
export type { TemplateSitemapEntry, TemplateAuditGroup, TemplateAuditPlan } from './template-audit.js';
