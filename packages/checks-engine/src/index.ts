export const PACKAGE_NAME = '@seo-inspector/checks-engine';

export { CHECK_REGISTRY, getCheck, listChecks } from './registry.js';
export { runPageChecks } from './runner.js';
export { runSitemapChecks } from './sitemap-checks.js';
export { classifyCheckResult } from './classification.js';
export type { ClassifiedCheckResult } from './classification.js';
export type { SitemapCheckContext } from './sitemap-checks.js';
export type {
  CheckConfidence,
  CheckContext,
  CheckDefinition,
  CheckResult,
  CheckResultClass,
  CheckResultClassification,
  CheckRunOptions,
  CheckScope,
  CheckSeverity,
  CheckStatus,
  CheckVisibility,
} from './types.js';
