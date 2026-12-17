import { describe, expect, it } from 'vitest';
import { normalizeUrl } from './url-normalizer.js';

describe('normalizeUrl', () => {
  it('removes fragments and standard ports without removing trailing slash', () => {
    expect(normalizeUrl('HTTPS://Example.COM:443/path/#section')).toBe('https://example.com/path/');
  });

  it('sorts query parameters but preserves their values', () => {
    expect(normalizeUrl('https://example.com/?z=2&a=1')).toBe('https://example.com/?a=1&z=2');
  });

  it('rejects non-http protocols', () => {
    expect(() => normalizeUrl('file:///etc/passwd')).toThrow('Only HTTP and HTTPS');
  });
});
