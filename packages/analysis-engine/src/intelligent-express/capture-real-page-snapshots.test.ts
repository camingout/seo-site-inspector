import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { runCrawl } from '@seo-inspector/crawler';
import { assessIeaPageRoleSnapshot } from './page-role-runtime.js';
import { extractIeaPageSnapshot } from './snapshot-extractor.js';

const urls = (process.env.IEA_SNAPSHOT_URLS ?? '')
  .split(',')
  .map((url) => url.trim())
  .filter(Boolean);
const outputPath = process.env.IEA_SNAPSHOT_OUTPUT?.trim()
  || '/tmp/iea-real-page-snapshots.json';

/**
 * Opt-in, local-only capture harness. It fetches each explicitly supplied URL
 * with the same crawler/parser, but does not create an audit, call the web app,
 * write to Neon, or deploy anything. Normal CI skips this test when no URLs
 * are supplied.
 */
describe.skipIf(urls.length === 0)('manual real-page ParsedPage snapshot capture', () => {
  it('captures bounded ParsedPage projections and shadow role assessments', async () => {
    const captured: Array<Record<string, unknown>> = [];

    for (const url of urls) {
      const crawl = await runCrawl({
        startUrl: url,
        mode: 'crawl',
        maxPages: 1,
        maxDepth: 0,
        concurrency: 1,
        timeoutMs: 20_000,
        maxHtmlBytes: 2_000_000,
        followRelationshipTargets: false,
      });
      const page = crawl.pages.find((result) => result.parsed)?.parsed;
      if (!page) {
        captured.push({
          requestedUrl: url,
          error: crawl.crawlBlockedReason ?? 'The crawler did not produce a ParsedPage.',
        });
        continue;
      }

      const observationId = `manual-capture:${page.sourceUrl}`;
      const snapshot = extractIeaPageSnapshot({ observationId, page });
      const assessment = assessIeaPageRoleSnapshot({
        observationId,
        htmlLang: page.htmlLang,
        snapshot,
      });

      captured.push({
        requestedUrl: url,
        capturedAt: new Date().toISOString(),
        assessment: {
          selectedRole: assessment.assessment.selectedRole,
          confidence: assessment.assessment.confidence,
          normalizedScore: assessment.assessment.normalizedScore,
          abstentionReason: assessment.assessment.abstentionReason,
          hardGatesPassed: assessment.assessment.hardGatesPassed,
        },
        parsedPage: {
          sourceUrl: page.sourceUrl,
          htmlLang: page.htmlLang,
          title: page.title,
          jsonLd: page.jsonLd,
          structuredData: page.structuredData,
          structuredDataRelationships: page.structuredDataRelationships,
          mainContent: page.mainContent,
          semanticStructure: page.semanticStructure,
          diagnostics: page.diagnostics,
        },
      });
    }

    await writeFile(outputPath, JSON.stringify(captured, null, 2), 'utf8');
    expect(captured.length).toBe(urls.length);
    expect(captured.every((item) => 'parsedPage' in item)).toBe(true);
  });
});
