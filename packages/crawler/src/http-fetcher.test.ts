import { describe, expect, it, vi } from 'vitest';
import { discardRedirectResponseBody, fetchHttpPage, HttpFetcherError } from './http-fetcher.js';

describe('fetchHttpPage', () => {
  it('destroys redirect responses instead of draining an unbounded body', () => {
    const destroy = vi.fn();
    const resume = vi.fn();

    const response = { destroy, resume };
    discardRedirectResponseBody(response);

    expect(destroy).toHaveBeenCalledOnce();
    expect(resume).not.toHaveBeenCalled();
  });

  it('rejects private IPv4 targets before opening a connection', async () => {
    await expect(fetchHttpPage('http://127.0.0.1/', { startUrl: 'http://127.0.0.1/' }))
      .rejects.toMatchObject({ name: 'HttpFetcherError', code: 'invalid_target' });
  });

  it('rejects private IPv6 targets before opening a connection', async () => {
    await expect(fetchHttpPage('http://[::1]/', { startUrl: 'http://[::1]/' }))
      .rejects.toMatchObject({ name: 'HttpFetcherError', code: 'invalid_target' });
  });

  it('rejects unsupported protocols before opening a connection', async () => {
    await expect(fetchHttpPage('file:///etc/passwd', { startUrl: 'https://example.com/' }))
      .rejects.toMatchObject({ name: 'HttpFetcherError', code: 'invalid_target' });
  });

  it('rejects a target outside the configured crawl scope before DNS lookup', async () => {
    await expect(fetchHttpPage('https://elsewhere.example.net/', { startUrl: 'https://example.com/' }))
      .rejects.toMatchObject({ name: 'HttpFetcherError', code: 'invalid_target' });
  });

  it('rejects a public URL when the configured crawl start URL is invalid at redirect time only', async () => {
    // The initial target is validated before DNS; no network is needed for this
    // invalid target case and the start URL is deliberately not used as a fetch target.
    await expect(fetchHttpPage('https://example.com/', { startUrl: 'not-a-url' }))
      .rejects.toBeInstanceOf(HttpFetcherError);
  });
});
