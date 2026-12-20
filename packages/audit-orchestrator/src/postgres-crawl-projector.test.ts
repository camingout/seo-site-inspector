import { describe, expect, it } from 'vitest';
import { classifyLinkType } from './postgres-crawl-projector.js';

describe('classifyLinkType', () => {
  it('preserves known internal and external classifications', () => {
    expect(classifyLinkType(true)).toBe('internal');
    expect(classifyLinkType(false)).toBe('external');
  });

  it('does not treat unresolved targets as external', () => {
    expect(classifyLinkType(null)).toBe('unknown');
  });
});
