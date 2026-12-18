export const PACKAGE_NAME = '@seo-inspector/checks-engine';

export { CHECK_REGISTRY, getCheck, listChecks } from './registry.js';
export { runPageChecks } from './runner.js';
export { runSitemapChecks } from './sitemap-checks.js';
export type { SitemapCheckContext } from './sitemap-checks.js';
export type {
  CheckContext,
  CheckDefinition,
  CheckResult,
  CheckRunOptions,
  CheckScope,
  CheckSeverity,
  CheckStatus,
} from './types.js';
