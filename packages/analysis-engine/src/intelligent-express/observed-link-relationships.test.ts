import { describe, expect, it } from 'vitest';
import type { IeaExtractedFact } from './fact-extractor.js';
import { resolveIeaObservedLinks } from './observed-link-relationships.js';

function linkFact(input: {
  sourceUrl: string;
  targetUrl: string;
  observationId?: string;
  factKey?: string;
}): IeaExtractedFact {
  const observationId = input.observationId ?? 'obs-1';
  return {
    factKey: input.factKey ?? JSON.stringify([input.sourceUrl, input.targetUrl]),
    contradictionKey: null,
    family: 'internal_link_relationships',
    signalId: 'main_content_internal_link_target',
    polarity: 'supports',
    sourceObservationId: observationId,
    sourceUrl: input.sourceUrl,
    explanation: 'Main-content internal link target.',
    value: input.targetUrl,
    subject: input.sourceUrl,
    predicate: 'main_content_link_target',
    scope: 'page',
    provenance: ['main_content'],
    sourceObservations: [{ observationId, sourceUrl: input.sourceUrl }],
  };
}

describe('resolveIeaObservedLinks', () => {
  it('joins only targets present in the supplied in-scope snapshot', () => {
    const result = resolveIeaObservedLinks({
      scopeStartUrl: 'https://example.com/',
      observedPageUrls: ['https://example.com/', 'https://www.example.com/about'],
      facts: [
        linkFact({ sourceUrl: 'https://example.com/', targetUrl: 'https://www.example.com/about' }),
        linkFact({ sourceUrl: 'https://example.com/', targetUrl: 'https://example.com/not-in-snapshot' }),
      ],
    });

    expect(result.relationships.map(({ targetUrl, status }) => ({ targetUrl, status }))).toEqual([
      { targetUrl: 'https://example.com/not-in-snapshot', status: 'not_observed' },
      { targetUrl: 'https://www.example.com/about', status: 'observed' },
    ]);
  });

  it('keeps out-of-scope targets distinct from unobserved in-scope targets', () => {
    const result = resolveIeaObservedLinks({
      scopeStartUrl: 'https://example.com/',
      observedPageUrls: ['https://blog.example.com/article'],
      facts: [
        linkFact({ sourceUrl: 'https://example.com/', targetUrl: 'https://blog.example.com/article' }),
        linkFact({ sourceUrl: 'https://example.com/', targetUrl: 'https://example.com/missing' }),
      ],
    });

    expect(result.relationships.map((item) => item.status)).toEqual(['out_of_scope', 'not_observed']);
    expect(result.relationships.find((item) => item.status === 'out_of_scope')?.targetUrl)
      .toBe('https://blog.example.com/article');
  });

  it('ignores facts sourced from arbitrary subdomains', () => {
    const result = resolveIeaObservedLinks({
      scopeStartUrl: 'https://example.com/',
      observedPageUrls: ['https://example.com/'],
      facts: [
        linkFact({ sourceUrl: 'https://shop.example.com/page', targetUrl: 'https://example.com/' }),
      ],
    });

    expect(result.relationships).toEqual([]);
    expect(result.ignoredOutOfScopeSourceCount).toBe(1);
  });

  it('normalizes URL fragments and merges duplicate edges while preserving observations', () => {
    const result = resolveIeaObservedLinks({
      scopeStartUrl: 'https://example.com/',
      observedPageUrls: ['https://example.com/about'],
      facts: [
        linkFact({
          sourceUrl: 'https://example.com/#top',
          targetUrl: 'https://example.com/about#team',
          observationId: 'obs-a',
          factKey: 'fact-a',
        }),
        linkFact({
          sourceUrl: 'https://example.com/',
          targetUrl: 'https://example.com/about',
          observationId: 'obs-b',
          factKey: 'fact-b',
        }),
      ],
    });

    expect(result.relationships).toHaveLength(1);
    expect(result.relationships[0]).toMatchObject({
      sourceUrl: 'https://example.com/',
      targetUrl: 'https://example.com/about',
      status: 'observed',
      factKeys: ['fact-a', 'fact-b'],
      sourceObservations: [
        { observationId: 'obs-a', sourceUrl: 'https://example.com/#top' },
        { observationId: 'obs-b', sourceUrl: 'https://example.com/' },
      ],
    });
  });

  it('does not treat an unobserved target as a broken link', () => {
    const result = resolveIeaObservedLinks({
      scopeStartUrl: 'https://example.com/',
      observedPageUrls: ['https://example.com/'],
      facts: [
        linkFact({ sourceUrl: 'https://example.com/', targetUrl: 'https://example.com/outside-sample' }),
      ],
    });

    expect(result.relationships[0]?.status).toBe('not_observed');
  });

  it('retains malformed targets as invalid without attempting to resolve them', () => {
    const result = resolveIeaObservedLinks({
      scopeStartUrl: 'https://example.com/',
      observedPageUrls: ['https://example.com/'],
      facts: [
        linkFact({ sourceUrl: 'https://example.com/', targetUrl: 'javascript:alert(1)' }),
      ],
    });

    expect(result.relationships[0]?.status).toBe('invalid_target');
  });
});
