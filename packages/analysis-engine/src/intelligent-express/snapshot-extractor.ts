import type { IeaExtractionCompleteness } from '@seo-inspector/shared';
import type { ParsedPage } from '@seo-inspector/crawler';
import { extractIeaFacts, getIeaExtractionCompleteness, type IeaExtractedFact } from './fact-extractor.js';

export interface ExtractIeaPageSnapshotInput {
  observationId: string;
  page: ParsedPage;
}

export interface IeaExtractedPageSnapshot {
  pageUrl: string;
  facts: IeaExtractedFact[];
  /** Bounded main-landmark text for later role assessment; null for legacy snapshots. */
  mainContentText: string | null;
  /** Explicit text truncation state; null when the source snapshot predates this field. */
  mainContentTextTruncated: boolean | null;
  completeness: IeaExtractionCompleteness;
}

/**
 * Extracts facts and their source-snapshot completeness together.
 * This is a read-only convenience boundary; it does not score or classify facts.
 */
export function extractIeaPageSnapshot(input: ExtractIeaPageSnapshotInput): IeaExtractedPageSnapshot {
  return {
    pageUrl: input.page.sourceUrl,
    facts: extractIeaFacts(input),
    mainContentText: input.page.mainContent?.text ?? null,
    mainContentTextTruncated: input.page.mainContent?.textTruncated ?? null,
    completeness: getIeaExtractionCompleteness(input.page),
  };
}
