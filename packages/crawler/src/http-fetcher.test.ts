import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { discardRedirectResponseBody, fetchHttpPage, HttpFetcherError } from './http-fetcher.js';

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }));
vi.mock('node:http', () => ({ request: vi.fn() }));
vi.mock('node:https', () => ({ request: vi.fn() }));

interface FakeResponse extends EventEmitter {
  statusCode: number;
  headers: Record<string, string>;
  destroy: ReturnType<typeof vi.fn>;
  complete: boolean;
}

interface FakeRequest extends EventEmitter {
  setTimeout: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  end: ReturnType<typeof vi.fn>;
}

interface FakeResponseOptions {
  status?: number;
  headers?: Record<string, string>;
  chunks?: Array<Buffer | string>;
  hang?: boolean;
}

function createFakeRequest(
  callback: (response: FakeResponse) => void,
  options: FakeResponseOptions = {},
): { request: FakeRequest; response: FakeResponse } {
  const request = new EventEmitter() as FakeRequest;
  const response = new EventEmitter() as FakeResponse;
  response.statusCode = options.status ?? 200;
  response.headers = options.headers ?? { 'content-type': 'text/html' };
  response.complete = false;
  response.destroy = vi.fn();

  request.setTimeout = vi.fn();
  request.destroy = vi.fn((error?: Error) => {
    if (error) queueMicrotask(() => request.emit('error', error));
  });
  request.end = vi.fn(() => {
    queueMicrotask(() => {
      callback(response);
      if (options.hang) return;
      for (const chunk of options.chunks ?? ['<html></html>']) response.emit('data', chunk);
      response.complete = true;
      response.emit('end');
    });
  });

  return { request, response };
}

describe('fetchHttpPage', () => {
  beforeEach(() => {
    vi.mocked(lookup).mockReset();
    vi.mocked(lookup).mockImplementation((async () => [
      { address: '93.184.216.34', family: 4 },
    ]) as never);
    vi.mocked(httpRequest).mockReset();
    vi.mocked(httpsRequest).mockReset();
  });

  it('skips an oversized response body when readBody is false', async () => {
    let responseDestroy: ReturnType<typeof vi.fn> | undefined;
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        status: 200,
        headers: { 'content-type': 'text/html', 'content-length': '9999999' },
        chunks: [Buffer.alloc(300_000, 65)],
      });
      responseDestroy = created.response.destroy;
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/', {
      startUrl: 'http://example.com/',
      maxBytes: 1024,
      readBody: false,
    });

    expect(result.status).toBe(200);
    expect(result.body).toHaveLength(0);
    expect(result.text).toBe('');
    expect(result.headers['content-length']).toBe('9999999');
    expect(responseDestroy).toHaveBeenCalledOnce();
  });

  it('decodes response text using the declared legacy charset', async () => {
    const bytes = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]); // "Привет" in Windows-1251
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        headers: { 'content-type': 'text/html; charset="windows-1251"' },
        chunks: [bytes],
      });
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/', { startUrl: 'http://example.com/' });
    expect(result.text).toBe('Привет');
  });

  it('falls back to UTF-8 when the declared charset is unsupported', async () => {
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        headers: { 'content-type': 'text/html; charset=not-a-real-encoding' },
        chunks: [Buffer.from('Привіт', 'utf8')],
      });
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/', { startUrl: 'http://example.com/' });
    expect(result.text).toBe('Привіт');
  });

  it('uses a meta charset declaration when an HTML response has no HTTP charset', async () => {
    const bytes = Buffer.concat([
      Buffer.from('<html><head><meta charset="windows-1251"></head><body>', 'ascii'),
      Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]),
    ]);
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        headers: { 'content-type': 'text/html' },
        chunks: [bytes],
      });
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/', { startUrl: 'http://example.com/' });
    expect(result.text).toContain('Привет');
  });

  it('does not mistake data-charset or charset text in unrelated attributes for a declaration', async () => {
    const bytes = Buffer.concat([
      Buffer.from(
        '<meta data-charset="windows-1251" content="text/html; charset=windows-1251">',
        'ascii',
      ),
      Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]),
    ]);
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        headers: { 'content-type': 'text/html' },
        chunks: [bytes],
      });
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/', { startUrl: 'http://example.com/' });
    expect(result.text).not.toContain('Привет');
  });

  it('reads a pragma-based meta charset when attributes are reordered', async () => {
    const bytes = Buffer.concat([
      Buffer.from(
        '<meta http-equiv="Content-Type" name=encoding content="text/html; charset=windows-1251">',
        'ascii',
      ),
      Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]),
    ]);
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        headers: { 'content-type': 'text/html' },
        chunks: [bytes],
      });
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/', { startUrl: 'http://example.com/' });
    expect(result.text).toContain('Привет');
  });

  it('prefers the HTTP charset over a conflicting HTML meta charset', async () => {
    const bytes = Buffer.concat([
      Buffer.from('<meta charset="windows-1251">', 'ascii'),
      Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]),
    ]);
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        headers: { 'content-type': 'text/html; charset=utf-8' },
        chunks: [bytes],
      });
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/', { startUrl: 'http://example.com/' });
    expect(result.text).not.toContain('Привет');
  });

  it('uses a UTF-8 BOM when no HTTP charset is declared', async () => {
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Привіт', 'utf8')]);
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        headers: { 'content-type': 'text/html' },
        chunks: [bytes],
      });
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/', { startUrl: 'http://example.com/' });
    expect(result.text).toBe('Привіт');
  });

  it('does not use an HTML meta charset for non-HTML responses', async () => {
    const bytes = Buffer.concat([
      Buffer.from('<meta charset="windows-1251">', 'ascii'),
      Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]),
    ]);
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        headers: { 'content-type': 'text/plain' },
        chunks: [bytes],
      });
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/', { startUrl: 'http://example.com/' });
    expect(result.text).not.toContain('Привет');
  });

  it.each([204, 205, 304])(
    'returns HTTP %i without reading a message body or enforcing representation Content-Length',
    async (status) => {
      let responseDestroy: ReturnType<typeof vi.fn> | undefined;
      vi.mocked(httpRequest).mockImplementation(((
        _options: unknown,
        callback: (response: FakeResponse) => void,
      ) => {
        const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
          status,
          headers: { 'content-type': 'text/html', 'content-length': '9999999' },
          chunks: ['this body must be ignored'],
        });
        responseDestroy = created.response.destroy;
        return created.request as never;
      }) as never);

      const result = await fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
        maxBytes: 1024,
      });

      expect(result.status).toBe(status);
      expect(result.body).toHaveLength(0);
      expect(result.text).toBe('');
      expect(responseDestroy).toHaveBeenCalledOnce();
    },
  );

  it.each([301, 302, 303, 307, 308])(
    'returns redirect status %i without Location as an ordinary HTTP response',
    async (status) => {
      vi.mocked(httpRequest).mockImplementation(((
        _options: unknown,
        callback: (response: FakeResponse) => void,
      ) => {
        const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
          status,
          headers: { 'content-type': 'text/html' },
          chunks: ['Redirect response without a Location header'],
        });
        return created.request as never;
      }) as never);

      const result = await fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
      });

      expect(result.status).toBe(status);
      expect(result.finalUrl).toBe('http://example.com/');
      expect(result.redirectChain).toHaveLength(0);
      expect(result.text).toBe('Redirect response without a Location header');
    },
  );

  it.each([206, 300])('returns non-followed HTTP status %i and its body', async (status) => {
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        status,
        headers: { 'content-type': 'text/plain' },
        chunks: ['ordinary response body'],
      });
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/', { startUrl: 'http://example.com/' });

    expect(result.status).toBe(status);
    expect(result.text).toBe('ordinary response body');
    expect(result.redirectChain).toHaveLength(0);
  });

  it('destroys redirect responses instead of draining an unbounded body', () => {
    const destroy = vi.fn();
    const resume = vi.fn();

    const response = { destroy, resume };
    discardRedirectResponseBody(response);

    expect(destroy).toHaveBeenCalledOnce();
    expect(resume).not.toHaveBeenCalled();
  });

  it('rejects private IPv4 targets before opening a connection', async () => {
    await expect(
      fetchHttpPage('http://127.0.0.1/', { startUrl: 'http://127.0.0.1/' }),
    ).rejects.toMatchObject({ name: 'HttpFetcherError', code: 'invalid_target' });
  });

  it('rejects private IPv6 targets before opening a connection', async () => {
    await expect(
      fetchHttpPage('http://[::1]/', { startUrl: 'http://[::1]/' }),
    ).rejects.toMatchObject({ name: 'HttpFetcherError', code: 'invalid_target' });
  });

  it('rejects unsupported protocols before opening a connection', async () => {
    await expect(
      fetchHttpPage('file:///etc/passwd', { startUrl: 'https://example.com/' }),
    ).rejects.toMatchObject({ name: 'HttpFetcherError', code: 'invalid_target' });
  });

  it('rejects a target outside the configured crawl scope before DNS lookup', async () => {
    await expect(
      fetchHttpPage('https://elsewhere.example.net/', { startUrl: 'https://example.com/' }),
    ).rejects.toMatchObject({ name: 'HttpFetcherError', code: 'invalid_target' });
  });

  it('rejects a public URL when the configured crawl start URL is invalid', async () => {
    await expect(
      fetchHttpPage('https://example.com/', { startUrl: 'not-a-url' }),
    ).rejects.toBeInstanceOf(HttpFetcherError);
  });

  it('rejects all DNS answers when any answer is non-public before opening a connection', async () => {
    vi.mocked(lookup).mockImplementation((async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ]) as never);

    await expect(
      fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
      }),
    ).rejects.toMatchObject({
      name: 'HttpFetcherError',
      code: 'dns_resolved_non_public_ip',
    });

    expect(httpRequest).not.toHaveBeenCalled();
    expect(httpsRequest).not.toHaveBeenCalled();
  });

  it('rejects a private IPv6 DNS answer even when another answer is public', async () => {
    vi.mocked(lookup).mockImplementation((async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '::1', family: 6 },
    ]) as never);

    await expect(
      fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
      }),
    ).rejects.toMatchObject({
      name: 'HttpFetcherError',
      code: 'dns_resolved_non_public_ip',
    });

    expect(httpRequest).not.toHaveBeenCalled();
    expect(httpsRequest).not.toHaveBeenCalled();
  });

  it('pins an HTTPS connection to a validated IPv6 DNS answer', async () => {
    vi.mocked(lookup).mockImplementation((async () => [
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
      { address: '93.184.216.34', family: 4 },
    ]) as never);
    let requestOptions: Record<string, unknown> | undefined;
    vi.mocked(httpsRequest).mockImplementation(((
      options: Record<string, unknown>,
      callback: (response: FakeResponse) => void,
    ) => {
      requestOptions = options;
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void);
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('https://example.com/ipv6', {
      startUrl: 'https://example.com/',
    });

    expect(result.status).toBe(200);
    expect(requestOptions).toMatchObject({
      hostname: '2606:2800:220:1:248:1893:25c8:1946',
      family: 6,
      servername: 'example.com',
      headers: { host: 'example.com' },
    });
    expect(httpsRequest).toHaveBeenCalledOnce();
  });

  it('aborts an active HTTP request and destroys its response stream', async () => {
    const controller = new AbortController();
    let requestDestroy: ReturnType<typeof vi.fn> | undefined;
    let responseDestroy: ReturnType<typeof vi.fn> | undefined;
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        hang: true,
      });
      requestDestroy = created.request.destroy;
      responseDestroy = created.response.destroy;
      return created.request as never;
    }) as never);

    const pending = fetchHttpPage('http://example.com/', {
      startUrl: 'http://example.com/',
      signal: controller.signal,
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: 'request_aborted' });
    expect(requestDestroy).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'request_aborted' }),
    );
    expect(responseDestroy).toHaveBeenCalledOnce();
  });

  it('stops waiting when DNS lookup is aborted (the platform lookup itself is not cancellable)', async () => {
    const controller = new AbortController();
    vi.mocked(lookup).mockImplementationOnce(() => new Promise(() => {}) as never);
    const pending = fetchHttpPage('http://example.com/', {
      startUrl: 'http://example.com/',
      signal: controller.signal,
    });
    await Promise.resolve();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'request_aborted' });
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('reports DNS resolution failures without opening a connection', async () => {
    vi.mocked(lookup).mockRejectedValueOnce(new Error('DNS unavailable'));

    await expect(
      fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
      }),
    ).rejects.toMatchObject({
      name: 'HttpFetcherError',
      code: 'dns_resolution_failed',
    });

    expect(httpRequest).not.toHaveBeenCalled();
    expect(httpsRequest).not.toHaveBeenCalled();
  });

  it('rejects an empty DNS response without opening a connection', async () => {
    vi.mocked(lookup).mockResolvedValueOnce([] as never);

    await expect(
      fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
      }),
    ).rejects.toMatchObject({
      name: 'HttpFetcherError',
      code: 'dns_no_addresses',
    });

    expect(httpRequest).not.toHaveBeenCalled();
    expect(httpsRequest).not.toHaveBeenCalled();
  });

  it('times out DNS resolution within the overall fetch deadline', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(lookup).mockImplementationOnce(() => new Promise(() => {}) as never);

      const result = fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
        timeoutMs: 1000,
      });
      const rejection = expect(result).rejects.toMatchObject({
        name: 'HttpFetcherError',
        code: 'request_timeout',
      });

      await vi.advanceTimersByTimeAsync(1000);
      await rejection;

      expect(httpRequest).not.toHaveBeenCalled();
      expect(httpsRequest).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('connects to the validated pinned IP while preserving the original Host header and TLS server name', async () => {
    let requestOptions: Record<string, unknown> | undefined;
    vi.mocked(httpsRequest).mockImplementation(((
      options: Record<string, unknown>,
      callback: (response: FakeResponse) => void,
    ) => {
      requestOptions = options;
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void);
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('https://example.com/path', {
      startUrl: 'https://example.com/',
    });

    expect(result.status).toBe(200);
    expect(requestOptions).toMatchObject({
      hostname: '93.184.216.34',
      family: 4,
      servername: 'example.com',
      headers: { host: 'example.com' },
    });
    expect(lookup).toHaveBeenCalledWith('example.com', { all: true, verbatim: true });
    expect(httpsRequest).toHaveBeenCalledOnce();
  });

  it('falls back to the next validated DNS address after a pre-response connection failure', async () => {
    vi.mocked(lookup).mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
      { address: '93.184.216.35', family: 4 },
    ] as never);

    const attemptedHosts: string[] = [];
    vi.mocked(httpRequest).mockImplementation(((
      options: Record<string, unknown>,
      callback: (response: FakeResponse) => void,
    ) => {
      attemptedHosts.push(String(options.hostname));
      if (attemptedHosts.length === 1) {
        const request = new EventEmitter() as FakeRequest;
        request.setTimeout = vi.fn();
        request.destroy = vi.fn();
        request.end = vi.fn(() =>
          queueMicrotask(() => request.emit('error', new Error('connection refused'))),
        );
        return request as never;
      }
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void);
      expect(options).toMatchObject({
        hostname: '93.184.216.35',
        family: 4,
        headers: { host: 'example.com' },
      });
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/path', {
      startUrl: 'http://example.com/',
    });

    expect(result.status).toBe(200);
    expect(attemptedHosts).toEqual(['93.184.216.34', '93.184.216.35']);
    expect(lookup).toHaveBeenCalledOnce();
    expect(lookup).toHaveBeenCalledWith('example.com', { all: true, verbatim: true });
    expect(httpRequest).toHaveBeenCalledTimes(2);
  });

  it('does not fall back to another DNS address after an HTTP response has started', async () => {
    vi.mocked(lookup).mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
      { address: '93.184.216.35', family: 4 },
    ] as never);
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        hang: true,
      });
      created.request.end = vi.fn(() =>
        queueMicrotask(() => {
          callback(created.response);
          created.response.emit('error', new Error('response stream failed'));
        }),
      );
      return created.request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
      }),
    ).rejects.toMatchObject({ code: 'request_failed', message: 'response stream failed' });

    expect(httpRequest).toHaveBeenCalledOnce();
    expect(lookup).toHaveBeenCalledOnce();
  });

  it('normalizes a synchronous request creation error and clears its deadline', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(httpRequest).mockImplementation(() => {
        throw new Error('request construction failed');
      });

      await expect(
        fetchHttpPage('http://example.com/', {
          startUrl: 'http://example.com/',
          timeoutMs: 1000,
        }),
      ).rejects.toMatchObject({
        name: 'HttpFetcherError',
        code: 'request_failed',
        message: 'request construction failed',
      });

      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('destroys the request and clears its deadline when request.end throws synchronously', async () => {
    vi.useFakeTimers();
    try {
      let requestDestroy: ReturnType<typeof vi.fn> | undefined;
      vi.mocked(httpRequest).mockImplementation((() => {
        const request = new EventEmitter() as FakeRequest;
        request.setTimeout = vi.fn();
        request.destroy = vi.fn();
        request.end = vi.fn(() => {
          throw new Error('request end failed');
        });
        requestDestroy = request.destroy;
        return request as never;
      }) as never);

      await expect(
        fetchHttpPage('http://example.com/', {
          startUrl: 'http://example.com/',
          timeoutMs: 1000,
        }),
      ).rejects.toMatchObject({
        name: 'HttpFetcherError',
        code: 'request_failed',
        message: 'request end failed',
      });

      expect(requestDestroy).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects request-level socket errors', async () => {
    vi.mocked(httpRequest).mockImplementation((() => {
      const request = new EventEmitter() as FakeRequest;
      request.setTimeout = vi.fn();
      request.destroy = vi.fn();
      request.end = vi.fn(() =>
        queueMicrotask(() => request.emit('error', new Error('socket reset'))),
      );
      return request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
      }),
    ).rejects.toMatchObject({ code: 'request_failed', message: 'socket reset' });
  });

  it('rejects response-level stream errors', async () => {
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        hang: true,
      });
      created.request.end = vi.fn(() =>
        queueMicrotask(() => {
          callback(created.response);
          created.response.emit('error', new Error('response stream failed'));
        }),
      );
      return created.request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
      }),
    ).rejects.toMatchObject({ code: 'request_failed', message: 'response stream failed' });
  });

  it('rejects a response whose declared content length exceeds the byte limit', async () => {
    let responseDestroy: ReturnType<typeof vi.fn> | undefined;
    let requestDestroy: ReturnType<typeof vi.fn> | undefined;
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        headers: { 'content-length': '1025' },
      });
      responseDestroy = created.response.destroy;
      requestDestroy = created.request.destroy;
      return created.request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
        maxBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: 'response_too_large' });

    expect(responseDestroy).toHaveBeenCalledOnce();
    expect(requestDestroy).toHaveBeenCalledOnce();
  });

  it.each(['not-a-number', '-1', '1, 1'])(
    'enforces the streaming byte limit when Content-Length is malformed (%s)',
    async (contentLength) => {
      let responseDestroy: ReturnType<typeof vi.fn> | undefined;
      let requestDestroy: ReturnType<typeof vi.fn> | undefined;
      vi.mocked(httpRequest).mockImplementation(((
        _options: unknown,
        callback: (response: FakeResponse) => void,
      ) => {
        const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
          headers: { 'content-length': contentLength },
          chunks: [Buffer.alloc(1025)],
        });
        responseDestroy = created.response.destroy;
        requestDestroy = created.request.destroy;
        return created.request as never;
      }) as never);

      await expect(
        fetchHttpPage('http://example.com/', {
          startUrl: 'http://example.com/',
          maxBytes: 1024,
        }),
      ).rejects.toMatchObject({ code: 'response_too_large' });

      expect(responseDestroy).toHaveBeenCalledOnce();
      expect(requestDestroy).toHaveBeenCalledOnce();
    },
  );

  it('accepts a response whose declared content length exactly matches the byte limit', async () => {
    const body = Buffer.alloc(1024, 'a');
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        headers: { 'content-length': '1024' },
        chunks: [body],
      });
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/', {
      startUrl: 'http://example.com/',
      maxBytes: 1024,
    });

    expect(result.body).toEqual(body);
    expect(result.body).toHaveLength(1024);
  });

  it('accepts a response whose chunks collectively match the byte limit', async () => {
    const first = Buffer.alloc(400, 'a');
    const second = Buffer.alloc(624, 'b');
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        headers: { 'content-length': '1024' },
        chunks: [first, second],
      });
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/', {
      startUrl: 'http://example.com/',
      maxBytes: 1024,
    });

    expect(result.body).toEqual(Buffer.concat([first, second]));
    expect(result.body).toHaveLength(1024);
  });

  it('rejects a response when a later chunk pushes the total over the byte limit', async () => {
    let responseDestroy: ReturnType<typeof vi.fn> | undefined;
    let requestDestroy: ReturnType<typeof vi.fn> | undefined;
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        headers: { 'content-length': '1024' },
        chunks: [Buffer.alloc(1024), Buffer.from('x')],
      });
      responseDestroy = created.response.destroy;
      requestDestroy = created.request.destroy;
      return created.request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
        maxBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: 'response_too_large' });

    expect(responseDestroy).toHaveBeenCalledOnce();
    expect(requestDestroy).toHaveBeenCalledOnce();
  });

  it('rejects a response that exceeds the byte limit while streaming even when content length is understated', async () => {
    let responseDestroy: ReturnType<typeof vi.fn> | undefined;
    let requestDestroy: ReturnType<typeof vi.fn> | undefined;
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        headers: { 'content-length': '1' },
        chunks: [Buffer.alloc(1025)],
      });
      responseDestroy = created.response.destroy;
      requestDestroy = created.request.destroy;
      return created.request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
        maxBytes: 1024,
      }),
    ).rejects.toMatchObject({ code: 'response_too_large' });

    expect(responseDestroy).toHaveBeenCalledOnce();
    expect(requestDestroy).toHaveBeenCalledOnce();
  });

  it('rejects a response that closes before the body is complete', async () => {
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        hang: true,
      });
      created.request.end = vi.fn(() =>
        queueMicrotask(() => {
          callback(created.response);
          created.response.emit('data', 'partial body');
          created.response.emit('aborted');
        }),
      );
      return created.request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
      }),
    ).rejects.toMatchObject({ code: 'request_failed' });
  });

  it('rejects when a response closes without ending or emitting aborted', async () => {
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        hang: true,
      });
      created.request.end = vi.fn(() =>
        queueMicrotask(() => {
          callback(created.response);
          created.response.emit('data', 'partial body');
          created.response.emit('close');
        }),
      );
      return created.request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
      }),
    ).rejects.toMatchObject({ code: 'request_failed' });
  });

  it('uses the default byte limit when maxBytes is not finite', async () => {
    const body = Buffer.alloc(1_025, 'a');
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        chunks: [body],
      });
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/', {
      startUrl: 'http://example.com/',
      maxBytes: Number.NaN,
    });

    expect(result.body).toEqual(body);
    expect(result.text).toBe(body.toString('utf8'));
  });

  it('times out when the response body stops streaming', async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(httpRequest).mockImplementation(((
        _options: unknown,
        callback: (response: FakeResponse) => void,
      ) => {
        const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
          hang: true,
        });
        return created.request as never;
      }) as never);

      const result = fetchHttpPage('http://example.com/', {
        startUrl: 'http://example.com/',
        timeoutMs: 1000,
      });
      const rejection = expect(result).rejects.toMatchObject({ code: 'request_timeout' });
      await vi.advanceTimersByTimeAsync(1000);
      await rejection;
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects redirect destinations disallowed by the robots policy before requesting them', async () => {
    const options: FakeResponseOptions[] = [{ status: 302, headers: { location: '/private' } }];
    const responses: Array<{ request: FakeRequest; response: FakeResponse }> = [];
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const responseOptions = options.shift();
      if (!responseOptions) throw new Error('A disallowed redirect target must not be requested');
      const created = createFakeRequest(
        callback as unknown as (response: FakeResponse) => void,
        responseOptions,
      );
      responses.push(created);
      return created.request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/start', {
        startUrl: 'http://example.com/',
        validateRedirect: (targetUrl) =>
          targetUrl.endsWith('/private') ? 'Blocked by robots.txt' : null,
      }),
    ).rejects.toMatchObject({
      name: 'HttpFetcherError',
      code: 'redirect_rejected',
      url: 'http://example.com/private',
    });

    expect(responses).toHaveLength(1);
    expect(responses[0]?.response.destroy).toHaveBeenCalledOnce();
  });

  it('rejects cross-authority redirects by default before requesting the destination', async () => {
    vi.mocked(httpsRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        status: 302,
        headers: { location: 'https://cdn.example.net/robots.txt' },
      });
      return created.request as never;
    }) as never);

    await expect(
      fetchHttpPage('https://example.com/robots.txt', {
        startUrl: 'https://example.com/',
      }),
    ).rejects.toMatchObject({ code: 'redirect_rejected' });

    expect(httpsRequest).toHaveBeenCalledOnce();
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('rejects HTTPS-to-HTTP redirect downgrades before opening an HTTP connection', async () => {
    vi.mocked(httpsRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        status: 302,
        headers: { location: 'http://example.com/plain' },
      });
      return created.request as never;
    }) as never);

    await expect(
      fetchHttpPage('https://example.com/start', {
        startUrl: 'https://example.com/',
        allowCrossOriginRedirects: true,
      }),
    ).rejects.toMatchObject({ code: 'redirect_rejected' });

    expect(httpsRequest).toHaveBeenCalledOnce();
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('follows a cross-authority redirect only when the exact destination origin is allowlisted', async () => {
    const options: FakeResponseOptions[] = [
      { status: 301, headers: { location: 'https://www.example.com/path?x=1' } },
      { status: 200, headers: { 'content-type': 'text/html' }, chunks: ['canonical host'] },
    ];
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const responseOptions = options.shift();
      if (!responseOptions) throw new Error('Unexpected HTTP request');
      return createFakeRequest(
        callback as unknown as (response: FakeResponse) => void,
        responseOptions,
      ).request as never;
    }) as never);
    vi.mocked(httpsRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const responseOptions = options.shift();
      if (!responseOptions) throw new Error('Unexpected HTTPS request');
      return createFakeRequest(
        callback as unknown as (response: FakeResponse) => void,
        responseOptions,
      ).request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/start', {
      startUrl: 'http://example.com/',
      allowedRedirectOrigins: [
        'http://example.com',
        'https://example.com',
        'http://www.example.com',
        'https://www.example.com',
      ],
    });

    expect(result.finalUrl).toBe('https://www.example.com/path?x=1');
    expect(result.redirectChain).toHaveLength(1);
    expect(options).toHaveLength(0);
  });

  it('does not allow a redirect to an origin outside the explicit domain allowlist', async () => {
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      return createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        status: 301,
        headers: { location: 'https://attacker.example.net/steal' },
      }).request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/start', {
        startUrl: 'http://example.com/',
        allowedRedirectOrigins: ['https://www.example.com'],
      }),
    ).rejects.toMatchObject({ code: 'redirect_rejected' });
    expect(httpsRequest).not.toHaveBeenCalled();
  });

  it('follows cross-authority redirects when explicitly enabled for robots retrieval', async () => {
    const options: FakeResponseOptions[] = [
      { status: 302, headers: { location: 'https://cdn.example.net/robots.txt' } },
      { status: 200, headers: { 'content-type': 'text/plain' }, chunks: ['User-agent: *'] },
    ];
    const mockRequest = (_options: unknown, callback: (response: FakeResponse) => void) => {
      const responseOptions = options.shift();
      if (!responseOptions) throw new Error('Unexpected HTTPS request');
      const created = createFakeRequest(
        callback as unknown as (response: FakeResponse) => void,
        responseOptions,
      );
      return created.request as never;
    };
    vi.mocked(httpsRequest).mockImplementation(mockRequest as never);

    const result = await fetchHttpPage('https://example.com/robots.txt', {
      startUrl: 'https://example.com/',
      maxRedirects: 5,
      allowCrossOriginRedirects: true,
    });

    expect(result.finalUrl).toBe('https://cdn.example.net/robots.txt');
    expect(result.redirectChain).toHaveLength(1);
    expect(options).toHaveLength(0);
    expect(httpsRequest).toHaveBeenCalledTimes(2);
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('revalidates every redirect DNS answer and rejects a public-to-private DNS change', async () => {
    vi.mocked(lookup).mockClear();
    vi.mocked(lookup)
      .mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }] as never)
      .mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }] as never);
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      return createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        status: 302,
        headers: { location: '/private-hop' },
      }).request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/start', {
        startUrl: 'http://example.com/',
      }),
    ).rejects.toMatchObject({ code: 'dns_resolved_non_public_ip' });
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(httpRequest).toHaveBeenCalledOnce();
  });

  it('follows a redirect chain and returns the final response', async () => {
    const options: FakeResponseOptions[] = [
      { status: 302, headers: { location: '/next' } },
      { status: 200, headers: { 'content-type': 'text/html' }, chunks: ['final page'] },
    ];
    const responses: Array<{ request: FakeRequest; response: FakeResponse }> = [];
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const responseOptions = options.shift();
      if (!responseOptions) throw new Error('Unexpected HTTP request');
      const created = createFakeRequest(
        callback as unknown as (response: FakeResponse) => void,
        responseOptions,
      );
      responses.push(created);
      return created.request as never;
    }) as never);

    const result = await fetchHttpPage('http://example.com/start', {
      startUrl: 'http://example.com/',
      maxRedirects: 2,
    });

    expect(result.finalUrl).toBe('http://example.com/next');
    expect(result.text).toBe('final page');
    expect(result.redirectChain).toEqual([
      {
        from: 'http://example.com/start',
        to: 'http://example.com/next',
        status: 302,
      },
    ]);
    expect(responses[0]?.response.destroy).toHaveBeenCalledOnce();
    expect(responses).toHaveLength(2);
  });

  it('does not request a redirect destination when maxRedirects is zero', async () => {
    let responseDestroy: ReturnType<typeof vi.fn> | undefined;
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        status: 302,
        headers: { location: '/next' },
      });
      responseDestroy = created.response.destroy;
      return created.request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/start', {
        startUrl: 'http://example.com/',
        maxRedirects: 0,
      }),
    ).rejects.toMatchObject({
      code: 'too_many_redirects',
      url: 'http://example.com/start',
    });

    expect(httpRequest).toHaveBeenCalledOnce();
    expect(responseDestroy).toHaveBeenCalledOnce();
    expect(httpsRequest).not.toHaveBeenCalled();
  });

  it('does not exceed a positive redirect limit', async () => {
    const options: FakeResponseOptions[] = [
      { status: 301, headers: { location: '/second' } },
      { status: 302, headers: { location: '/third' } },
    ];
    const responses: Array<{ request: FakeRequest; response: FakeResponse }> = [];
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const responseOptions = options.shift();
      if (!responseOptions)
        throw new Error('A redirect beyond the configured limit must not be requested');
      const created = createFakeRequest(
        callback as unknown as (response: FakeResponse) => void,
        responseOptions,
      );
      responses.push(created);
      return created.request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/first', {
        startUrl: 'http://example.com/',
        maxRedirects: 1,
      }),
    ).rejects.toMatchObject({
      code: 'too_many_redirects',
      url: 'http://example.com/second',
    });

    expect(httpRequest).toHaveBeenCalledTimes(2);
    expect(responses).toHaveLength(2);
    expect(responses.every(({ response }) => response.destroy.mock.calls.length === 1)).toBe(true);
    expect(options).toHaveLength(0);
  });

  it('detects a redirect directly back to the requested URL and preserves the chain', async () => {
    const options: FakeResponseOptions[] = [{ status: 302, headers: { location: '/' } }];
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const responseOptions = options.shift();
      if (!responseOptions) throw new Error('Unexpected HTTP request');
      return createFakeRequest(
        callback as unknown as (response: FakeResponse) => void,
        responseOptions,
      ).request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/', { startUrl: 'http://example.com/' }),
    ).rejects.toMatchObject({
      code: 'redirect_loop',
      message: 'Redirect loop detected: URL repeated in redirect chain',
      url: 'http://example.com/',
      diagnostics: {
        status: 302,
        responseHeaders: { location: '/' },
        redirectChain: [{ from: 'http://example.com/', to: 'http://example.com/', status: 302 }],
      },
    });
    expect(httpRequest).toHaveBeenCalledOnce();
  });

  it('detects a two-URL redirect cycle immediately', async () => {
    const options: FakeResponseOptions[] = [
      { status: 302, headers: { location: '/ua/' } },
      { status: 302, headers: { location: '/' } },
    ];
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const responseOptions = options.shift();
      if (!responseOptions) throw new Error('Unexpected HTTP request');
      return createFakeRequest(
        callback as unknown as (response: FakeResponse) => void,
        responseOptions,
      ).request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/', { startUrl: 'http://example.com/', maxRedirects: 5 }),
    ).rejects.toMatchObject({
      code: 'redirect_loop',
      url: 'http://example.com/',
      diagnostics: {
        status: 302,
        redirectChain: [
          { from: 'http://example.com/', to: 'http://example.com/ua/', status: 302 },
          { from: 'http://example.com/ua/', to: 'http://example.com/', status: 302 },
        ],
      },
    });
    expect(httpRequest).toHaveBeenCalledTimes(2);
  });

  it('preserves response status, safe headers and received byte count on an aborted body', async () => {
    vi.mocked(httpRequest).mockImplementation(((
      _options: unknown,
      callback: (response: FakeResponse) => void,
    ) => {
      const created = createFakeRequest(callback as unknown as (response: FakeResponse) => void, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'content-length': '100',
          server: 'test-server',
          'set-cookie': 'secret=value',
        },
        hang: true,
      });
      created.request.end = vi.fn(() =>
        queueMicrotask(() => {
          callback(created.response);
          created.response.emit('data', Buffer.from('partial'));
          created.response.emit('aborted');
        }),
      );
      return created.request as never;
    }) as never);

    await expect(
      fetchHttpPage('http://example.com/', { startUrl: 'http://example.com/' }),
    ).rejects.toMatchObject({
      code: 'request_failed',
      message: 'HTTP response was aborted',
      diagnostics: {
        status: 200,
        responseHeaders: {
          contentType: 'text/html; charset=utf-8',
          contentLength: '100',
          server: 'test-server',
        },
        bytesReceived: 7,
        responseComplete: false,
        redirectChain: [],
      },
    });
  });
});
