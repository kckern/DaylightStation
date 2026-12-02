import { afterEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import express from 'express';
import { createContentRouter } from './content.mjs';

/**
 * Every keystroke opens a search stream and abandons the previous one. The
 * route ended the abandoned response, but the Plex requests it had started
 * kept running (25 of 26 streams in a day). The route now hands the service a
 * signal and aborts it when the client goes away or the stream deadline fires.
 */
function fakeService() {
  const seen = { signal: null, returned: false };
  const contentQueryService = {
    searchStream(_query, options = {}) {
      seen.signal = options.signal;
      return (async function* stream() {
        try {
          yield { event: 'pending', sources: ['plex'] };
          await new Promise((resolve) => options.signal?.addEventListener('abort', resolve, { once: true }));
          yield { event: 'source_error', source: 'plex', error: 'aborted', pending: [] };
        } finally {
          seen.returned = true;
        }
      })();
    },
  };
  return { contentQueryService, seen };
}

let server;
afterEach(() => new Promise((resolve) => (server ? server.close(() => resolve()) : resolve())));

function listen(app) {
  return new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

describe('GET /query/search/stream cancels the search it started', () => {
  it('a client disconnect aborts the search signal', async () => {
    const { contentQueryService, seen } = fakeService();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const app = express();
    app.use('/api/v1/content', createContentRouter({ contentQueryService, logger }));
    const port = await listen(app);

    await new Promise((resolve, reject) => {
      const req = http.get(`http://127.0.0.1:${port}/api/v1/content/query/search/stream?text=ge`, (res) => {
        res.once('data', () => { req.destroy(); resolve(); });
      });
      req.on('error', (error) => { if (error.code !== 'ECONNRESET') reject(error); });
    });

    await vi.waitFor(() => expect(seen.signal?.aborted).toBe(true));
    await vi.waitFor(() => expect(seen.returned).toBe(true));
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('the stream deadline aborts the search signal', async () => {
    const { contentQueryService, seen } = fakeService();
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const app = express();
    app.use('/api/v1/content', createContentRouter({ contentQueryService, logger, searchStreamDeadlineMs: 30 }));
    const port = await listen(app);

    const body = await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/api/v1/content/query/search/stream?text=ge`, (res) => {
        let text = '';
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve(text));
      }).on('error', reject);
    });

    expect(seen.signal.aborted).toBe(true);
    expect(body).toContain('"event":"pending"');
    expect(logger.warn).toHaveBeenCalledWith('content.query.search.stream.deadline', expect.objectContaining({ deadlineMs: 30 }));
  });

  it('a stream that finishes normally does not abort', async () => {
    const seen = {};
    const contentQueryService = {
      searchStream(_query, options = {}) {
        seen.signal = options.signal;
        return (async function* stream() { yield { event: 'complete', totalMs: 1 }; })();
      },
    };
    const app = express();
    app.use('/api/v1/content', createContentRouter({ contentQueryService, logger: { info() {}, warn() {}, error() {}, debug() {} } }));
    const port = await listen(app);
    await new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/api/v1/content/query/search/stream?text=ge`, (res) => {
        res.resume();
        res.on('end', resolve);
      }).on('error', reject);
    });
    expect(seen.signal.aborted).toBe(false);
  });
});
