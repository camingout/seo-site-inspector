import type { CheckContext } from '@seo-inspector/checks-engine';
import type { ParsedPage } from '@seo-inspector/crawler';

/**
 * Converts crawler facts into the deliberately smaller input contract used by
 * page-level SEO checks. Network and persistence concerns stay in the crawler.
 */
export function toCheckContext(page: ParsedPage): CheckContext {
  return {
    url: page.sourceUrl,
    page: {
      title: page.title,
      metaDescription: page.metaDescription,
      canonical: page.canonical,
      metaRobots: page.metaRobots,
      htmlLang: page.htmlLang,
      hreflang: page.hreflang.map((entry) => ({ ...entry })),
      headings: page.headings.map(({ level, text }) => ({ level, text })),
      images: page.images.map(({ alt, hasAlt }) => ({ alt, hasAlt })),
      semanticStructure: {
        elementCounts: { ...page.semanticStructure.elementCounts },
        landmarkCounts: { ...page.semanticStructure.landmarkCounts },
        nestingIssues: page.semanticStructure.nestingIssues.map((issue) => ({ ...issue })),
        sectionsWithoutHeading: page.semanticStructure.sectionsWithoutHeading,
        articlesWithoutHeading: page.semanticStructure.articlesWithoutHeading,
      },
      diagnostics: {
        duplicateTitleElements: page.diagnostics.duplicateTitleElements,
        duplicateMetaDescriptions: page.diagnostics.duplicateMetaDescriptions,
        duplicateCanonicals: page.diagnostics.duplicateCanonicals,
        duplicateH1: page.diagnostics.duplicateH1,
        duplicateIds: page.diagnostics.duplicateIds,
        duplicateIdSamples: page.diagnostics.duplicateIdSamples.map((sample) => ({ ...sample })),
        htmlParseErrorCount: page.semanticStructure.parseErrorCount,
        traversalTruncated: page.semanticStructure.traversalTruncated,
        metadataTraversalTruncated: page.semanticStructure.metadataTraversalTruncated,
        textExtractionTruncated: page.diagnostics.textExtractionTruncated,
      },
    },
  };
}
