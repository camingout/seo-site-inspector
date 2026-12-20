import { describe, expect, it } from 'vitest';
import { isAuthorizedCronRequest } from './cron-auth';

describe('isAuthorizedCronRequest', () => {
  it('accepts the configured bearer secret', () => {
    const request = new Request('https://example.test/api/worker', {
      headers: { authorization: 'Bearer test-secret' },
    });
    expect(isAuthorizedCronRequest(request, 'test-secret')).toBe(true);
  });

  it('rejects missing, malformed, and incorrect credentials', () => {
    expect(isAuthorizedCronRequest(new Request('https://example.test'), 'test-secret')).toBe(false);
    expect(isAuthorizedCronRequest(new Request('https://example.test', {
      headers: { authorization: 'Basic test-secret' },
    }), 'test-secret')).toBe(false);
    expect(isAuthorizedCronRequest(new Request('https://example.test', {
      headers: { authorization: 'Bearer wrong' },
    }), 'test-secret')).toBe(false);
    expect(isAuthorizedCronRequest(new Request('https://example.test', {
      headers: { authorization: 'Bearer test-secret' },
    }), undefined)).toBe(false);
  });
});
