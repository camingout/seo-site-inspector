import { describe, expect, it } from 'vitest';
import { runPageChecks } from './runner.js';
import type { CheckContext } from './types.js';

function createContext(headings: Array<{ level: number; text: string }>): CheckContext {
  return {
    url: 'https://example.com/page/',
    page: {
      title: 'Example',
      metaDescription: null,
      canonical: null,
      metaRobots: null,
      headings,
      images: [],
      diagnostics: {
        duplicateTitleElements: 0,
        duplicateMetaDescriptions: 0,
        duplicateCanonicals: 0,
        duplicateH1: 0,
        duplicateIds: 0,
        htmlParseErrorCount: 0,
        traversalTruncated: false,
        metadataTraversalTruncated: false,
        textExtractionTruncated: false,
      },
    },
  };
}

function runHeadingHierarchy(context: CheckContext) {
  return runPageChecks(context, { enabledChecks: ['heading_hierarchy'] })[0]!;
}

describe('heading_hierarchy', () => {
  it('reports the exact skipped level and the two headings involved', () => {
    const result = runHeadingHierarchy(createContext([
      { level: 1, text: 'Services' },
      { level: 3, text: 'Carburetor cleaning' },
      { level: 3, text: 'Chain replacement' },
    ]));

    expect(result.status).toBe('failed');
    expect(result.message).toBe('Пропущено рівні заголовків: H1 → H3');
    expect(result.evidence.levelJumps).toEqual([{
      from: 1,
      to: 3,
      previous: 'Services',
      current: 'Carburetor cleaning',
      previousIndex: 0,
      currentIndex: 1,
      missingLevels: [2],
    }]);
    expect(result.recommendation).toContain('додайте пропущений рівень');
  });

  it('does not report a hierarchy issue when levels are sequential', () => {
    const result = runHeadingHierarchy(createContext([
      { level: 1, text: 'Services' },
      { level: 2, text: 'Workshop services' },
      { level: 3, text: 'Carburetor cleaning' },
      { level: 3, text: 'Chain replacement' },
    ]));

    expect(result.status).toBe('passed');
    expect(result.evidence.levelJumps).toEqual([]);
  });

  it('reports empty headings separately from skipped levels', () => {
    const result = runHeadingHierarchy(createContext([
      { level: 1, text: 'Services' },
      { level: 2, text: '' },
    ]));

    expect(result.status).toBe('failed');
    expect(result.message).toContain('Знайдено порожні заголовки: 1');
    expect(result.evidence.emptyHeadingIndexes).toEqual([1]);
  });
});
