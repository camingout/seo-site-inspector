export const PACKAGE_NAME = '@seo-inspector/analysis-engine';

export { analyzeCrawledPages } from './analyze.js';
export { analyzeCrawlResult } from './analyze-crawl.js';
export { analyzeUrlRelationships } from './relationship-analyzer.js';
export { analyzeSeoRelationshipDependencies } from './relationship-analyzer.js';
export type { AnalyzeCrawlResultInput } from './analyze-crawl.js';
export { toCheckContext } from './crawler-adapter.js';
export type {
  AnalyzeCrawledPagesInput,
  AuditAnalysisResult,
} from './types.js';

export { extractIeaFacts, getIeaExtractionCompleteness, toIeaRoleEvidence } from './intelligent-express/fact-extractor.js';
export { extractIeaPageSnapshot } from './intelligent-express/snapshot-extractor.js';
export type { ExtractIeaPageSnapshotInput, IeaExtractedPageSnapshot } from './intelligent-express/snapshot-extractor.js';
export type { ExtractIeaFactsInput, IeaExtractedFact } from './intelligent-express/fact-extractor.js';
