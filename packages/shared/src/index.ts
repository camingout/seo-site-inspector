export const PACKAGE_NAME = '@seo-inspector/shared';

export {
  auditLifecycleInputSchema,
  auditLifecycleSchema,
  auditReportKindSchema,
  crawlSessionKindSchema,
  crawlSessionStatusSchema,
  deriveAuditLifecycle,
} from './audit-lifecycle.js';
export type {
  AuditLifecycle,
  AuditLifecycleInput,
  AuditReportKind,
  CrawlSessionKind,
  CrawlSessionStatus,
} from './audit-lifecycle.js';
