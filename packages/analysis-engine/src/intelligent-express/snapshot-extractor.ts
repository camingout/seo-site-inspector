import type { IeaExtractionCompleteness } from '@seo-inspector/shared';
import type { ParsedPage } from '@seo-inspector/crawler';
import { extractIeaFacts, getIeaExtractionCompleteness, getIeaListingEvidenceCompleteness, type IeaExtractedFact } from './fact-extractor.js';
import type { IeaTextContentSpan } from './text-content-classifier.js';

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
  /** Heading and bounded main-text spans for contextual role interpretation. */
  mainContentSpans: IeaTextContentSpan[] | null;
  completeness: IeaExtractionCompleteness;
  /** Completeness of the structured listing inventory plus visible item-link corroboration. */
  listingEvidenceCompleteness?: 'complete' | 'partial' | 'unknown';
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
    mainContentSpans: input.page.mainContent ? [
      ...input.page.mainContent.headings.map((heading, index) => ({
        id: `heading-${index + 1}-h${heading.level}`,
        kind: heading.level === 1 ? 'h1' as const : 'heading' as const,
        text: heading.text,
      })),
      ...(input.page.mainContent.text?.trim() ? [{ id: 'main-content-text', kind: 'paragraph' as const, text: input.page.mainContent.text }] : []),
    ] : null,
    completeness: getIeaExtractionCompleteness(input.page),
    listingEvidenceCompleteness: getIeaListingEvidenceCompleteness(input.page),
  };
}
