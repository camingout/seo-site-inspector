import { describe, expect, it } from 'vitest';
import type { ParsedPage } from '@seo-inspector/crawler';
import { assessIeaLanguages } from './language-assessment.js';
import { languageAssessmentCalibrationFixtures } from './language-assessment-calibration-fixtures.js';

describe('IEA language assessment calibration fixtures', () => {
  it('has unique fixture and page identifiers', () => {
    const fixtureIds = languageAssessmentCalibrationFixtures.map((fixture) => fixture.id);
    expect(new Set(fixtureIds).size).toBe(fixtureIds.length);

    for (const fixture of languageAssessmentCalibrationFixtures) {
      const pageIds = fixture.pages.map((page) => page.id);
      expect(new Set(pageIds).size).toBe(pageIds.length);
      expect(fixture.purpose.trim()).not.toBe('');
      expect(fixture.scopeStartUrl).toMatch(/^https:\/\//);
    }
  });

  it('executes every fixture against the read-only language assessor', () => {
    for (const fixture of languageAssessmentCalibrationFixtures) {
      const pages = fixture.pages.map((item) => ({
        observationId: item.id,
        page: {
          sourceUrl: item.sourceUrl,
          htmlLang: item.htmlLang,
          hreflang: item.hreflang,
        } as unknown as ParsedPage,
      }));
      const result = assessIeaLanguages(pages, fixture.scopeStartUrl);

      expect(result.observedLanguages, fixture.id).toEqual(fixture.expected.observedLanguages);
      expect(result.declaredAlternateLanguages, fixture.id).toEqual(fixture.expected.declaredAlternateLanguages);
      expect(result.multilingualEvidence, fixture.id).toBe(fixture.expected.multilingualEvidence);
      expect(result.alternates.map((alternate) => alternate.status).sort(), fixture.id)
        .toEqual([...fixture.expected.alternateStatuses].sort());
      expect(result.invalidHtmlLangUrls, fixture.id).toEqual(fixture.expected.invalidHtmlLangUrls);
      expect(result.outOfScopePageUrls, fixture.id).toEqual(fixture.expected.outOfScopePageUrls);
    }
  });

  it('covers reciprocal, non-reciprocal, mismatched, and unobserved alternate targets', () => {
    const ids = new Set(languageAssessmentCalibrationFixtures.map((fixture) => fixture.id));
    for (const id of [
      'language-observed-reciprocal-counterparts',
      'language-declared-unobserved-counterpart',
      'language-observed-non-reciprocal-counterpart',
      'language-observed-target-mismatch',
      'language-invalid-html-lang-and-hreflang',
      'language-out-of-scope-alternate',
      'language-regional-variants-single-family',
      'language-invalid-alternate-target-url',
      'language-observed-target-with-unknown-html-lang',
      'language-source-html-lang-unknown',
      'language-observed-page-outside-crawl-scope',
    ]) {
      expect(ids.has(id), `Missing language assessment fixture: ${id}`).toBe(true);
    }
  });
});
