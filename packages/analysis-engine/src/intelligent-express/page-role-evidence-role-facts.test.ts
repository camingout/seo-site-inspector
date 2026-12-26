import { describe, expect, it } from 'vitest';
import type { IeaExtractedPageSnapshot } from './snapshot-extractor.js';
import { assessIeaPageRoleEvidence } from './page-role-evidence.js';
import { ieaLayerTwoTextFixtures } from './layer-two-text-fixtures.js';

describe('page-role evidence role facts without structural hints', () => {
  it('attaches same-page role-specific facts to a text-derived article candidate', () => {
    const pageUrl = 'https://example.com/article';
    const snapshot: IeaExtractedPageSnapshot = {
      pageUrl,
      facts: [{
        factKey: 'page:article_author:jane-doe',
        contradictionKey: null,
        family: 'role_specific_content_facts',
        signalId: 'jsonld_article_author',
        polarity: 'supports',
        sourceObservationId: 'obs-article',
        sourceUrl: pageUrl,
        explanation: 'Article author extracted from JSON-LD.',
        value: 'Jane Doe',
        subject: pageUrl,
        predicate: 'article_author',
        scope: 'page',
        provenance: ['json_ld'],
      }],
      mainContentText: 'This guide compares several designs and explains how fit affects comfort. Compare the construction before choosing a pair.',
      mainContentTextTruncated: false,
      mainContentSpans: [
        { id: 'h1', kind: 'h1', text: 'How to choose touring gloves' },
        { id: 'p1', kind: 'paragraph', text: 'This guide compares several designs and explains how fit affects comfort.' },
        { id: 'p2', kind: 'paragraph', text: 'Compare the construction before choosing a pair.' },
      ],
      completeness: {
        document: 'complete',
        structuredData: 'complete',
        mainContent: 'complete',
      },
    };

    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-article',
      htmlLang: 'en',
      snapshot,
    });

    const article = result.candidates.find((candidate) => candidate.role === 'article');
    expect(result.structuralStatus).toBe('no_structural_hint');
    expect(article).toBeDefined();
    expect(article?.structuralHint).toBe(false);
    expect(article?.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({
        signalId: 'jsonld_article_author',
        family: 'role_specific_content_facts',
        factKey: 'page:article_author:jane-doe',
      }),
    ]));
  });

  it('retains contradictory role facts on a text-derived candidate without treating them as positive support', () => {
    const pageUrl = 'https://example.com/article';
    const snapshot: IeaExtractedPageSnapshot = {
      pageUrl,
      facts: [{
        factKey: 'page:article_author:conflict',
        contradictionKey: 'page:article_author',
        family: 'role_specific_content_facts',
        signalId: 'jsonld_article_author_conflict',
        polarity: 'contradicts',
        sourceObservationId: 'obs-article-conflict',
        sourceUrl: pageUrl,
        explanation: 'Conflicting author observations were retained.',
        value: 'Jane Doe',
        subject: pageUrl,
        predicate: 'article_author',
        scope: 'page',
        provenance: ['json_ld'],
      }],
      mainContentText: 'This guide compares several designs and explains how fit affects comfort. Compare the construction before choosing a pair.',
      mainContentTextTruncated: false,
      mainContentSpans: [
        { id: 'h1', kind: 'h1', text: 'How to choose touring gloves' },
        { id: 'p1', kind: 'paragraph', text: 'This guide compares several designs and explains how fit affects comfort.' },
        { id: 'p2', kind: 'paragraph', text: 'Compare the construction before choosing a pair.' },
      ],
      completeness: { document: 'complete', structuredData: 'complete', mainContent: 'complete' },
    };

    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-article-conflict',
      htmlLang: 'en',
      snapshot,
    });
    const article = result.candidates.find((candidate) => candidate.role === 'article');

    expect(article).toBeDefined();
    expect(article?.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({
        signalId: 'jsonld_article_author_conflict',
        polarity: 'contradicts',
        family: 'role_specific_content_facts',
      }),
    ]));
    expect(article?.evidence.find((item) => item.signalId === 'jsonld_article_author_conflict')?.polarity)
      .toBe('contradicts');
  });

  it('does not create a candidate from a role-specific fact without an independent candidate signal', () => {
    const pageUrl = 'https://example.com/page';
    const snapshot: IeaExtractedPageSnapshot = {
      pageUrl,
      facts: [{
        factKey: 'page:article_author:jane-doe',
        contradictionKey: null,
        family: 'role_specific_content_facts',
        signalId: 'jsonld_article_author',
        polarity: 'supports',
        sourceObservationId: 'obs-isolated-fact',
        sourceUrl: pageUrl,
        explanation: 'Article author extracted from JSON-LD.',
        value: 'Jane Doe',
        subject: pageUrl,
        predicate: 'article_author',
        scope: 'page',
        provenance: ['json_ld'],
      }],
      mainContentText: null,
      mainContentTextTruncated: false,
      mainContentSpans: [],
      completeness: {
        document: 'complete',
        structuredData: 'complete',
        mainContent: 'complete',
      },
    };

    const result = assessIeaPageRoleEvidence({
      observationId: 'obs-isolated-fact',
      htmlLang: 'en',
      snapshot,
    });

    expect(result.candidates).toEqual([]);
  });


describe('page-role evidence negative and incomplete fixture integration', () => {
  function assessFixture(fixtureId: string) {
    const fixture = ieaLayerTwoTextFixtures.find((item) => item.id === fixtureId);
    if (!fixture) throw new Error(`Missing fixture: ${fixtureId}`);
    const completeness = fixture.extraction === 'complete' ? 'complete' : 'partial';
    return assessIeaPageRoleEvidence({
      observationId: fixture.id,
      htmlLang: fixture.htmlLang,
      snapshot: {
        pageUrl: `https://example.com/${fixture.id}`,
        facts: [],
        mainContentText: fixture.mainContent.map((span) => span.text).join(' '),
        mainContentTextTruncated: fixture.extraction === 'truncated',
        mainContentSpans: fixture.mainContent.map((span) => ({ ...span })),
        completeness: {
          document: 'complete',
          structuredData: 'complete',
          mainContent: completeness,
        },
      },
    });
  }

  it('does not turn incidental service mentions on an about page into a service candidate', () => {
    const result = assessFixture('l2-uk-about-incidental-service-terms');

    expect(result.candidates.map((candidate) => candidate.role)).toContain('about_organization');
    expect(result.candidates.some((candidate) => candidate.role === 'service_detail')).toBe(false);
  });

  it('keeps truncated service-looking content contextual and abstains from a service candidate', () => {
    const result = assessFixture('l2-uk-truncated-service-content');

    expect(result.textDisposition).toBe('abstain');
    expect(result.candidates.some((candidate) => candidate.role === 'service_detail')).toBe(false);
    expect(result.contextualSignals.some((signal) =>
      signal.role === 'service_detail' && signal.status === 'context_only',
    )).toBe(true);
  });

  it('does not create a candidate from service language found only in global chrome', () => {
    const result = assessFixture('l2-en-service-words-in-global-chrome-only');

    expect(result.candidates.some((candidate) => candidate.role === 'service_detail')).toBe(false);
  });
});
});
