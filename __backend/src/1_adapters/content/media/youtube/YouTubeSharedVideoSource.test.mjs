import { describe, it, expect, vi } from 'vitest';
import { youtubeVideoIdFrom, youtubeLinkFrom, isRealPlaylistId, YouTubeSharedVideoSource, safeThumbnail, isPrivateHost, ytimgThumbnail } from './YouTubeSharedVideoSource.mjs';

describe('youtubeVideoIdFrom', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=42s&si=abc', 'dQw4w9WgXcQ'],
    ['https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RD', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ?si=xyz', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/live/dQw4w9WgXcQ?feature=share', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/embed/dQw4w9WgXcQ', 'dQw4w9WgXcQ'],
  ])('%s', (url, id) => {
    expect(youtubeVideoIdFrom(url)?.value).toBe(id);
  });

  it.each([
    'https://www.youtube.com/@somechannel',
    'https://www.youtube.com/playlist?list=PL123',
    'https://evil.example/watch?v=dQw4w9WgXcQ',
    'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ$(x)',
    'javascript:alert(1)',
    'not a url',
    '',
  ])('refuses %s', (url) => {
    expect(youtubeVideoIdFrom(url)).toBeNull();
  });
});

describe('YouTubeSharedVideoSource', () => {
  const chain = () => ({
    fetch: vi.fn(async () => ({ kind: 'downloaded', title: 't', duration: 1, media: {} })),
    stored: vi.fn(async () => ({ title: 'k', duration: 2, media: {} })),
    cancel: vi.fn(async () => {}),
  });

  it('recognises a link as the youtube provider and its id', () => {
    const source = new YouTubeSharedVideoSource({ fetcher: chain() });
    expect(source.recognize('https://youtu.be/dQw4w9WgXcQ')).toEqual({ provider: 'youtube', sourceId: 'dQw4w9WgXcQ' });
    expect(source.recognize('https://example.com/x')).toBeNull();
  });

  it('fetches from the watch URL rebuilt from the id, never the shared text', async () => {
    const fetcher = chain();
    const source = new YouTubeSharedVideoSource({ fetcher });
    await source.fetch('dQw4w9WgXcQ', { name: 's000000000001' });
    expect(fetcher.fetch).toHaveBeenCalledWith('https://www.youtube.com/watch?v=dQw4w9WgXcQ', expect.objectContaining({ name: 's000000000001', signal: expect.any(AbortSignal) }));
    expect(await source.fetch('bad id!', {})).toMatchObject({ kind: 'failed' });
  });

  it('cancel aborts its running fetch and cancels in the chain', async () => {
    const fetcher = chain();
    let seen;
    fetcher.fetch.mockImplementation(async (_u, { signal }) => { seen = signal; await new Promise((r) => setTimeout(r, 5)); return { kind: 'failed', reason: 'cancelled' }; });
    const source = new YouTubeSharedVideoSource({ fetcher });
    const pending = source.fetch('dQw4w9WgXcQ', { name: 's000000000001' });
    await source.cancel('s000000000001');
    await pending;
    expect(seen.aborted).toBe(true);
    expect(fetcher.cancel).toHaveBeenCalledWith('s000000000001');
  });

  it('names its provider for a stored video, and streams from youtube:<id> as the last fallback', async () => {
    const source = new YouTubeSharedVideoSource({ fetcher: chain() });
    expect(await source.stored('s000000000001')).toMatchObject({ provider: 'youtube', title: 'k' });
    expect(source.streamContentId('dQw4w9WgXcQ')).toBe('youtube:dQw4w9WgXcQ');
    expect(source.streamContentId('bad')).toBeNull();
  });
});

describe('YouTubeSharedVideoSource.preview', () => {
  const ID = 'dQw4w9WgXcQ';
  const META = { title: 'A title', uploader: 'A channel', thumbnailUrl: 'https://img.example/t.jpg', duration: 212 };
  // A source's own non-YouTube thumbnail (a Piped proxy) is stored as the id's ytimg still.
  const PREVIEW = { title: 'A title', channel: 'A channel', thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg', durationSec: 212 };
  const make = ({ piped, ytdlp, now = () => 1_000, budgetMs = 3000 } = {}) => new YouTubeSharedVideoSource({
    fetcher: { fetch: vi.fn() },
    metadata: { piped, ytdlp },
    clock: now,
    previewBudgetMs: budgetMs,
    logger: { info() {}, warn() {}, debug() {} },
  });

  it('answers from Piped first and never asks yt-dlp then', async () => {
    const piped = { getVideoMeta: vi.fn(async () => META) };
    const ytdlp = { describe: vi.fn() };
    expect(await make({ piped, ytdlp }).preview(ID)).toEqual(PREVIEW);
    expect(piped.getVideoMeta).toHaveBeenCalledWith(ID);
    expect(ytdlp.describe).not.toHaveBeenCalled();
  });

  it('falls back to yt-dlp when Piped has nothing or throws', async () => {
    const ytdlp = { describe: vi.fn(async () => ({ title: 'T2', channel: 'C2', duration: 9, thumbnail: 'https://img.example/2.jpg' })) };
    for (const piped of [{ getVideoMeta: async () => null }, { getVideoMeta: async () => { throw new Error('down'); } }, null]) {
      expect(await make({ piped, ytdlp }).preview(ID)).toEqual({ title: 'T2', channel: 'C2', thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg', durationSec: 9 });
    }
    expect(ytdlp.describe).toHaveBeenCalledWith('https://www.youtube.com/watch?v=dQw4w9WgXcQ', expect.objectContaining({ timeoutMs: expect.any(Number), signal: expect.any(AbortSignal) }));
  });

  it('is null when every rung fails, and a bad id costs nothing', async () => {
    const piped = { getVideoMeta: vi.fn(async () => null) };
    const ytdlp = { describe: vi.fn(async () => { throw new Error('nope'); }) };
    expect(await make({ piped, ytdlp }).preview(ID)).toBeNull();
    expect(await make({ piped, ytdlp }).preview('bad id')).toBeNull();
    expect(await make({}).preview(ID)).toBeNull();
  });

  it('gives up after the budget, whatever is still running', async () => {
    vi.useFakeTimers();
    try {
      const piped = { getVideoMeta: () => new Promise(() => {}) };
      const ytdlp = { describe: () => new Promise(() => {}) };
      const pending = make({ piped, ytdlp }).preview(ID);
      await vi.advanceTimersByTimeAsync(3001);
      expect(await pending).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('caches a found preview for 10 minutes (injected clock)', async () => {
    let t = 1_000;
    const piped = { getVideoMeta: vi.fn(async () => META) };
    const source = make({ piped, now: () => t });
    await source.preview(ID);
    t += 9 * 60_000;
    await source.preview(ID);
    expect(piped.getVideoMeta).toHaveBeenCalledTimes(1);
    t += 2 * 60_000;
    await source.preview(ID);
    expect(piped.getVideoMeta).toHaveBeenCalledTimes(2);
  });

  it('ten calls for one failing id start one lookup per negative window (45 s)', async () => {
    let t = 1_000;
    const piped = { getVideoMeta: vi.fn(async () => null) };
    const ytdlp = { describe: vi.fn(async () => { throw new Error('nope'); }) };
    const source = make({ piped, ytdlp, now: () => t });
    for (let i = 0; i < 10; i += 1) expect(await source.preview(ID)).toBeNull();
    expect(piped.getVideoMeta).toHaveBeenCalledTimes(1);
    expect(ytdlp.describe).toHaveBeenCalledTimes(1);
    t += 44_000;
    await source.preview(ID);
    expect(piped.getVideoMeta).toHaveBeenCalledTimes(1);
    t += 2_000;
    await source.preview(ID);
    expect(piped.getVideoMeta).toHaveBeenCalledTimes(2);
  });

  it('a budget that runs out is null, kills the yt-dlp run, and leaves no positive cache entry', async () => {
    vi.useFakeTimers();
    try {
      let t = 1_000;
      let seen;
      const ytdlp = { describe: vi.fn((_u, { signal }) => { seen = signal; return new Promise(() => {}); }) };
      const source = make({ ytdlp, now: () => t });
      const pending = source.preview(ID);
      await vi.advanceTimersByTimeAsync(3001);
      expect(await pending).toBeNull();
      expect(seen.aborted).toBe(true);
      // Not a found entry: after the negative window it is looked up again.
      t += 46_000;
      const again = source.preview(ID);
      await vi.advanceTimersByTimeAsync(3001);
      expect(await again).toBeNull();
      expect(ytdlp.describe).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('gives the yt-dlp run only what is left of the budget', async () => {
    const piped = { getVideoMeta: async () => { await new Promise((r) => setTimeout(r, 40)); return null; } };
    const ytdlp = { describe: vi.fn(async () => null) };
    await make({ piped, ytdlp, budgetMs: 200 }).preview(ID);
    const { timeoutMs } = ytdlp.describe.mock.calls[0][1];
    expect(timeoutMs).toBeLessThan(200);
    expect(timeoutMs).toBeGreaterThan(0);
  });

  it('at most two yt-dlp runs at once; the third lookup gets null without starting one', async () => {
    const release = [];
    const ytdlp = { describe: vi.fn(() => new Promise((resolve) => { release.push(() => resolve({ title: 'T', channel: 'C' })); })) };
    const source = make({ ytdlp });
    const ids = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc'];
    const results = ids.map((i) => source.preview(i));
    expect(await results[2]).toBeNull();
    expect(ytdlp.describe).toHaveBeenCalledTimes(2);
    release.forEach((r) => r());
    expect((await results[0]).title).toBe('T');
    // A slot is free again for a new id.
    const next = source.preview('ddddddddddd');
    await new Promise((r) => setTimeout(r, 0));
    release.at(-1)();
    expect((await next)?.title).toBe('T');
  });

  it('a lookup skipped because the probe cap is full is not cached as a failure', async () => {
    const release = [];
    const ytdlp = { describe: vi.fn(() => new Promise((resolve) => { release.push(() => resolve({ title: 'T', channel: 'C' })); })) };
    const source = make({ ytdlp, now: () => 1_000 });
    const held = ['aaaaaaaaaaa', 'bbbbbbbbbbb'].map((i) => source.preview(i));
    expect(await source.preview('ccccccccccc')).toBeNull();
    release.forEach((r) => r());
    await Promise.all(held);
    // The slot is free: the same id is looked up now, not answered null from a cache.
    const next = source.preview('ccccccccccc');
    await new Promise((r) => setTimeout(r, 0));
    release.at(-1)();
    expect((await next)?.title).toBe('T');
  });

  it('a yt-dlp rung that yields a channel survives a video with no playable format', async () => {
    // describe() needs no playable format: it answers for a live or age-gated video
    const ytdlp = { describe: vi.fn(async () => ({ title: 'Live now', channel: 'A channel', thumbnail: null, duration: null })) };
    expect(await make({ ytdlp }).preview(ID)).toEqual({ title: 'Live now', channel: 'A channel', thumbnail: ytimgThumbnail(ID), durationSec: null });
  });

  it('keeps an https public thumbnail, and derives the ytimg still from the id otherwise', async () => {
    const piped = { getVideoMeta: async () => ({ ...META, thumbnailUrl: 'http://piped.lan:8080/proxy/x.jpg' }) };
    expect((await make({ piped }).preview(ID)).thumbnail).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(make({}).fallbackThumbnail(ID)).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    expect(make({}).fallbackThumbnail('bad id')).toBeNull();
  });

  it('shares one lookup between concurrent callers', async () => {
    const piped = { getVideoMeta: vi.fn(async () => META) };
    const source = make({ piped });
    await Promise.all([source.preview(ID), source.preview(ID)]);
    expect(piped.getVideoMeta).toHaveBeenCalledTimes(1);
  });
});

describe('thumbnail scheme and host rule', () => {
  const ID = 'dQw4w9WgXcQ';
  const STILL = `https://i.ytimg.com/vi/${ID}/hqdefault.jpg`;
  it.each([
    ['https://i.ytimg.com/vi/x/hq.jpg', 'https://i.ytimg.com/vi/x/hq.jpg'],
    ['https://piped.example.org/proxy/a.jpg?host=i.ytimg.com', 'https://piped.example.org/proxy/a.jpg?host=i.ytimg.com'],
    ['http://i.ytimg.com/vi/x/hq.jpg', STILL],
    ['https://piped/proxy/a.jpg', STILL],
    ['https://piped.lan/proxy/a.jpg', STILL],
    ['https://nas.local/a.jpg', STILL],
    ['https://localhost/a.jpg', STILL],
    ['https://127.0.0.1/a.jpg', STILL],
    ['https://10.0.0.5/a.jpg', STILL],
    ['https://192.168.1.2/a.jpg', STILL],
    ['https://172.16.0.1/a.jpg', STILL],
    ['https://169.254.1.1/a.jpg', STILL],
    ['https://[::1]/a.jpg', STILL],
    ['data:image/png;base64,AAAA', STILL],
    ['javascript:alert(1)', STILL],
    ['not a url', STILL],
    ['', STILL], [null, STILL], [undefined, STILL],
  ])('%j', (raw, expected) => expect(safeThumbnail(raw, ID)).toBe(expected));

  it('knows private hosts', () => {
    for (const h of ['localhost', 'a.local', 'x', '10.1.2.3', '172.31.0.1', '100.64.0.1', '[fe80::1]']) expect(isPrivateHost(h)).toBe(true);
    for (const h of ['i.ytimg.com', '172.32.0.1', '8.8.8.8', 'piped.example.org']) expect(isPrivateHost(h)).toBe(false);
  });
});

describe('YouTubeSharedVideoSource.preview: oEmbed first', () => {
  const ID = 'dQw4w9WgXcQ';
  const OE = { title: 'oEmbed title', author: 'oEmbed channel', thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg' };
  const make = ({ oembed, piped, ytdlp, now = () => 1_000, probeImage } = {}) => new YouTubeSharedVideoSource({
    fetcher: { fetch: vi.fn() }, metadata: { oembed, piped, ytdlp }, clock: now, ...(probeImage ? { probeImage } : {}), previewBudgetMs: 3000, logger: { info() {}, warn() {}, debug() {} },
  });
  const later = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

  /** Advance fake time in 10 ms steps; the ms at which the promise first settled. */
  async function settledAt(promise, limitMs = 4000) {
    let at = null;
    let value;
    promise.then((v) => { value = v; at = at ?? 'done'; });
    for (let t = 0; t <= limitMs; t += 10) {
      await vi.advanceTimersByTimeAsync(10);
      if (at === 'done') return { ms: t + 10, value };
    }
    return { ms: null, value };
  }

  it('answers from oEmbed first and fast; Piped fills the length', async () => {
    vi.useFakeTimers();
    try {
      const oembed = { get: vi.fn(() => later(100, OE)) };
      const piped = { getVideoMeta: vi.fn(() => later(200, { title: 'Piped title', uploader: 'Piped channel', duration: 212 })) };
      const ytdlp = { describe: vi.fn() };
      const { ms, value } = await settledAt(make({ oembed, piped, ytdlp }).preview(ID));
      expect(value).toEqual({ title: 'oEmbed title', channel: 'oEmbed channel', thumbnail: OE.thumbnail, durationSec: 212 });
      expect(oembed.get).toHaveBeenCalledWith(ID, expect.objectContaining({ timeoutMs: expect.any(Number), signal: expect.any(AbortSignal) }));
      expect(ytdlp.describe).not.toHaveBeenCalled();
      expect(ms).toBeLessThanOrEqual(320);
    } finally { vi.useRealTimers(); }
  });

  it('a slow Piped (2.6 s) never holds the title back: about 0.7 s instead of 2.6 s, and the length upgrades the cache', async () => {
    vi.useFakeTimers();
    try {
      let t = 1_000;
      const oembed = { get: vi.fn(() => later(100, OE)) };
      const slowMeta = { title: 'Piped title', duration: 212 };
      const piped = { getVideoMeta: vi.fn(() => later(2600, slowMeta)) };
      const withOembed = make({ oembed, piped, now: () => t });
      const fast = await settledAt(withOembed.preview(ID));
      expect(fast.value).toEqual({ title: 'oEmbed title', channel: 'oEmbed channel', thumbnail: OE.thumbnail, durationSec: null });
      expect(fast.ms).toBeLessThanOrEqual(720);

      // The old ladder (Piped only) takes the whole 2.6 s for the same answer.
      const old = await settledAt(make({ piped: { getVideoMeta: vi.fn(() => later(2600, { ...slowMeta, uploader: 'C' })) } }).preview(ID));
      expect(old.ms).toBeGreaterThanOrEqual(2600);

      // Piped lands later and fills the cached entry.
      await vi.advanceTimersByTimeAsync(2500);
      t += 5_000;
      const again = await withOembed.preview(ID);
      expect(again.durationSec).toBe(212);
      expect(oembed.get).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it('with oEmbed answered and no Piped or yt-dlp, it answers at once', async () => {
    const oembed = { get: vi.fn(async () => OE) };
    expect(await make({ oembed }).preview(ID)).toMatchObject({ title: 'oEmbed title', durationSec: null });
  });

  it('oEmbed 404 or 401 (null) falls through to the old ladder', async () => {
    const oembed = { get: vi.fn(async () => null) };
    const piped = { getVideoMeta: vi.fn(async () => ({ title: 'Piped title', uploader: 'Piped channel', thumbnailUrl: 'https://i.ytimg.com/a.jpg', duration: 9 })) };
    expect(await make({ oembed, piped }).preview(ID)).toEqual({ title: 'Piped title', channel: 'Piped channel', thumbnail: 'https://i.ytimg.com/a.jpg', durationSec: 9 });
    const ytdlp = { describe: vi.fn(async () => ({ title: 'T', channel: 'C', thumbnail: null, duration: 4 })) };
    expect((await make({ oembed, ytdlp }).preview(ID)).channel).toBe('C');
  });

  it('oEmbed that throws or is down falls through too', async () => {
    const oembed = { get: vi.fn(async () => { throw new Error('down'); }) };
    const piped = { getVideoMeta: vi.fn(async () => ({ title: 'Piped title', duration: 9 })) };
    expect((await make({ oembed, piped }).preview(ID)).title).toBe('Piped title');
  });

  it('keeps the thumbnail rule: an oEmbed thumbnail off the allow-list or on http becomes the ytimg still', async () => {
    const oembed = { get: vi.fn(async () => ({ ...OE, thumbnail: 'http://i.ytimg.com/x.jpg' })) };
    expect((await make({ oembed }).preview(ID)).thumbnail).toBe(`https://i.ytimg.com/vi/${ID}/hqdefault.jpg`);
  });

  it('the negative cache and probe cap still hold when oEmbed has nothing', async () => {
    const oembed = { get: vi.fn(async () => null) };
    const piped = { getVideoMeta: vi.fn(async () => null) };
    const source = make({ oembed, piped });
    for (let i = 0; i < 5; i += 1) expect(await source.preview(ID)).toBeNull();
    expect(oembed.get).toHaveBeenCalledTimes(1);
    expect(piped.getVideoMeta).toHaveBeenCalledTimes(1);
  });

  it('a yt-dlp run only fills a missing length (and is skipped when Piped gave it)', async () => {
    const oembed = { get: vi.fn(async () => OE) };
    const ytdlp = { describe: vi.fn(async () => ({ title: 'T', channel: 'C', thumbnail: null, duration: 77 })) };
    const piped = { getVideoMeta: vi.fn(async () => null) };
    expect((await make({ oembed, piped, ytdlp }).preview(ID)).durationSec).toBe(77);
    expect(ytdlp.describe).toHaveBeenCalledTimes(1);
  });
});

describe('YouTubeSharedVideoSource thumbnails: 16:9 first', () => {
  const ID = 'dQw4w9WgXcQ';
  const still = (n) => `https://i.ytimg.com/vi/${ID}/${n}.jpg`;
  const oembed = { get: vi.fn(async () => ({ title: 'T', author: 'C', thumbnail: still('hqdefault') })) };
  const make = (probeImage, over = {}) => new YouTubeSharedVideoSource({ fetcher: { fetch: vi.fn() }, metadata: { oembed }, probeImage, previewBudgetMs: 3000, logger: { info() {}, warn() {}, debug() {} }, ...over });
  const exists = (...names) => vi.fn(async (url) => names.some((n) => url.endsWith(`/${n}.jpg`)));

  it('maxresdefault when it exists', async () => {
    expect((await make(exists('maxresdefault', 'sddefault', 'hqdefault')).preview(ID)).thumbnail).toBe(still('maxresdefault'));
  });
  it('sddefault when maxres does not exist (404), in that order', async () => {
    const probe = exists('sddefault', 'hqdefault');
    expect((await make(probe).preview(ID)).thumbnail).toBe(still('sddefault'));
    expect(probe.mock.calls.map(([u]) => u.split('/').pop())).toEqual(['maxresdefault.jpg', 'sddefault.jpg']);
  });
  it('the source\'s own hqdefault only as the last fallback', async () => {
    expect((await make(exists()).preview(ID)).thumbnail).toBe(still('hqdefault'));
    expect((await make(vi.fn(async () => { throw new Error('down'); })).preview(ID)).thumbnail).toBe(still('hqdefault'));
  });
  it('checks once per id', async () => {
    const probe = exists('maxresdefault');
    const source = make(probe, { negativeTtlMs: 0 });
    await source.preview(ID);
    const calls = probe.mock.calls.length;
    await source.preview(ID);
    expect(probe.mock.calls.length).toBe(calls);
  });
  it('no probe wired: the source\'s own thumbnail, as before', async () => {
    expect((await make(null).preview(ID)).thumbnail).toBe(still('hqdefault'));
  });
  it('lists the stills for the relay, 16:9 first', () => {
    expect(make(null).thumbnailCandidates(ID)).toEqual([still('maxresdefault'), still('sddefault'), still('hqdefault')]);
    expect(make(null).thumbnailCandidates('bad')).toEqual([]);
  });
});

describe('YouTubeSharedVideoSource: the still never holds the title back', () => {
  const ID = 'dQw4w9WgXcQ';
  const still = (n) => `https://i.ytimg.com/vi/${ID}/${n}.jpg`;
  const oembed = { get: vi.fn(async () => ({ title: 'T', author: 'C', thumbnail: still('hqdefault') })) };
  const quiet = { info() {}, warn() {}, debug() {} };
  const later = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));

  it('a slow probe: the title goes out with the stored thumbnail, and the better still upgrades the cache', async () => {
    vi.useFakeTimers();
    try {
      let t = 1_000;
      const probeImage = vi.fn((u) => later(2000, u.endsWith('maxresdefault.jpg')));
      const source = new YouTubeSharedVideoSource({ fetcher: { fetch: vi.fn() }, metadata: { oembed }, probeImage, clock: () => t, previewBudgetMs: 3000, logger: quiet });
      const pending = source.preview(ID);
      await vi.advanceTimersByTimeAsync(700);
      expect((await pending).thumbnail).toBe(still('hqdefault'));
      await vi.advanceTimersByTimeAsync(2500);
      t += 5_000;
      expect((await source.preview(ID)).thumbnail).toBe(still('maxresdefault'));
    } finally { vi.useRealTimers(); }
  });

  it('only definite 404s are remembered: a probe that could not tell is asked again', async () => {
    const answers = [null, null, true];
    const probeImage = vi.fn(async () => (answers.length ? answers.shift() : true));
    let t = 1_000;
    const source = new YouTubeSharedVideoSource({ fetcher: { fetch: vi.fn() }, metadata: { oembed }, probeImage, clock: () => t, negativeTtlMs: 0, previewBudgetMs: 3000, logger: quiet });
    expect((await source.preview(ID)).thumbnail).toBe(still('hqdefault'));
    t += 1;
    expect((await source.preview(ID)).thumbnail).toBe(still('maxresdefault'));
  });

  it('a definite 404 on both is remembered (not probed again)', async () => {
    const probeImage = vi.fn(async () => false);
    let t = 1_000;
    const source = new YouTubeSharedVideoSource({ fetcher: { fetch: vi.fn() }, metadata: { oembed }, probeImage, clock: () => t, negativeTtlMs: 0, previewBudgetMs: 3000, logger: quiet });
    await source.preview(ID);
    const calls = probeImage.mock.calls.length;
    t += 1;
    await source.preview(ID);
    expect(probeImage.mock.calls.length).toBe(calls);
  });

  it('the probe is handed the lookup\'s abort signal', async () => {
    const probeImage = vi.fn(async () => true);
    await new YouTubeSharedVideoSource({ fetcher: { fetch: vi.fn() }, metadata: { oembed }, probeImage, previewBudgetMs: 3000, logger: quiet }).preview(ID);
    expect(probeImage.mock.calls[0][1]).toMatchObject({ signal: expect.any(AbortSignal) });
  });
});

describe('YouTube playlist links', () => {
  const PL = 'PLabcdefghijklmnop';
  it.each([
    ['https://www.youtube.com/playlist?list=' + PL, { videoId: null, playlistId: PL }],
    ['https://youtube.com/playlist?list=' + PL + '&si=x', { videoId: null, playlistId: PL }],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=' + PL, { videoId: 'dQw4w9WgXcQ', playlistId: PL }],
    ['https://youtu.be/dQw4w9WgXcQ?list=' + PL + '&index=3', { videoId: 'dQw4w9WgXcQ', playlistId: PL }],
    ['https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=OLAK5uy_abcdefghijklm', { videoId: 'dQw4w9WgXcQ', playlistId: 'OLAK5uy_abcdefghijklm' }],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', { videoId: 'dQw4w9WgXcQ', playlistId: null }],
  ])('%s', (url, expected) => expect(youtubeLinkFrom(url)).toEqual(expected));

  it.each([
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ',          // a Mix
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDEMabcdefghijk',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=ULdQw4w9WgXcQ',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=UUabcdefghijklmnop',    // an uploads list
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=LL',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=WL',
  ])('a mix or auto list is only the video: %s', (url) => {
    expect(youtubeLinkFrom(url)).toEqual({ videoId: 'dQw4w9WgXcQ', playlistId: null });
  });

  it('a playlist page with a mix or no list is not ours; look-alike hosts are not YouTube', () => {
    expect(youtubeLinkFrom('https://www.youtube.com/playlist?list=RDabcdefghijkl')).toBeNull();
    expect(youtubeLinkFrom('https://www.youtube.com/playlist')).toBeNull();
    expect(youtubeLinkFrom('https://evil.example/playlist?list=' + PL)).toBeNull();
    expect(youtubeLinkFrom('https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ&list=' + PL)).toBeNull();
    expect(youtubeLinkFrom('not a url')).toBeNull();
    expect(isRealPlaylistId(PL)).toBe(true);
    expect(isRealPlaylistId('RDabcdefghijkl')).toBe(false);
  });

  it('recognize names the playlist beside the video, and a mix is just the video', () => {
    const source = new YouTubeSharedVideoSource({ fetcher: { fetch: vi.fn() } });
    expect(source.recognize('https://www.youtube.com/playlist?list=' + PL)).toEqual({ provider: 'youtube', sourceId: null, playlistId: PL });
    expect(source.recognize('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=' + PL)).toEqual({ provider: 'youtube', sourceId: 'dQw4w9WgXcQ', playlistId: PL });
    expect(source.recognize('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ')).toEqual({ provider: 'youtube', sourceId: 'dQw4w9WgXcQ' });
  });

  it('reads a playlist flat through yt-dlp: items with lengths and stills, the count, and null when it cannot', async () => {
    const describePlaylist = vi.fn(async () => ({ title: 'Mix tape', channel: 'A channel', count: 120, items: [{ id: 'dQw4w9WgXcQ', title: 'One', duration: 200 }, { id: 'bad id', title: 'junk' }, { id: 'aaaaaaaaaaa', title: 'Two', duration: null }] }));
    const source = new YouTubeSharedVideoSource({ fetcher: { fetch: vi.fn() }, metadata: { ytdlp: { describePlaylist } }, logger: { info() {}, warn() {}, debug() {} } });
    const out = await source.playlist(PL, { limit: 50 });
    expect(describePlaylist).toHaveBeenCalledWith('https://www.youtube.com/playlist?list=' + PL, expect.objectContaining({ limit: 50 }));
    expect(out).toMatchObject({ title: 'Mix tape', channel: 'A channel', count: 120 });
    expect(out.items.map((i) => [i.sourceId, i.durationSec])).toEqual([['dQw4w9WgXcQ', 200], ['aaaaaaaaaaa', null]]);
    expect(out.items[0].thumbnail).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
    // The item's own link is this adapter's to make: the use case never builds a YouTube URL.
    expect(out.items[0].url).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    const failing = new YouTubeSharedVideoSource({ fetcher: { fetch: vi.fn() }, metadata: { ytdlp: { describePlaylist: async () => { throw new Error('private'); } } }, logger: { info() {}, warn() {}, debug() {} } });
    expect(await failing.playlist(PL)).toBeNull();
    expect(await source.playlist('RDabc')).toBeNull();
  });

  it('names its own untitled video and the hosts its stills come from (no one else knows them)', () => {
    const source = new YouTubeSharedVideoSource({ fetcher: { fetch: vi.fn() }, logger: { info() {}, warn() {}, debug() {} } });
    expect(source.label).toBe('YouTube video');
    expect(source.imageHosts).toEqual(expect.arrayContaining(['i.ytimg.com', 'img.youtube.com']));
  });
});

describe('the ids a YouTube share plays (contentIdFor / listContentIdFor)', () => {
  const PLID = 'PLr7z7yWqxWRDOwwLppQfiQBjc9k7h9utW';
  const quietLog = { info() {}, warn() {}, debug() {} };

  it('a video plays as youtube:<id>; a playlist as youtube:list/<id>, from a video on as youtube:list/<id>/<videoId>', () => {
    const source = new YouTubeSharedVideoSource({ fetcher: { fetch: vi.fn() }, logger: quietLog });
    expect(source.contentIdFor('qr0f6t2UbOo')).toBe('youtube:qr0f6t2UbOo');
    expect(source.contentIdFor('not an id')).toBeNull();
    expect(source.listContentIdFor(PLID)).toBe(`youtube:list/${PLID}`);
    expect(source.listContentIdFor(PLID, { from: 'qr0f6t2UbOo' })).toBe(`youtube:list/${PLID}/qr0f6t2UbOo`);
    expect(source.listContentIdFor(PLID, { from: 'bad' })).toBe(`youtube:list/${PLID}`);
    expect(source.listContentIdFor('RDqr0f6t2UbOo')).toBeNull();   // a mix is never a list
  });

  it('the share and the youtube:list content source read a list once (kept 60 s), concurrent reads share one run', async () => {
    let now = 1_000_000;
    const describePlaylist = vi.fn(async () => ({ title: 'L', channel: null, count: 1, items: [{ id: 'qr0f6t2UbOo', title: 'A', duration: 10 }] }));
    const source = new YouTubeSharedVideoSource({ fetcher: { fetch: vi.fn() }, metadata: { ytdlp: { describePlaylist } }, clock: () => now, logger: quietLog });
    const [a, b] = await Promise.all([source.playlist(PLID, { limit: 50 }), source.playlist(PLID, { limit: 50 })]);
    expect(a).toBe(b);
    expect(await source.playlist(PLID, { limit: 50 })).toBe(a);
    expect(describePlaylist).toHaveBeenCalledTimes(1);
    now += 61_000;
    await source.playlist(PLID, { limit: 50 });
    expect(describePlaylist).toHaveBeenCalledTimes(2);
  });

  it('a list that could not be read is not remembered', async () => {
    const describePlaylist = vi.fn(async () => null);
    const source = new YouTubeSharedVideoSource({ fetcher: { fetch: vi.fn() }, metadata: { ytdlp: { describePlaylist } }, logger: quietLog });
    expect(await source.playlist(PLID)).toBeNull();
    expect(await source.playlist(PLID)).toBeNull();
    expect(describePlaylist).toHaveBeenCalledTimes(2);
  });
});
