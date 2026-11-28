import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchShareImage, SHARE_IMAGE_HOSTS } from './ShareImageRelay.mjs';

/** A response whose body is a stream of chunks, which counts what was pulled. */
const ok = (type, chunks, headers = {}) => {
  const pulled = { n: 0, cancelled: false };
  const list = [...chunks];
  return {
    pulled,
    ok: true,
    status: 200,
    headers: { get: (k) => ({ 'content-type': type, ...headers })[k.toLowerCase()] ?? null },
    body: { getReader: () => ({
      read: async () => (list.length ? (pulled.n += 1, { done: false, value: list.shift() }) : { done: true }),
      cancel: async () => { pulled.cancelled = true; },
    }) },
  };
};
const MB = 1024 * 1024;

describe('the thumbnail relay', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('fetches an image from an allowed https host, with no redirects, and returns its type and bytes', async () => {
    const f = vi.fn(async () => ok('image/jpeg', [new Uint8Array([1, 2]), new Uint8Array([3])]));
    vi.stubGlobal('fetch', f);
    const out = await fetchShareImage('https://i.ytimg.com/vi/x/hq.jpg');
    expect(out.contentType).toBe('image/jpeg');
    expect([...out.body]).toEqual([1, 2, 3]);
    expect(f.mock.calls[0][1]).toMatchObject({ redirect: 'error' });
  });

  it('never fetches http, a private host, a host off the allow-list, or garbage', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    for (const url of ['http://i.ytimg.com/a.jpg', 'https://10.0.0.5/a.jpg', 'https://nas.local/a.jpg', 'https://localhost/a', 'https://evil.example/a.jpg', 'https://ytimg.com.evil.example/a.jpg', 'not a url', null]) {
      expect(await fetchShareImage(url)).toBeNull();
    }
    expect(f).not.toHaveBeenCalled();
    expect(SHARE_IMAGE_HOSTS).toContain('i.ytimg.com');
  });

  it('also takes the configured Piped proxy host (and its subdomains), nothing else added', async () => {
    const f = vi.fn(async () => ok('image/png', [new Uint8Array([9])]));
    vi.stubGlobal('fetch', f);
    expect(await fetchShareImage('https://pipedproxy.example.org/a.png')).toBeNull();
    const withPiped = (url) => fetchShareImage(url, { allowHosts: ['example.org'] });
    expect((await withPiped('https://pipedproxy.example.org/a.png')).contentType).toBe('image/png');
    expect((await withPiped('https://example.org/a.png')).contentType).toBe('image/png');
    expect(await withPiped('https://notexample.org/a.png')).toBeNull();
  });

  it('refuses a non-image answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok('text/html', [new Uint8Array(10)])));
    expect(await fetchShareImage('https://i.ytimg.com/a.jpg')).toBeNull();
  });

  it('stops reading at the cap when there is no Content-Length, and cancels the body', async () => {
    const res = ok('image/jpeg', Array.from({ length: 50 }, () => new Uint8Array(512 * 1024)));
    vi.stubGlobal('fetch', vi.fn(async () => res));
    expect(await fetchShareImage('https://i.ytimg.com/a.jpg')).toBeNull();
    expect(res.pulled.n).toBeLessThanOrEqual(5);
    expect(res.pulled.cancelled).toBe(true);
  });

  it('refuses at once a declared length over the cap', async () => {
    const res = ok('image/jpeg', [new Uint8Array(10)], { 'content-length': String(9 * MB) });
    vi.stubGlobal('fetch', vi.fn(async () => res));
    expect(await fetchShareImage('https://i.ytimg.com/a.jpg')).toBeNull();
    expect(res.pulled.n).toBe(0);
  });

  it('a failing fetch is null, never a throw', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('boom'); }));
    expect(await fetchShareImage('https://i.ytimg.com/a.jpg')).toBeNull();
  });
});

describe('probeShareImage (does the still exist)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const head = (status, type) => ({ ok: status < 400, status, headers: { get: () => type } });

  it('a ytimg still that answers 200 image is true; a 404 is false; nothing else is asked', async () => {
    const { probeShareImage } = await import('./ShareImageRelay.mjs');
    const f = vi.fn(async (u) => (String(u).includes('maxres') ? head(404, 'text/html') : head(200, 'image/jpeg')));
    vi.stubGlobal('fetch', f);
    expect(await probeShareImage('https://i.ytimg.com/vi/x/maxresdefault.jpg')).toBe(false);
    expect(await probeShareImage('https://i.ytimg.com/vi/x/sddefault.jpg')).toBe(true);
    expect(f.mock.calls[0][1]).toMatchObject({ method: 'HEAD', redirect: 'error' });
    for (const bad of ['http://i.ytimg.com/a.jpg', 'https://evil.example/a.jpg', 'https://10.0.0.1/a.jpg', 'x', null]) expect(await probeShareImage(bad)).toBe(false);
    expect(f).toHaveBeenCalledTimes(2);
    // Could not tell is not "does not exist": a blip must never be remembered as a 404.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    expect(await probeShareImage('https://i.ytimg.com/vi/x/sddefault.jpg')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => head(503, 'text/html')));
    expect(await probeShareImage('https://i.ytimg.com/vi/x/sddefault.jpg')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => head(410, 'text/html')));
    expect(await probeShareImage('https://i.ytimg.com/vi/x/sddefault.jpg')).toBe(false);
  });

  it('honours an abort signal from the caller', async () => {
    const { probeShareImage } = await import('./ShareImageRelay.mjs');
    vi.stubGlobal('fetch', vi.fn((_u, { signal }) => new Promise((_r, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))));
    const ctl = new AbortController();
    const pending = probeShareImage('https://i.ytimg.com/vi/x/sddefault.jpg', { signal: ctl.signal });
    ctl.abort();
    expect(await pending).toBeNull();
  });
});
