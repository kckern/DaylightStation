import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchShareImage } from './ShareImageRelay.mjs';

describe('the thumbnail relay', () => {
  const ok = (type, bytes, headers = {}) => ({ ok: true, status: 200, headers: { get: (k) => ({ 'content-type': type, ...headers })[k.toLowerCase()] ?? null }, arrayBuffer: async () => bytes });
  afterEach(() => vi.unstubAllGlobals());

  it('fetches a public https image, with no redirects, and returns its type and bytes', async () => {
    const f = vi.fn(async () => ok('image/jpeg', new Uint8Array([1, 2, 3]).buffer));
    vi.stubGlobal('fetch', f);
    const out = await fetchShareImage('https://i.ytimg.com/vi/x/hq.jpg');
    expect(out.contentType).toBe('image/jpeg');
    expect([...out.body]).toEqual([1, 2, 3]);
    expect(f.mock.calls[0][1]).toMatchObject({ redirect: 'error' });
  });

  it('never fetches http, a private host, or garbage', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    for (const url of ['http://i.ytimg.com/a.jpg', 'https://10.0.0.5/a.jpg', 'https://nas.local/a.jpg', 'https://localhost/a', 'not a url', null]) {
      expect(await fetchShareImage(url)).toBeNull();
    }
    expect(f).not.toHaveBeenCalled();
  });

  it('refuses a non-image answer and one over the size cap', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ok('text/html', new ArrayBuffer(10))));
    expect(await fetchShareImage('https://i.ytimg.com/a.jpg')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => ok('image/jpeg', new ArrayBuffer(3 * 1024 * 1024))));
    expect(await fetchShareImage('https://i.ytimg.com/a.jpg')).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => ok('image/jpeg', new ArrayBuffer(10), { 'content-length': String(9 * 1024 * 1024) })));
    expect(await fetchShareImage('https://i.ytimg.com/a.jpg')).toBeNull();
  });

  it('a failing fetch is null, never a throw', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('boom'); }));
    expect(await fetchShareImage('https://i.ytimg.com/a.jpg')).toBeNull();
  });
});
