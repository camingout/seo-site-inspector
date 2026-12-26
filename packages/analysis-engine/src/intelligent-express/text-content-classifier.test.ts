import { describe, expect, it } from 'vitest';
import { ieaLayerTwoTextFixtures } from './layer-two-text-fixtures.js';
import { assessIeaTextContent } from './text-content-classifier.js';

describe('assessIeaTextContent', () => {
  it('emits the reviewed contextual signals for every multilingual text fixture', () => {
    for (const fixture of ieaLayerTwoTextFixtures) {
      const result = assessIeaTextContent({
        pageUrl: 'https://example.com/page',
        observationId: fixture.id,
        htmlLang: fixture.htmlLang,
        spans: fixture.mainContent,
        completeness: fixture.extraction === 'truncated' ? 'partial' : 'complete',
      });

      expect(result.disposition, fixture.id).toBe(fixture.expectedDisposition === 'lexical_unavailable'
        ? 'lexical_unavailable'
        : fixture.expectedDisposition === 'abstain' ? 'abstain' : 'signals_available');

      for (const signal of result.signals) {
        expect(signal.sourceUrl).toBe('https://example.com/page');
        expect(signal.sourceObservationId).toBe(fixture.id);
        expect(signal.extractionCompleteness).toBe(fixture.extraction === 'truncated' ? 'partial' : 'complete');
        expect(signal.polarity).toBe(signal.status === 'candidate' ? 'supports' : 'context_only');
        expect('contribution' in signal).toBe(false);
        if (signal.status === 'context_only') expect(signal.evidenceFamily).toBeNull();
        else expect(['main_content_semantics', 'role_specific_content_facts']).toContain(signal.evidenceFamily);
      }

      for (const expected of fixture.expectedSignals) {
        expect(result.signals, `${fixture.id}: missing ${expected.patternId}`).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              role: expected.role,
              patternId: expected.patternId,
              contextRuleId: expected.contextRuleId,
              status: expected.polarity === 'context_only' || fixture.extraction !== 'complete'
                ? 'context_only'
                : 'candidate',
            }),
          ]),
        );
      }
      for (const absent of fixture.expectedAbsentRoles) {
        expect(
          result.signals.some((signal) => signal.role === absent.role && signal.status === 'candidate'),
          `${fixture.id}: unexpected qualifying ${absent.role} signal (${absent.reason})`,
        ).toBe(false);
      }
    }
  });

  it('uses explicit BCP 47 html lang and maps regional variants to a supported pack', () => {
    const result = assessIeaTextContent({
      pageUrl: 'https://example.com/article',
      observationId: 'regional-language',
      htmlLang: 'en-GB',
      spans: [
        { id: 'h1', kind: 'h1', text: 'How to choose touring gloves' },
        { id: 'p1', kind: 'paragraph', text: 'This guide compares several designs and explains how fit affects comfort.' },
        { id: 'p2', kind: 'paragraph', text: 'Compare the construction before choosing a pair.' },
      ],
      completeness: 'complete',
    });
    expect(result.language).toBe('en');
    expect(result.languageStatus).toBe('supported');
    expect(result.signals.map((signal) => signal.patternId)).toContain('article.sustained_explanatory_body');
  });

  it('does not infer language from text when html lang is missing, invalid, or unsupported', () => {
    for (const htmlLang of [null, 'not_a_language_tag', 'de']) {
      const result = assessIeaTextContent({
        pageUrl: 'https://example.com/service',
        observationId: 'unknown-language',
        htmlLang,
        spans: [{ id: 'h1', kind: 'h1', text: 'Хімчистка диванів' }],
        completeness: 'complete',
      });
      expect(result.language).toBeNull();
      expect(result.signals).toEqual([]);
      expect(result.disposition).toBe('lexical_unavailable');
    }
  });

  it('downgrades positive-looking matches to context only when extraction is incomplete', () => {
    const result = assessIeaTextContent({
      pageUrl: 'https://example.com/service',
      observationId: 'truncated',
      htmlLang: 'uk',
      spans: [
        { id: 'h1', kind: 'h1', text: 'Ремонт пральних машин' },
        { id: 'p1', kind: 'paragraph', text: 'Виконуємо ремонт пральних машин різних виробників.' },
      ],
      completeness: 'partial',
    });
    expect(result.disposition).toBe('abstain');
    expect(result.signals.length).toBeGreaterThan(0);
    expect(result.signals.every((signal) => signal.status === 'context_only')).toBe(true);
  });

  it('does not let a booking CTA or product price classify a page on its own', () => {
    const serviceCta = assessIeaTextContent({
      pageUrl: 'https://example.com/page',
      observationId: 'cta-only',
      htmlLang: 'en',
      spans: [{ id: 'p1', kind: 'paragraph', text: 'Request a visit and choose a convenient appointment.' }],
      completeness: 'complete',
    });
    expect(serviceCta.signals.map((signal) => signal.status)).toEqual(['context_only']);

    const priceOnly = assessIeaTextContent({
      pageUrl: 'https://example.com/page',
      observationId: 'price-only',
      htmlLang: 'en',
      spans: [{ id: 'p1', kind: 'paragraph', text: 'Price: £84.95. In stock and ready to dispatch.' }],
      completeness: 'complete',
    });
    expect(priceOnly.signals).toEqual([]);
  });

  it('keeps output deterministic and preserves exact source span provenance', () => {
    const input = {
      pageUrl: 'https://example.com/service',
      observationId: 'deterministic',
      htmlLang: 'en',
      spans: [
        { id: 'h1', kind: 'h1' as const, text: 'Residential carpet cleaning' },
        { id: 'p1', kind: 'paragraph' as const, text: 'We deep-clean fitted carpets and rugs to remove dirt and stains.' },
        { id: 'p2', kind: 'paragraph' as const, text: 'A technician inspects the fibres and selects a suitable treatment.' },
        { id: 'p3', kind: 'paragraph' as const, text: 'The treatment helps the carpet dry without residue.' },
      ],
      completeness: 'complete' as const,
    };
    const first = assessIeaTextContent(input);
    const second = assessIeaTextContent(input);
    expect(first).toEqual(second);
    expect(first.signals.every((signal) => signal.sourceObservationId === 'deterministic')).toBe(true);
    expect(first.signals.every((signal) => signal.sourceUrl === input.pageUrl)).toBe(true);
    expect(first.signals.every((signal) => signal.sourceSpanIds.length > 0)).toBe(true);
    expect(first.signals.every((signal) => signal.languagePackVersion === 'iea-text-uk-ru-en-v1')).toBe(true);
  });
});
