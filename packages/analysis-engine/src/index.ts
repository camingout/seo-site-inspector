export const PACKAGE_NAME = '@seo-inspector/analysis-engine';

export { analyzeCrawledPages } from './analyze.js';
export { toCheckContext } from './crawler-adapter.js';
export type {
  AnalyzeCrawledPagesInput,
  AuditAnalysisResult,
} from './types.js';
