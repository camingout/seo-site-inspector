import { describe, expect, it } from 'vitest';
import { ieaLayerTwoTextFixtures } from './layer-two-text-fixtures.js';

describe('IEA second-layer multilingual text fixtures', () => {
  it('has stable unique fixture and span identifiers', () => {
    const fixtureIds = ieaLayerTwoTextFixtures.map((fixture) => fixture.id);
    expect(new Set(fixtureIds).size).toBe(fixtureIds.length);

    for (const fixture of ieaLayerTwoTextFixtures) {
      const spanIds = fixture.mainContent.map((span) => span.id);
      expect(new Set(spanIds).size).toBe(spanIds.length);
      expect(fixture.id).toMatch(/^l2-/);
      expect(fixture.purpose.trim()).not.toBe('');
      expect(fixture.mainContent.length).toBeGreaterThan(0);
    }
  });

  it('grounds every expected signal in an explicit main-content source span', () => {
    for (const fixture of ieaLayerTwoTextFixtures) {
      const spanIds = new Set(fixture.mainContent.map((span) => span.id));
      for (const signal of fixture.expectedSignals) {
        expect(signal.id.trim()).not.toBe('');
        expect(signal.patternId.trim()).not.toBe('');
        expect(signal.contextRuleId.trim()).not.toBe('');
        expect(signal.deduplicationKey.trim()).not.toBe('');
        expect(signal.sourceSpanIds.length).toBeGreaterThan(0);
        for (const sourceSpanId of signal.sourceSpanIds) {
          expect(spanIds.has(sourceSpanId), `${fixture.id}/${signal.id} references non-main-content span ${sourceSpanId}`).toBe(true);
        }
      }
    }
  });

  it('keeps global navigation, footer, and cookie content outside signal provenance', () => {
    for (const fixture of ieaLayerTwoTextFixtures) {
      const excludedIds = new Set((fixture.excludedContent ?? []).map((span) => span.id));
      for (const signal of fixture.expectedSignals) {
        for (const sourceSpanId of signal.sourceSpanIds) {
          expect(excludedIds.has(sourceSpanId)).toBe(false);
        }
      }
    }

    const chromeFixture = ieaLayerTwoTextFixtures.find(
      (fixture) => fixture.id === 'l2-en-service-words-in-global-chrome-only',
    );
    expect(chromeFixture?.excludedContent?.map((span) => span.region)).toContain('global_navigation');
    expect(chromeFixture?.excludedContent?.map((span) => span.region)).toContain('footer');
    expect(chromeFixture?.expectedAbsentRoles.map((item) => item.role)).toContain('service_detail');
  });

  it('uses only an explicit supported html lang for lexical fixtures', () => {
    const supported = ieaLayerTwoTextFixtures.filter((fixture) => fixture.language !== 'unknown');
    expect(supported.length).toBeGreaterThan(0);
    for (const fixture of supported) {
      expect(fixture.htmlLang).not.toBeNull();
      expect(fixture.languageBasis).toBe('valid_html_lang');
    }

    const unknown = ieaLayerTwoTextFixtures.filter((fixture) => fixture.language === 'unknown');
    expect(unknown.length).toBeGreaterThan(0);
    for (const fixture of unknown) {
      expect(fixture.expectedSignals).toHaveLength(0);
      expect(fixture.expectedDisposition).toBe('lexical_unavailable');
    }
  });

  it('does not treat incomplete content as negative evidence or a qualified role', () => {
    const incomplete = ieaLayerTwoTextFixtures.filter((fixture) => fixture.extraction === 'truncated');
    expect(incomplete.length).toBeGreaterThan(0);
    for (const fixture of incomplete) {
      expect(fixture.expectedDisposition).toBe('abstain');
      expect(fixture.expectedSignals.every((signal) => signal.polarity === 'context_only')).toBe(true);
    }
  });

  it('keeps repeated claims within one deduplication unit', () => {
    const fixture = ieaLayerTwoTextFixtures.find(
      (item) => item.id === 'l2-uk-duplicate-claim-deduplication',
    );
    const identity = fixture?.expectedSignals.filter(
      (signal) => signal.patternId === 'product.single_item_identity',
    );
    expect(identity).toHaveLength(1);
    expect(identity?.[0]?.sourceSpanIds).toEqual(['h1', 'p1']);
    expect(identity?.[0]?.deduplicationKey).toBe('product-identity-duplicate-claim');
  });

  it('covers service, product, editorial, and hard-negative contexts across the initial languages', () => {
    const byId = new Map(ieaLayerTwoTextFixtures.map((fixture) => [fixture.id, fixture]));
    for (const id of [
      'l2-uk-service-detail-no-schema',
      'l2-ru-service-detail-no-schema',
      'l2-en-service-detail-no-schema',
      'l2-uk-product-detail',
      'l2-en-product-detail',
      'l2-ru-article',
      'l2-en-article-product-mentions',
      'l2-uk-about-incidental-service-terms',
      'l2-en-service-words-in-global-chrome-only',
      'l2-uk-duplicate-claim-deduplication',
      'l2-uk-truncated-service-content',
      'l2-unknown-language-no-lexical-classification',
    ]) {
      expect(byId.has(id), `Missing text fixture: ${id}`).toBe(true);
    }

    const serviceLanguages = ['uk', 'ru', 'en'].map((language) =>
      ieaLayerTwoTextFixtures.some((fixture) =>
        fixture.language === language
        && fixture.expectedSignals.some((signal) => signal.role === 'service_detail' && signal.polarity === 'supports'),
      ),
    );
    expect(serviceLanguages).toEqual([true, true, true]);
  });

  it('does not introduce numeric scoring or claim runtime classifier output', () => {
    const serialized = JSON.stringify(ieaLayerTwoTextFixtures);
    expect(serialized).not.toMatch(/"(score|weight|contribution|penalty)"\s*:/);
    expect(serialized).not.toMatch(/"finalRole"\s*:/);
  });
});
