import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchYouTubeOEmbed } from './YouTubeOEmbed.mjs';

const ID = 'dQw4w9WgXcQ';
const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

describe('fetchYouTubeOEmbed', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks youtube.com/oembed for the watch URL built from the id, no redirects, and maps the answer', async () => {
    const f = vi.fn(async () => reply(200, { title: 'A title', author_name: 'A channel', thumbnail_url: 'https://i.ytimg.com/vi/x/hq.jpg' }));
    vi.stubGlobal('fetch', f);
    expect(await fetchYouTubeOEmbed(ID)).toEqual({ title: 'A title', author: 'A channel', thumbnail: 'https://i.ytimg.com/vi/x/hq.jpg' });
    const [url, opts] = f.mock.calls[0];
    expect(url.origin + url.pathname).toBe('https://www.youtube.com/oembed');
    expect(url.searchParams.get('url')).toBe(`https://www.youtube.com/watch?v=${ID}`);
    expect(url.searchParams.get('format')).toBe('json');
    expect(opts.redirect).toBe('error');
  });

  it('401, 404, junk and a throw are all null', async () => {
    for (const r of [reply(401, '{}'), reply(404, '{}'), reply(200, 'not json'), reply(200, { author_name: 'x' })]) {
      vi.stubGlobal('fetch', vi.fn(async () => r));
      expect(await fetchYouTubeOEmbed(ID)).toBeNull();
    }
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    expect(await fetchYouTubeOEmbed(ID)).toBeNull();
  });

  it('never calls out for anything but an 11-character id', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    for (const bad of ['short', 'dQw4w9WgXcQ&x=1', '../../etc', '', null]) expect(await fetchYouTubeOEmbed(bad)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it('gives up at its timeout', async () => {
    vi.stubGlobal('fetch', vi.fn((_u, { signal }) => new Promise((_r, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))));
    const started = Date.now();
    expect(await fetchYouTubeOEmbed(ID, { timeoutMs: 30 })).toBeNull();
    expect(Date.now() - started).toBeLessThan(500);
  });
});
