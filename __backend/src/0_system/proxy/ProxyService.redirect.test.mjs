import { afterEach, describe, expect, it } from 'vitest';
import http, { request as memoryRequest } from '../../../../tests/_lib/memory-http/proxy-memory-transport.mjs';
import express from 'express';
import { ProxyService } from './ProxyService.mjs';

// #followRedirect handed the stream meter a `req` it does not have in scope,
// so the final response of every followed redirect threw a ReferenceError
// inside the upstream response callback instead of reaching the client.

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
const close = (server) => new Promise((resolve) => (server ? server.close(resolve) : resolve()));

describe('ProxyService — followed redirects', () => {
  let upstream; let proxyApp;
  afterEach(async () => { await close(proxyApp); await close(upstream); proxyApp = null; upstream = null; });

  it('pipes the final response of a followed redirect to the client', async () => {
    upstream = await listen(http.createServer((req, res) => {
      if (req.url.startsWith('/a')) { res.writeHead(302, { location: '/b' }); res.end(); return; }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('final');
    }));
    const service = new ProxyService({ request: memoryRequest, logger: { debug() {}, info() {}, warn() {}, error() {} } });
    const port = upstream.address().port;
    service.register({
      getServiceName: () => 'r',
      getBaseUrl: () => `http://127.0.0.1:${port}`,
      isConfigured: () => true,
      getMaxRedirects: () => 2,
      getRetryConfig: () => ({ maxRetries: 0, delayMs: 0 }),
    });
    const app = express();
    app.use('/p', service.createMiddleware('r'));
    proxyApp = await listen(http.createServer(app));
    const body = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('no response')), 2000);
      http.get({ host: '127.0.0.1', port: proxyApp.address().port, path: '/p/a' }, (res) => {
        let text = '';
        res.on('data', (c) => { text += c; });
        res.on('end', () => { clearTimeout(t); resolve({ status: res.statusCode, text }); });
      }).on('error', reject);
    });
    expect(body).toEqual({ status: 200, text: 'final' });
  });
});
