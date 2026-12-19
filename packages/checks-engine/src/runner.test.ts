import { describe, expect, it } from 'vitest';
import { CHECK_REGISTRY, getCheck, listChecks, runPageChecks, type CheckContext } from './index.js';

const context: CheckContext = {
  url: 'https://example.com/',
  page: {
    title: null,
    metaDescription: null,
    canonical: null,
    metaRobots: null,
    headings: [],
    images: [{ alt: null, hasAlt: false }, { alt: '', hasAlt: true }],
    diagnostics: {
      duplicateTitleElements: 0,
      duplicateMetaDescriptions: 0,
      duplicateCanonicals: 0,
      duplicateH1: 0,
    },
  },
};

describe('Checks Engine registry and runner', () => {
  it('exposes unique check definitions with required metadata', () => {
    const checks = listChecks();
    expect(checks.length).toBeGreaterThan(0);
    expect(new Set(checks.map((check) => check.id)).size).toBe(checks.length);
    for (const check of checks) {
      expect(check.id).toBeTruthy();
      expect(check.name).toBeTruthy();
      expect(check.version).toBeTruthy();
      expect(typeof check.run).toBe('function');
    }
    expect(CHECK_REGISTRY).toBe(checks);
    expect(getCheck('missing_title')?.severity).toBe('error');
    expect(getCheck('unknown_check')).toBeUndefined();
  });

  it('reports missing metadata, H1 and canonical with actionable results', () => {
    const results = runPageChecks(context);
    expect(results).toHaveLength(CHECK_REGISTRY.length);
    expect(results.find((item) => item.check === 'missing_title')).toMatchObject({
      status: 'failed', severity: 'error', message: 'Відсутній Title',
    });
    expect(results.find((item) => item.check === 'missing_meta_description')?.status).toBe('failed');
    expect(results.find((item) => item.check === 'missing_h1')?.status).toBe('failed');
    expect(results.find((item) => item.check === 'missing_canonical')?.status).toBe('failed');
  });

  it('reports duplicate metadata and canonical declarations from parser diagnostics', () => {
    const duplicateContext: CheckContext = {
      ...context,
      page: {
        ...context.page,
        metaDescription: 'First description',
        canonical: 'https://example.com/first',
        diagnostics: {
          ...context.page.diagnostics,
          duplicateMetaDescriptions: 2,
          duplicateCanonicals: 1,
        },
      },
    };
    const results = runPageChecks(duplicateContext);
    expect(results.find((item) => item.check === 'duplicate_meta_description')).toMatchObject({
      status: 'failed',
      severity: 'warning',
      evidence: { duplicateCount: 2 },
    });
    expect(results.find((item) => item.check === 'duplicate_canonical')).toMatchObject({
      status: 'failed',
      severity: 'warning',
      evidence: { duplicateCount: 1 },
    });
  });

  it('passes duplicate declaration checks when parser diagnostics are clear', () => {
    const results = runPageChecks(context);
    expect(results.find((item) => item.check === 'duplicate_meta_description')?.status).toBe('passed');
    expect(results.find((item) => item.check === 'duplicate_canonical')?.status).toBe('passed');
  });

  it('reports incomplete HTML extraction when parser diagnostics indicate truncation or parse errors', () => {
    const result = runPageChecks({
      ...context,
      page: {
        ...context.page,
        diagnostics: {
          ...context.page.diagnostics,
          htmlParseErrorCount: 2,
          traversalTruncated: true,
          metadataTraversalTruncated: false,
          textExtractionTruncated: false,
        },
      },
    }).find((item) => item.check === 'html_extraction_incomplete');

    expect(result).toMatchObject({
      status: 'failed',
      severity: 'warning',
      evidence: { parseErrorCount: 2, traversalTruncated: true, metadataTraversalTruncated: false, textExtractionTruncated: false },
    });
  });

  it('marks HTML extraction incomplete when only head metadata traversal is truncated', () => {
    const result = runPageChecks({
      ...context,
      page: {
        ...context.page,
        diagnostics: {
          ...context.page.diagnostics,
          traversalTruncated: false,
          metadataTraversalTruncated: true,
          textExtractionTruncated: false,
        },
      },
    }).find((item) => item.check === 'html_extraction_incomplete');

    expect(result).toMatchObject({
      status: 'failed',
      evidence: {
        traversalTruncated: false,
        metadataTraversalTruncated: true,
        textExtractionTruncated: false,
      },
    });
  });

  it('does not let body text truncation make a fully inspected title appear inconclusive', () => {
    const results = runPageChecks({
      ...context,
      page: {
        ...context.page,
        diagnostics: {
          ...context.page.diagnostics,
          traversalTruncated: false,
          metadataTraversalTruncated: false,
          textExtractionTruncated: true,
        },
      },
    });

    expect(results.find((item) => item.check === 'missing_title')).toMatchObject({
      status: 'failed',
      message: 'Відсутній Title',
    });
  });

  it('treats empty alt as intentional and reports only missing attributes', () => {
    const result = runPageChecks(context).find((item) => item.check === 'images_missing_alt');
    expect(result).toMatchObject({ status: 'failed', evidence: { missingAltCount: 1, totalImages: 2 } });
  });

  it('uses the parser H1 duplicate diagnostic as the authoritative signal', () => {
    const result = runPageChecks({
      ...context,
      page: {
        ...context.page,
        headings: [{ level: 1, text: 'Main heading' }],
        diagnostics: { ...context.page.diagnostics, duplicateH1: 1 },
      },
    }).find((item) => item.check === 'multiple_h1');

    expect(result).toMatchObject({
      status: 'failed',
      evidence: { h1Count: 1, duplicateCount: 1, headings: ['Main heading'] },
    });
  });

  it('does not pass absence and duplicate checks when DOM traversal was truncated', () => {
    const truncatedContext: CheckContext = {
      ...context,
      page: {
        ...context.page,
        diagnostics: {
          ...context.page.diagnostics,
          traversalTruncated: true,
          metadataTraversalTruncated: true,
          textExtractionTruncated: true,
        },
      },
    };
    const results = runPageChecks(truncatedContext);
    for (const check of [
      'missing_title',
      'missing_meta_description',
      'missing_h1',
      'multiple_h1',
      'missing_canonical',
      'duplicate_title',
      'duplicate_meta_description',
      'duplicate_canonical',
    ]) {
      expect(results.find((item) => item.check === check)?.status).toBe('insufficient_data');
    }
    expect(results.find((item) => item.check === 'images_missing_alt')?.status).toBe('failed');
    expect(results.find((item) => item.check === 'html_extraction_incomplete')?.status).toBe('failed');
  });


  it('keeps head metadata checks conclusive when only body traversal is truncated', () => {
    const bodyTruncatedContext: CheckContext = {
      ...context,
      page: {
        ...context.page,
        diagnostics: {
          ...context.page.diagnostics,
          traversalTruncated: true,
          metadataTraversalTruncated: false,
          textExtractionTruncated: false,
        },
      },
    };
    const results = runPageChecks(bodyTruncatedContext);
    for (const check of [
      'missing_title',
      'missing_meta_description',
      'missing_canonical',
    ]) {
      expect(results.find((item) => item.check === check)?.status).toBe('failed');
    }
    for (const check of [
      'duplicate_title',
      'duplicate_meta_description',
      'duplicate_canonical',
    ]) {
      expect(results.find((item) => item.check === check)?.status).toBe('passed');
    }
    expect(results.find((item) => item.check === 'missing_h1')?.status).toBe('insufficient_data');
    expect(results.find((item) => item.check === 'multiple_h1')?.status).toBe('insufficient_data');
  });

  it('keeps positively detected issues failed even when DOM traversal was truncated', () => {
    const truncatedContext: CheckContext = {
      ...context,
      page: {
        ...context.page,
        title: null,
        diagnostics: {
          ...context.page.diagnostics,
          duplicateH1: 1,
          traversalTruncated: true,
        },
      },
    };
    const results = runPageChecks(truncatedContext);
    expect(results.find((item) => item.check === 'multiple_h1')?.status).toBe('failed');
  });

  it('supports explicit enable and disable filters', () => {
    expect(runPageChecks(context, { enabledChecks: ['missing_title', 'missing_h1'] })).toHaveLength(2);
    expect(runPageChecks(context, { disabledChecks: ['missing_title'] }).some((item) => item.check === 'missing_title')).toBe(false);
  });

  it('returns passing results when page facts satisfy checks', () => {
    const complete: CheckContext = {
      ...context,
      page: {
        ...context.page,
        title: 'Example',
        metaDescription: 'Description',
        canonical: 'https://example.com/',
        headings: [{ level: 1, text: 'Example' }],
        images: [{ alt: 'Example image', hasAlt: true }],
      },
    };
    expect(runPageChecks(complete).every((item) => item.status === 'passed')).toBe(true);
  });
});
