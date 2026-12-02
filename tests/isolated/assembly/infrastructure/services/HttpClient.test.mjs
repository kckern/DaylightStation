// tests/unit/suite/infrastructure/services/HttpClient.test.mjs

import { vi } from 'vitest';
import { HttpClient } from '#backend/src/0_system/services/HttpClient.mjs';
import { HttpError } from '#backend/src/0_system/services/HttpError.mjs';

describe('HttpClient', () => {
  let client;
  let mockLogger;

  beforeEach(() => {
    mockLogger = { debug: vi.fn(), error: vi.fn() };
    client = new HttpClient({ logger: mockLogger });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('caller signal', () => {
    // PlexClient hands its abort signal (a cancelled search, a request
    // deadline) to the http client; this client used to drop it, so the
    // request ran on until its own 30 s timeout.
    it('aborts the fetch when the caller signal aborts', async () => {
      let fetchSignal;
      global.fetch = vi.fn((_url, options) => {
        fetchSignal = options.signal;
        return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
      });
      const controller = new AbortController();
      const pending = client.get('https://api.example.com/slow', { signal: controller.signal });
      controller.abort();
      await expect(pending).rejects.toBeDefined();
      expect(fetchSignal.aborted).toBe(true);
    });

    it('reports a caller abort as ABORTED, not transient, even with a string reason', async () => {
      global.fetch = vi.fn((_url, options) => new Promise((_, reject) => options.signal.addEventListener('abort', () => {
        const error = new Error('This operation was aborted');
        error.name = 'AbortError';
        reject(error);
      }, { once: true })));
      const controller = new AbortController();
      const pending = client.get('https://api.example.com/slow', { signal: controller.signal });
      controller.abort('client-disconnected');
      const error = await pending.catch((e) => e);
      expect(error).toBeInstanceOf(HttpError);
      expect(error.code).toBe('ABORTED');
      expect(error.isTransient).toBe(false);
      expect(mockLogger.error).not.toHaveBeenCalled();
    });
  });

  describe('get()', () => {
    it('should make GET request and return parsed JSON', async () => {
      const mockResponse = { id: 1, name: 'test' };
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: () => Promise.resolve(mockResponse)
      });

      const result = await client.get('https://api.example.com/data');

      expect(fetch).toHaveBeenCalledWith(
        'https://api.example.com/data',
        expect.objectContaining({ method: 'GET' })
      );
      expect(result.data).toEqual(mockResponse);
      expect(result.ok).toBe(true);
    });

    it('should throw HttpError on 404', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        statusText: 'Not Found',
        headers: new Headers({ 'content-type': 'application/json' }),
        json: () => Promise.resolve({ error: 'not found' })
      });

      await expect(client.get('https://api.example.com/missing'))
        .rejects.toThrow(HttpError);
    });
  });

  describe('post()', () => {
    it('should make POST request with JSON body', async () => {
      const requestBody = { name: 'test' };
      const mockResponse = { id: 1, name: 'test' };

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 201,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: () => Promise.resolve(mockResponse)
      });

      const result = await client.post('https://api.example.com/data', requestBody);

      expect(fetch).toHaveBeenCalledWith(
        'https://api.example.com/data',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify(requestBody)
        })
      );
      expect(result.data).toEqual(mockResponse);
    });
  });

  describe('error handling', () => {
    it('should mark 429 as transient', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        statusText: 'Too Many Requests',
        headers: new Headers({}),
        text: () => Promise.resolve('rate limited')
      });

      try {
        await client.get('https://api.example.com/data');
      } catch (error) {
        expect(error.isTransient).toBe(true);
        expect(error.code).toBe('RATE_LIMITED');
      }
    });

    it('should mark 500 as transient', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        headers: new Headers({}),
        text: () => Promise.resolve('server error')
      });

      try {
        await client.get('https://api.example.com/data');
      } catch (error) {
        expect(error.isTransient).toBe(true);
      }
    });

    it('should mark 400 as not transient', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        headers: new Headers({}),
        text: () => Promise.resolve('bad request')
      });

      try {
        await client.get('https://api.example.com/data');
      } catch (error) {
        expect(error.isTransient).toBe(false);
        expect(error.code).toBe('BAD_REQUEST');
      }
    });
  });

  describe('downloadBuffer()', () => {
    it('should return Buffer from response', async () => {
      const mockData = new Uint8Array([1, 2, 3, 4]).buffer;

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({}),
        arrayBuffer: () => Promise.resolve(mockData)
      });

      const result = await client.downloadBuffer('https://example.com/file.bin');

      expect(Buffer.isBuffer(result)).toBe(true);
      expect(result.length).toBe(4);
    });
  });

  describe('requestRaw()', () => {
    it('does NOT throw on non-2xx and returns status + ok=false', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: () => Promise.resolve('{"error":"nope"}')
      });

      const result = await client.requestRaw('GET', 'https://api.example.com/missing');

      expect(result.ok).toBe(false);
      expect(result.status).toBe(404);
      expect(result.data).toEqual({ error: 'nope' });
    });

    it('returns a Buffer with headers when responseType is "buffer"', async () => {
      const mockData = new Uint8Array([9, 8, 7]).buffer;
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png' }),
        arrayBuffer: () => Promise.resolve(mockData)
      });

      const result = await client.requestRaw('GET', 'https://example.com/img.png', { responseType: 'buffer' });

      expect(Buffer.isBuffer(result.data)).toBe(true);
      expect(result.data.length).toBe(3);
      expect(result.headers['content-type']).toBe('image/png');
      expect(result.ok).toBe(true);
    });

    it('returns raw text when responseType is "text"', async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/plain' }),
        text: () => Promise.resolve('hello world')
      });

      const result = await client.requestRaw('GET', 'https://example.com/txt', { responseType: 'text' });

      expect(result.data).toBe('hello world');
    });

    it('still throws HttpError on network failure', async () => {
      global.fetch = vi.fn().mockRejectedValue(new Error('boom'));

      await expect(client.requestRaw('GET', 'https://example.com/x'))
        .rejects.toThrow(HttpError);
    });
  });
});
