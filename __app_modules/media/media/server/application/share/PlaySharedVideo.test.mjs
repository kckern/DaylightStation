import { describe, it, expect, vi } from 'vitest';
import { PlaySharedVideo } from './PlaySharedVideo.mjs';
import { ShareJobs, SHARE_JOB_ID, randomShareId } from './ShareJobs.mjs';

const quiet = () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() });
const flush = () => new Promise((r) => setTimeout(r, 0));
const MEDIA = { size: 10, mimeType: 'video/mp4', open: () => null };

function fakeSource({ result = { kind: 'downloaded', title: 'A video', duration: 30, media: MEDIA }, ticks = [0.2, 0.6], stream = 'stream:abc', stored = null, preview = undefined } = {}) {
  let release;
  const gate = new Promise((r) => { release = r; });
  return {
    release: () => release(),
    recognize: vi.fn((url) => (url.includes('video.example') ? { provider: 'example', sourceId: 'abc' } : null)),
    fetch: vi.fn(async (_id, { onProgress }) => {
      ticks.forEach((t) => onProgress(t));
      await gate;
      return result;
    }),
    stored: vi.fn(async () => stored),
    cancel: vi.fn(async () => {}),
    streamContentId: vi.fn(() => stream),
    // No preview given: a SHORT video (a known length under the quickstart threshold), so a test about something
    // else keeps download-first. A video of unknown length streams first now (#maybeQuickstart).
    preview: vi.fn(preview === undefined ? async () => ({ title: null, durationSec: 60 }) : (typeof preview === 'function' ? preview : async () => preview)),
  };
}

function build({ source = fakeSource(), load = vi.fn(async () => ({ ok: true })), stop = vi.fn(async () => {}), notify = vi.fn(async () => {}), stallMs = 150_000, current = null, maxLivePerUser, streamPlayable, fetchImage, displayName, maxConcurrentFetches, quickstartMinSec } = {}) {
  // The fake session: what each screen was last told to play, unless a test says otherwise.
  const playing = {};
  const loadAndNote = async (device, query, opts) => { const r = await load(device, query, opts); if (r?.ok !== false) playing[device] = query.play; return r; };
  let n = 0;
  let now = 1_000_000;
  const clock = () => now;
  const jobs = new ShareJobs({ clock, newId: () => `s${String(++n).padStart(12, '0')}` });
  const scheduled = [];
  const useCase = new PlaySharedVideo({
    jobs, sources: [source], screens: { load: loadAndNote, stop, current: current || vi.fn((device) => playing[device] ?? null) }, notify, ...(maxLivePerUser ? { maxLivePerUser } : {}), ...(streamPlayable ? { streamPlayable } : {}), ...(fetchImage ? { fetchImage } : {}), ...(displayName ? { displayName } : {}), ...(maxConcurrentFetches ? { maxConcurrentFetches } : {}), ...(quickstartMinSec ? { quickstartMinSec } : {}),
    presentation: (provider) => ({ provider, logo: `/logo/${provider}`, accent: null }),
    logger: quiet(), clock, stallMs,
    schedule: (fn, ms) => scheduled.push({ fn, ms }),
  });
  return { useCase, jobs, source, load, stop, notify, scheduled, playing, advance: (ms) => { now += ms; } };
}

describe('ShareJobs', () => {
  it('makes ids the content source and routes accept', () => {
    expect(randomShareId()).toMatch(SHARE_JOB_ID);
  });

  it('only moves progress forward and below 1 until ready', () => {
    const jobs = new ShareJobs({ newId: () => 's000000000001' });
    const job = jobs.create({ provider: 'p', sourceId: 'x', target: 'tv' });
    jobs.progress(job.id, 0.5);
    jobs.progress(job.id, 0.3);
    jobs.progress(job.id, 5);
    expect(jobs.get(job.id).progress).toBe(0.99);
    jobs.ready(job.id, { media: MEDIA });
    expect(jobs.get(job.id)).toMatchObject({ state: 'ready', progress: 1, media: MEDIA });
  });
});

describe('PlaySharedVideo', () => {
  it('recognises links through its sources only', () => {
    const { useCase } = build();
    expect(useCase.matches('https://video.example/v/1')).toBe(true);
    expect(useCase.matches('https://other.example/')).toBe(false);
  });

  it('plays share:<job> on the target at once and reports real progress until ready', async () => {
    const { useCase, source, load } = build();
    const out = useCase.accept({ url: 'https://video.example/v/1', target: 'livingroom-tv', username: 'u' });
    expect(out).toEqual({ kind: 'video', provider: 'example', jobId: 's000000000001', target: 'livingroom-tv' });
    expect(load).toHaveBeenCalledWith('livingroom-tv', { play: 'share:s000000000001' }, { origin: { kind: 'share', device: 'phone' } });
    expect(source.fetch).toHaveBeenCalledWith('abc', expect.objectContaining({ name: 's000000000001' }));
    await flush();
    expect(await useCase.status(out.jobId)).toMatchObject({ state: 'downloading', progress: 0.6, provenance: { provider: 'example' } });
    source.release();
    await flush();
    expect(await useCase.status(out.jobId)).toMatchObject({ state: 'ready', progress: 1, title: 'A video', failed: null });
    expect(await useCase.media(out.jobId)).toBe(MEDIA);
  });

  it('streams the same video when it cannot be fetched', async () => {
    const source = fakeSource({ result: { kind: 'failed', error: 'ERROR: 403', reason: 'error' } });
    const { useCase, stop, notify } = build({ source });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv', username: 'u' });
    source.release();
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'streaming', progress: 1 });
    expect(await useCase.item(jobId)).toMatchObject({ state: 'streaming', streamContentId: 'stream:abc' });
    expect(await useCase.media(jobId)).toBeNull();
    expect(stop).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it('does not stream a video that is simply unavailable (private, removed)', async () => {
    const source = fakeSource({ result: { kind: 'failed', error: 'ERROR: Private video', reason: 'unavailable' } });
    const { useCase } = build({ source });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    source.release();
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'failed' });
    expect(source.streamContentId).not.toHaveBeenCalled();
  });

  it('with no stream either: fails, stops the screen after the hold, tells the sharer', async () => {
    const source = fakeSource({ result: { kind: 'failed', error: 'ERROR: unavailable', reason: 'error' }, stream: null });
    const { useCase, stop, notify, scheduled } = build({ source });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv', username: 'u' });
    source.release();
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'failed', failed: 'The video could not be fetched.' });
    expect(await useCase.item(jobId)).toBeNull();
    const stopper = scheduled.find((s) => s.ms === 8000);
    stopper.fn();
    await flush();
    expect(stop).toHaveBeenCalledWith('tv');
    expect(notify).toHaveBeenCalledWith('u', expect.objectContaining({ title: 'Share did not play' }));
  });

  it('gives up a fetch with no progress past the deadline, cancels it and streams instead', async () => {
    const { useCase, source, scheduled, advance } = build({ stallMs: 30_000 });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    await flush();
    advance(31_000);
    scheduled.find((s) => s.ms === 10_000).fn();
    expect(source.cancel).toHaveBeenCalledWith(jobId);
    expect(await useCase.status(jobId)).toMatchObject({ state: 'streaming' });
    // The cancelled fetch coming back later changes nothing.
    source.release();
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'streaming' });
  });

  it('on a screen that will not start: fails the job (the fetch is kept for a retarget), tells the sharer', async () => {
    const load = vi.fn(async () => ({ ok: false, failedStep: 'power', error: 'TV did not wake' }));
    const { useCase, source, stop, notify } = build({ load });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv', username: 'u' });
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'failed', failed: 'The screen did not start.' });
    expect(source.cancel).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('after a restart, adopts a job a source still holds', async () => {
    const source = fakeSource({ stored: { provider: 'example', title: 'Kept', duration: 9, media: MEDIA } });
    const { useCase } = build({ source });
    expect(await useCase.status('s0000000000aa')).toMatchObject({ state: 'ready', title: 'Kept', provenance: { provider: 'example' } });
    expect(await useCase.media('s0000000000aa')).toBe(MEDIA);
  });

  it('answers null for a job nobody holds', async () => {
    expect(await build().useCase.status('s999999999999')).toBeNull();
  });

  describe('preview', () => {
    const PREVIEW = { title: 'Early title', channel: 'A channel', thumbnail: 'https://img.example/t.jpg', durationSec: 212 };

    it('status carries the preview from accept, with the fetch already running', async () => {
      const source = fakeSource({ preview: PREVIEW });
      const { useCase } = build({ source });
      const { jobId } = useCase.accept({ url: 'https://video.example/v/1?si=x', target: 'tv' });
      expect(source.fetch).toHaveBeenCalled();
      await flush();
      expect(source.preview).toHaveBeenCalledWith('abc');
      expect(await useCase.status(jobId)).toMatchObject({ state: 'downloading', title: 'Early title', channel: 'A channel', thumbnail: PREVIEW.thumbnail, durationSec: 212 });
      expect(await useCase.item(jobId)).toMatchObject({ title: 'Early title', thumbnail: PREVIEW.thumbnail, duration: 212 });
    });

    it('stores the original source URL on the job for a retry', async () => {
      const { useCase, jobs } = build({ source: fakeSource({ preview: PREVIEW }) });
      const { jobId } = useCase.accept({ url: 'https://video.example/v/1?si=x', target: 'tv' });
      expect(jobs.get(jobId).sourceUrl).toBe('https://video.example/v/1?si=x');
    });

    it('the fetch service title wins when it arrives, and a null one keeps the preview', async () => {
      const source = fakeSource({ preview: PREVIEW });
      const { useCase } = build({ source });
      const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
      await flush();
      source.release();
      await flush();
      expect(await useCase.status(jobId)).toMatchObject({ state: 'ready', title: 'A video', durationSec: 30, thumbnail: PREVIEW.thumbnail });

      const s2 = fakeSource({ preview: PREVIEW, result: { kind: 'downloaded', title: null, duration: null, media: MEDIA } });
      const b2 = build({ source: s2 });
      const out = b2.useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
      await flush();
      s2.release();
      await flush();
      expect(await b2.useCase.status(out.jobId)).toMatchObject({ state: 'ready', title: 'Early title', durationSec: 212 });
    });

    it('a late preview never overwrites what the fetch already said', async () => {
      let resolve;
      const source = fakeSource({ preview: () => new Promise((r) => { resolve = r; }) });
      const { useCase } = build({ source });
      const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
      source.release();
      await flush();
      resolve(PREVIEW);
      await flush();
      expect(await useCase.status(jobId)).toMatchObject({ title: 'A video', durationSec: 30, channel: 'A channel' });
    });

    it('a failing or null preview leaves a working share', async () => {
      for (const preview of [null, async () => { throw new Error('boom'); }]) {
        const source = fakeSource({ preview });
        const { useCase } = build({ source });
        const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
        await flush();
        // No length known: it streams first (quickstart) while the fetch runs; the details stay empty.
        const early = await useCase.status(jobId);
        expect(early).toMatchObject({ title: null, thumbnail: null, channel: null, durationSec: null });
        expect(['downloading', 'streaming']).toContain(early.state);
        source.release();
        await flush();
        expect(await useCase.status(jobId)).toMatchObject({ title: 'A video', fileReady: true });
      }
    });

    it('a source without preview works as before', async () => {
      const { useCase } = build();
      const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
      await flush();
      expect(await useCase.status(jobId)).toMatchObject({ title: null, thumbnail: null });
    });

    it('preview(url): the handler\'s preview, never starting a fetch; null when not its link', async () => {
      const source = fakeSource({ preview: PREVIEW });
      const { useCase } = build({ source });
      expect(await useCase.preview('https://video.example/v/1')).toEqual({ kind: 'video', provider: 'example', ...PREVIEW });
      expect(await useCase.preview('https://other.example/')).toBeNull();
      expect(source.fetch).not.toHaveBeenCalled();
    });

    it('preview(url) of a link it takes but cannot describe is the bare provider with null fields', async () => {
      const { useCase } = build({ source: fakeSource({ preview: null }) });
      expect(await useCase.preview('https://video.example/v/1')).toEqual({ kind: 'video', provider: 'example', title: null, channel: null, thumbnail: null, durationSec: null });
    });
  });
});

describe('PlaySharedVideo: phone target, failure codes, retry', () => {
  it('a phone target wakes no screen; only the fetch runs', async () => {
    const { useCase, load, source } = build();
    const out = useCase.accept({ url: 'https://video.example/v/1', target: 'phone', username: 'u' });
    expect(out.target).toBe('phone');
    expect(load).not.toHaveBeenCalled();
    expect(source.fetch).toHaveBeenCalled();
    await flush();
    expect(await useCase.status(out.jobId)).toMatchObject({ target: 'phone', stage: 'fetch', failure: null });
  });

  it('a phone share that cannot be fetched fails without stopping any screen', async () => {
    const source = fakeSource({ result: { kind: 'failed', error: 'x', reason: 'error' }, stream: null });
    const { useCase, scheduled, stop } = build({ source });
    useCase.accept({ url: 'https://video.example/v/1', target: 'phone' });
    source.release();
    await flush();
    expect(scheduled.find((s) => s.ms === 8000)).toBeUndefined();
    expect(stop).not.toHaveBeenCalled();
  });

  it.each([
    ['unavailable', { kind: 'failed', error: 'Private video', reason: 'unavailable' }, 'unavailable', 'fetch'],
    ['a failed fetch with no stream', { kind: 'failed', error: 'boom', reason: 'error' }, 'fetch-failed', 'fetch'],
    ['too large', { kind: 'failed', error: 'big', reason: 'too_large' }, 'fetch-failed', 'fetch'],
  ])('failure code for %s', async (_n, result, code, stage) => {
    const source = fakeSource({ result, stream: null });
    const { useCase } = build({ source });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    source.release();
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'failed', failure: code, stage, target: 'tv' });
  });

  it('a fetch that throws is fetch-failed', async () => {
    const source = fakeSource({ stream: null });
    source.fetch = vi.fn(async () => { throw new Error('network'); });
    const { useCase } = build({ source });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ failure: 'fetch-failed', stage: 'fetch' });
  });

  it('a stalled fetch with no stream is fetch-failed', async () => {
    const source = fakeSource({ stream: null });
    const { useCase, scheduled, advance } = build({ source, stallMs: 30_000 });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    await flush();
    advance(31_000);
    scheduled.find((s) => s.ms === 10_000).fn();
    expect(await useCase.status(jobId)).toMatchObject({ failure: 'fetch-failed' });
  });

  it('a screen that will not start is screen-unreachable, stage screen', async () => {
    const load = vi.fn(async () => ({ ok: false, error: 'TV did not wake' }));
    const { useCase } = build({ load });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'failed', failure: 'screen-unreachable', stage: 'screen', failed: 'The screen did not start.' });
  });

  it('a job in play has no failure, and its stage is play once it can play', async () => {
    const { useCase, source } = build();
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    source.release();
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'ready', failure: null, stage: 'play', target: 'tv' });
  });

  it('an adopted job keeps working: no target, nothing failed', async () => {
    const source = fakeSource({ stored: { provider: 'example', title: 'Kept', duration: 9, media: MEDIA } });
    const { useCase } = build({ source });
    expect(await useCase.status('s0000000000aa')).toMatchObject({ state: 'ready', target: null, failure: null, stage: 'play' });
  });

  describe('retry', () => {
    it('another target while the fetch runs REUSES the fetch: same job, old screen stopped, new one loaded', async () => {
      const { useCase, source, load, stop } = build();
      const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
      await flush();
      const r = await useCase.retry(jobId, { target: 'office' });
      expect(r).toMatchObject({ ok: true, summary: { kind: 'video', provider: 'example', jobId, target: 'office', reused: true, previousJobId: jobId } });
      expect(source.fetch).toHaveBeenCalledTimes(1);
      await flush();
      expect(stop).toHaveBeenCalledWith('tv');
      expect(load).toHaveBeenLastCalledWith('office', { play: `share:${jobId}` }, expect.objectContaining({ origin: expect.objectContaining({ kind: 'share' }) }));
      expect((await useCase.status(jobId)).target).toBe('office');
    });

    it('the same target while it downloads does nothing more', async () => {
      const { useCase, source, load, stop } = build();
      const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
      await flush();
      await useCase.retry(jobId, {});
      expect(load).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();
      expect(source.fetch).toHaveBeenCalledTimes(1);
    });

    it('a finished job moved to the phone stops the screen and wakes nothing', async () => {
      const { useCase, source, load, stop } = build();
      const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
      source.release();
      await flush();
      const r = await useCase.retry(jobId, { target: 'phone' });
      expect(r.summary).toMatchObject({ jobId, target: 'phone', reused: true });
      expect(stop).toHaveBeenCalledWith('tv');
      expect(load).toHaveBeenCalledTimes(1);
    });

    it('a failed job is superseded by a new job from the stored URL (a new fetch)', async () => {
      const source = fakeSource({ result: { kind: 'failed', error: 'x', reason: 'unavailable' } });
      const { useCase } = build({ source });
      const { jobId } = useCase.accept({ url: 'https://video.example/v/1?si=1', target: 'tv', username: 'u' });
      source.release();
      await flush();
      const r = await useCase.retry(jobId, { target: 'office' });
      expect(r.ok).toBe(true);
      expect(r.summary).toMatchObject({ target: 'office', reused: false, previousJobId: jobId });
      expect(r.summary.jobId).not.toBe(jobId);
      expect(source.fetch).toHaveBeenCalledTimes(2);
      expect(await useCase.status(r.summary.jobId)).toMatchObject({ target: 'office', state: 'downloading' });
    });

    it('refuses a job older than 30 minutes, an unknown job, and a job with no target to use', async () => {
      const { useCase, advance } = build();
      const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
      expect(await useCase.retry('s999999999999', {})).toBeNull();
      advance(31 * 60_000);
      expect(await useCase.retry(jobId, {})).toEqual({ ok: false, reason: 'stale' });
      const adopted = build({ source: fakeSource({ stored: { provider: 'example', media: MEDIA } }) });
      expect(await adopted.useCase.retry('s0000000000aa', {})).toEqual({ ok: false, reason: 'no_target' });
    });
  });
});

describe('PlaySharedVideo: a slow or failed preview never holds a share', () => {
  it('accept returns at once and starts the fetch while preview never resolves', async () => {
    const source = fakeSource({ preview: () => new Promise(() => {}) });
    const { useCase, load } = build({ source });
    const out = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    expect(out.jobId).toMatch(/^s/);
    expect(source.fetch).toHaveBeenCalled();
    expect(load).toHaveBeenCalled();
    await flush();
    expect(await useCase.status(out.jobId)).toMatchObject({ state: 'downloading', title: null });
  });

  it('a source with a fallback still fills the job and the preview when every lookup failed', async () => {
    const source = fakeSource({ preview: null });
    source.fallbackThumbnail = (id) => `https://img.example/${id}.jpg`;
    const { useCase } = build({ source });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ thumbnail: 'https://img.example/abc.jpg', title: null });
    expect(await useCase.preview('https://video.example/v/1')).toEqual({ kind: 'video', provider: 'example', title: null, channel: null, thumbnail: 'https://img.example/abc.jpg', durationSec: null });
  });
});

describe('PlaySharedVideo: review fixes', () => {
  const URL1 = 'https://video.example/v/1';

  it('the status text is a fixed string per failure code, never the raw error', async () => {
    const cases = [
      [{ kind: 'failed', error: 'ERROR: host.internal 403', reason: 'unavailable' }, 'unavailable', "This video isn't available."],
      [{ kind: 'failed', error: 'ERROR: host.internal 403', reason: 'error' }, 'fetch-failed', 'The video could not be fetched.'],
    ];
    for (const [result, code, text] of cases) {
      const source = fakeSource({ result, stream: null });
      const { useCase } = build({ source });
      const { jobId } = useCase.accept({ url: URL1, target: 'tv' });
      source.release();
      await flush();
      const st = await useCase.status(jobId);
      expect(st).toMatchObject({ failure: code, failed: text });
      expect(JSON.stringify(st)).not.toContain('host.internal');
    }
  });

  describe('stopping a screen', () => {
    it('only when its session reports this share; never what it is showing instead', async () => {
      const current = vi.fn(async () => 'plex:something-else');
      const { useCase, stop } = build({ current });
      const { jobId } = useCase.accept({ url: URL1, target: 'tv' });
      await flush();
      await useCase.retry(jobId, { target: 'office' });
      await flush();
      expect(stop).not.toHaveBeenCalled();
    });

    it('the failure backstop stops a screen on the share, and leaves one on something else', async () => {
      for (const [shows, expected] of [['share:s000000000001', 1], ['plex:other', 0]]) {
        const source = fakeSource({ result: { kind: 'failed', error: 'x', reason: 'error' }, stream: null });
        const { useCase, stop, scheduled } = build({ source, current: async () => shows });
        useCase.accept({ url: URL1, target: 'tv' });
        source.release();
        await flush();
        scheduled.find((x) => x.ms === 8000).fn();
        await flush();
        expect(stop).toHaveBeenCalledTimes(expected);
      }
    });
  });

  describe('retarget races', () => {
    const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

    it('A to B to C with the first load failing late: the job and its fetch survive', async () => {
      const gates = [];
      const load = vi.fn(() => { const d = deferred(); gates.push(d); return d.promise; });
      const { useCase, source } = build({ load });
      const { jobId } = useCase.accept({ url: URL1, target: 'a' });   // load(a) in flight
      await useCase.retry(jobId, { target: 'b' });                    // load(b) in flight
      await useCase.retry(jobId, { target: 'c' });                    // load(c) in flight
      gates[1].resolve({ ok: false, error: 'b did not wake' });
      await flush();
      expect(await useCase.status(jobId)).toMatchObject({ state: 'downloading', target: 'c', failure: null });
      expect(source.cancel).not.toHaveBeenCalled();
      gates[2].resolve({ ok: true });
      await flush();
      expect((await useCase.status(jobId)).state).toBe('downloading');
    });

    it('A to B to C with the first load succeeding late: that screen is stopped', async () => {
      const gates = [];
      const load = vi.fn(() => { const d = deferred(); gates.push(d); return d.promise; });
      const { useCase, stop } = build({ load });
      const { jobId } = useCase.accept({ url: URL1, target: 'a' });
      await useCase.retry(jobId, { target: 'b' });
      await useCase.retry(jobId, { target: 'c' });
      stop.mockClear();
      gates[1].resolve({ ok: true });
      await flush();
      expect(stop).toHaveBeenCalledWith('b');
      expect(stop).not.toHaveBeenCalledWith('c');
    });

    it('two loads on the same target (a replay) do not stop it', async () => {
      const { useCase, stop, source } = build();
      const { jobId } = useCase.accept({ url: URL1, target: 'tv' });
      source.release();
      await flush();
      await useCase.retry(jobId, {});
      await flush();
      expect(stop).not.toHaveBeenCalled();
    });
  });

  describe('retry limits', () => {
    const failedJob = async (opts = {}) => {
      const source = fakeSource({ result: { kind: 'failed', error: 'x', reason: 'unavailable' } });
      const b = build({ source, ...opts });
      const { jobId } = b.useCase.accept({ url: URL1, target: 'tv', username: 'u' });
      source.release();
      await flush();
      return { ...b, jobId };
    };

    it('retrying a failed job twice yields ONE new job', async () => {
      const { useCase, source, jobId } = await failedJob();
      const first = await useCase.retry(jobId, { target: 'office' });
      const second = await useCase.retry(jobId, { target: 'office' });
      expect(second.summary.jobId).toBe(first.summary.jobId);
      expect(second.summary).toMatchObject({ reused: false, previousJobId: jobId });
      expect(source.fetch).toHaveBeenCalledTimes(2);
    });

    it('a job takes five retries, then a refusal', async () => {
      const source = fakeSource();
      let calls = 0;
      source.fetch = vi.fn(async () => (++calls === 1 ? { kind: 'failed', error: 'x', reason: 'unavailable' } : new Promise(() => {})));
      const { useCase } = build({ source });
      const first = useCase.accept({ url: URL1, target: 'tv' });
      await flush();
      const live = (await useCase.retry(first.jobId, {})).summary.jobId;
      for (let i = 0; i < 5; i += 1) expect((await useCase.retry(live, { target: i % 2 ? 'a' : 'b' })).ok).toBe(true);
      expect(await useCase.retry(live, { target: 'c' })).toEqual({ ok: false, reason: 'too_many' });
    });

    it('a person with too many live jobs cannot start another by retry', async () => {
      const source = fakeSource();
      let calls = 0;
      source.fetch = vi.fn(async () => (++calls <= 2 ? { kind: 'failed', error: 'x', reason: 'unavailable' } : new Promise(() => {})));
      const { useCase } = build({ source, maxLivePerUser: 1 });
      const one = useCase.accept({ url: URL1, target: 'tv', username: 'u' });
      const two = useCase.accept({ url: URL1, target: 'office', username: 'u' });
      await flush();
      expect((await useCase.retry(one.jobId, {})).ok).toBe(true);   // now one live job
      expect(await useCase.retry(two.jobId, {})).toEqual({ ok: false, reason: 'busy' });
    });

    it('carries who and which input the job came from, for the ledger', async () => {
      const source = fakeSource({ result: { kind: 'failed', error: 'x', reason: 'unavailable' } });
      const { useCase } = build({ source });
      const { jobId } = useCase.accept({ url: URL1, target: 'tv', username: 'u', inputId: 'in_1' });
      source.release();
      await flush();
      expect((await useCase.retry(jobId, {})).origin).toEqual({ username: 'u', inputId: 'in_1' });
    });
  });
});

describe('ShareJobs eviction', () => {
  it('evicts failed, then finished, then downloading jobs: never another person\'s live job first', () => {
    let n = 0;
    const jobs = new ShareJobs({ newId: () => `s${String(++n).padStart(12, '0')}` });
    const live = jobs.create({ provider: 'p', sourceId: 'x', target: 't', username: 'victim' });
    const done = jobs.create({ provider: 'p', sourceId: 'x', target: 't' });
    jobs.ready(done.id, { media: {} });
    const bad = jobs.create({ provider: 'p', sourceId: 'x', target: 't' });
    jobs.fail(bad.id, 'x');
    for (let i = 0; i < 28; i += 1) jobs.fail(jobs.create({ provider: 'p', sourceId: 'x', target: 't' }).id, 'x');
    expect(jobs.get(live.id)).not.toBeNull();
    expect(jobs.get(done.id)).not.toBeNull();
    expect(jobs.get(bad.id)).toBeNull();
  });
});

describe('PlaySharedVideo: a stream only an embed can give', () => {
  const failFetch = () => fakeSource({ result: { kind: 'failed', error: 'x', reason: 'error' } });

  it('the phone cannot play an embed: the job fails fetch-failed instead of streaming', async () => {
    const source = failFetch();
    const streamPlayable = vi.fn(async () => false);
    const { useCase } = build({ source, streamPlayable });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'phone' });
    source.release();
    await flush();
    expect(streamPlayable).toHaveBeenCalledWith('stream:abc');
    expect(await useCase.status(jobId)).toMatchObject({ state: 'failed', failure: 'fetch-failed', target: 'phone' });
    expect(await useCase.item(jobId)).toBeNull();
  });

  it('a screen keeps the embed: it streams as before', async () => {
    const source = failFetch();
    const streamPlayable = vi.fn(async () => false);
    const { useCase } = build({ source, streamPlayable });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    source.release();
    await flush();
    expect(streamPlayable).not.toHaveBeenCalled();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'streaming' });
  });

  it('the phone streams a stream it can play', async () => {
    const source = failFetch();
    const { useCase } = build({ source, streamPlayable: async () => true });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'phone' });
    source.release();
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'streaming' });
  });

  it('a check that throws counts as not playable', async () => {
    const source = failFetch();
    const { useCase } = build({ source, streamPlayable: async () => { throw new Error('catalog down'); } });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'phone' });
    source.release();
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'failed', failure: 'fetch-failed' });
  });
});

describe('PlaySharedVideo.thumbnail', () => {
  const PREVIEW = { title: 'T', channel: 'C', thumbnail: 'https://i.ytimg.com/vi/abc/hqdefault.jpg', durationSec: 5 };

  it('fetches the job\'s own thumbnail URL and nothing else, and caches it', async () => {
    const fetchImage = vi.fn(async () => ({ contentType: 'image/jpeg', body: Buffer.from('jpg') }));
    const { useCase } = build({ source: fakeSource({ preview: PREVIEW }), fetchImage });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    await flush();
    expect(await useCase.thumbnail(jobId)).toEqual({ contentType: 'image/jpeg', body: Buffer.from('jpg') });
    await useCase.thumbnail(jobId);
    expect(fetchImage).toHaveBeenCalledTimes(1);
    expect(fetchImage).toHaveBeenCalledWith(PREVIEW.thumbnail);
  });

  it('is null for an unknown job, a job with no thumbnail, and a failed fetch', async () => {
    const fetchImage = vi.fn(async () => null);
    const { useCase } = build({ source: fakeSource({ preview: PREVIEW }), fetchImage });
    expect(await useCase.thumbnail('s999999999999')).toBeNull();
    expect(await build({ fetchImage }).useCase.thumbnail('s000000000001')).toBeNull();
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    await flush();
    expect(await useCase.thumbnail(jobId)).toBeNull();
    // No fetcher wired: nothing is served.
    const bare = build({ source: fakeSource({ preview: PREVIEW }) });
    const j = bare.useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    await flush();
    expect(await bare.useCase.thumbnail(j.jobId)).toBeNull();
  });
});

describe('PlaySharedVideo: an embed never reaches the phone', () => {
  const failFetch = () => fakeSource({ result: { kind: 'failed', error: 'x', reason: 'error' } });
  const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

  it('a TV job streaming an embed: a retry to phone is refused, and nothing moves', async () => {
    const source = failFetch();
    const streamPlayable = vi.fn(async () => false);
    const { useCase, stop } = build({ source, streamPlayable });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    source.release();
    await flush();
    expect((await useCase.status(jobId)).state).toBe('streaming');
    expect(await useCase.retry(jobId, { target: 'phone' })).toEqual({ ok: false, reason: 'unplayable' });
    expect(streamPlayable).toHaveBeenCalledWith('stream:abc');
    expect((await useCase.status(jobId)).target).toBe('tv');
    expect(stop).not.toHaveBeenCalled();
    // The screen is still allowed to retry itself.
    expect((await useCase.retry(jobId, { target: 'office' })).ok).toBe(true);
  });

  it('a throwing check counts as not playable; a playable stream moves to the phone', async () => {
    for (const [check, expected] of [[async () => { throw new Error('down'); }, false], [async () => true, true]]) {
      const source = failFetch();
      const { useCase } = build({ source, streamPlayable: check });
      const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
      source.release();
      await flush();
      expect((await useCase.retry(jobId, { target: 'phone' })).ok).toBe(expected);
    }
  });

  it('exposes the job target to the item, so the content source can refuse an embed for a phone job', async () => {
    const source = failFetch();
    const { useCase } = build({ source, streamPlayable: async () => true });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'phone' });
    source.release();
    await flush();
    expect(await useCase.item(jobId)).toMatchObject({ state: 'streaming', target: 'phone' });
  });

  it('a retarget during the playable check is honoured: moved off the phone keeps the embed', async () => {
    const source = failFetch();
    const gate = deferred();
    const { useCase } = build({ source, streamPlayable: () => gate.promise });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'phone' });
    source.release();
    await flush();                                   // the check is pending
    await useCase.retry(jobId, { target: 'tv' });   // job state is still downloading: reuse, moves to the tv
    gate.resolve(false);
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'streaming', target: 'tv' });
  });

  it('a retarget TO the phone during the check is checked too', async () => {
    const source = failFetch();
    const gate = deferred();
    const checks = [];
    const { useCase } = build({ source, streamPlayable: (id) => { checks.push(id); return checks.length === 1 ? Promise.resolve(true) : Promise.resolve(false); } });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    // the screen target never asks; moving to the phone while the fetch result is in flight does
    await useCase.retry(jobId, { target: 'phone' });
    source.release();
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ target: 'phone' });
    expect(checks.length).toBeGreaterThanOrEqual(1);
  });
});

describe('PlaySharedVideo.thumbnail: failures and sharing', () => {
  const PREVIEW = { title: 'T', channel: 'C', thumbnail: 'https://i.ytimg.com/vi/abc/hqdefault.jpg', durationSec: 5 };

  it('a failed fetch is remembered about 60 s, then tried again', async () => {
    const fetchImage = vi.fn(async () => null);
    const b = build({ source: fakeSource({ preview: PREVIEW }), fetchImage });
    const { jobId } = b.useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    await flush();
    for (let i = 0; i < 5; i += 1) expect(await b.useCase.thumbnail(jobId)).toBeNull();
    expect(fetchImage).toHaveBeenCalledTimes(1);
    b.advance(61_000);
    await b.useCase.thumbnail(jobId);
    expect(fetchImage).toHaveBeenCalledTimes(2);
  });

  it('concurrent requests for one job share one fetch', async () => {
    let release;
    const fetchImage = vi.fn(() => new Promise((r) => { release = () => r({ contentType: 'image/jpeg', body: Buffer.from('x') }); }));
    const b = build({ source: fakeSource({ preview: PREVIEW }), fetchImage });
    const { jobId } = b.useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    await flush();
    const all = [b.useCase.thumbnail(jobId), b.useCase.thumbnail(jobId), b.useCase.thumbnail(jobId)];
    await flush();
    release();
    const results = await Promise.all(all);
    expect(fetchImage).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r?.contentType === 'image/jpeg')).toBe(true);
  });
});

describe('PlaySharedVideo: who started the load', () => {
  it('a share from a named person is a share origin carrying the name, never a routine', async () => {
    const { useCase, load } = build({ displayName: (u) => (u === 'user_1' ? 'Sam' : null) });
    useCase.accept({ url: 'https://video.example/v/1', target: 'tv', username: 'user_1' });
    expect(load).toHaveBeenCalledWith('tv', { play: expect.stringMatching(/^share:s/) }, { origin: { kind: 'share', device: 'phone', name: 'Sam' } });
  });

  it('with no name known it is still a share from a phone; a retarget load carries it too', async () => {
    const { useCase, load } = build({ displayName: () => { throw new Error('no profile'); } });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv', username: 'x' });
    await useCase.retry(jobId, { target: 'office' });
    expect(load).toHaveBeenLastCalledWith('office', { play: `share:${jobId}` }, { origin: { kind: 'share', device: 'phone' } });
  });
});

describe('PlaySharedVideo.thumbnail: a host the relay does not take', () => {
  it('serves the source\'s own still instead', async () => {
    const source = fakeSource({ preview: { title: 'T', thumbnail: 'https://pipedproxy.example.org/vi_webp/abc/max.webp?host=i.ytimg.com' } });
    source.fallbackThumbnail = (id) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
    const fetchImage = vi.fn(async (url) => (url.startsWith('https://i.ytimg.com/') ? { contentType: 'image/jpeg', body: Buffer.from('still') } : null));
    const { useCase } = build({ source, fetchImage });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    await flush();
    expect(await useCase.thumbnail(jobId)).toEqual({ contentType: 'image/jpeg', body: Buffer.from('still') });
    expect(fetchImage.mock.calls.map(([u]) => u)).toEqual([
      'https://pipedproxy.example.org/vi_webp/abc/max.webp?host=i.ytimg.com', 'https://i.ytimg.com/vi/abc/hqdefault.jpg',
    ]);
  });
});

/** A source whose every fetch is held until the test lets it go, with its own recognise of two videos. */
function gatedSource({ durations = {}, stream = null } = {}) {
  const calls = [];
  return {
    calls,
    preview: vi.fn(async (id) => (id in durations ? { title: id, durationSec: durations[id] } : null)),
    recognize: vi.fn((url) => {
      const m = /video\.example\/v\/(\w+)/.exec(url);
      return m ? { provider: 'example', sourceId: m[1] } : null;
    }),
    fetch: vi.fn((sourceId, { name }) => new Promise((resolve) => { calls.push({ sourceId, name, done: (r) => resolve(r ?? { kind: 'downloaded', title: sourceId, duration: 5, media: MEDIA }) }); })),
    stored: vi.fn(async () => null),
    cancel: vi.fn(async () => {}),
    streamContentId: vi.fn(() => stream),
  };
}

describe('PlaySharedVideo: concurrency and failover', () => {
  const V1 = 'https://video.example/v/one';
  const V2 = 'https://video.example/v/two';
  const V3 = 'https://video.example/v/three';

  it('the same video shared again to a screen still loading attaches to the running job', async () => {
    const source = gatedSource();
    const { useCase, load } = build({ source });
    const a = useCase.accept({ url: V1, target: 'tv', username: 'a' });
    const b = useCase.accept({ url: `${V1}?si=other`, target: 'tv', username: 'b' });
    expect(b).toMatchObject({ jobId: a.jobId, target: 'tv', attached: true });
    expect(source.fetch).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
    // Once it is playing, a third share still attaches (no restart); another screen does not.
    source.calls[0].done();
    await flush();
    expect(useCase.accept({ url: V1, target: 'tv' }).attached).toBe(true);
    expect(useCase.accept({ url: V1, target: 'office' }).attached).toBeUndefined();
  });

  it('a failed job is not attached to: the share starts afresh', async () => {
    const source = gatedSource();
    const { useCase } = build({ source });
    const a = useCase.accept({ url: V1, target: 'tv' });
    source.calls[0].done({ kind: 'failed', error: 'x', reason: 'unavailable' });
    await flush();
    expect(useCase.accept({ url: V1, target: 'tv' }).jobId).not.toBe(a.jobId);
  });

  it('a newer share to the same screen wins: the older loading job is superseded and its fetch cancelled', async () => {
    const source = gatedSource();
    const { useCase, notify, scheduled } = build({ source });
    const a = useCase.accept({ url: V1, target: 'tv', username: 'a' });
    const b = useCase.accept({ url: V2, target: 'tv', username: 'b' });
    expect(source.cancel).toHaveBeenCalledWith(a.jobId);
    expect(await useCase.status(a.jobId)).toMatchObject({ state: 'failed', failure: 'superseded', supersededBy: b.jobId, target: 'tv' });
    expect(await useCase.status(b.jobId)).toMatchObject({ state: 'downloading', failure: null, supersededBy: null });
    // Nothing tells the screen to stop (the newer share is loading there) and the sharer is not alerted twice.
    expect(scheduled.find((x) => x.ms === 8000)).toBeUndefined();
    expect(notify).not.toHaveBeenCalled();
    // The older fetch finishing late changes nothing.
    source.calls[0].done();
    await flush();
    expect((await useCase.status(a.jobId)).failure).toBe('superseded');
  });

  it('a job already playing is not superseded (the share takes over the screen, put-back covers it)', async () => {
    const source = gatedSource();
    const { useCase } = build({ source });
    const a = useCase.accept({ url: V1, target: 'tv' });
    source.calls[0].done();
    await flush();
    useCase.accept({ url: V2, target: 'tv' });
    expect((await useCase.status(a.jobId)).state).toBe('ready');
  });

  it('another screen or the phone is never superseded', async () => {
    const source = gatedSource();
    const { useCase } = build({ source });
    const a = useCase.accept({ url: V1, target: 'tv' });
    const p = useCase.accept({ url: V1, target: 'phone' });
    useCase.accept({ url: V2, target: 'office' });
    expect((await useCase.status(a.jobId)).state).toBe('downloading');
    expect((await useCase.status(p.jobId)).state).toBe('downloading');
  });

  it('at most two fetches at once; the rest wait and start as fetches end', async () => {
    const source = gatedSource();
    const { useCase } = build({ source, maxConcurrentFetches: 2 });
    const a = useCase.accept({ url: V1, target: 'a' });
    useCase.accept({ url: V2, target: 'b' });
    const c = useCase.accept({ url: V3, target: 'c' });
    expect(source.fetch).toHaveBeenCalledTimes(2);
    expect(await useCase.status(c.jobId)).toMatchObject({ state: 'downloading', queued: true });
    expect((await useCase.status(a.jobId)).queued).toBe(false);
    source.calls[0].done();
    await flush();
    expect(source.fetch).toHaveBeenCalledTimes(3);
    expect((await useCase.status(c.jobId)).queued).toBe(false);
  });

  it('a queued job is never stalled out while it waits', async () => {
    const source = gatedSource();
    const { useCase, scheduled, advance } = build({ source, maxConcurrentFetches: 1, stallMs: 30_000 });
    useCase.accept({ url: V1, target: 'a' });
    const q = useCase.accept({ url: V2, target: 'b' });
    advance(120_000);
    scheduled.filter((x) => x.ms === 10_000).forEach((x) => x.fn());
    expect((await useCase.status(q.jobId)).state).toBe('downloading');
  });

  it('per screen only the latest pending share is kept: earlier queued ones are dropped before they fetch', async () => {
    const source = gatedSource();
    const { useCase } = build({ source, maxConcurrentFetches: 1 });
    useCase.accept({ url: V1, target: 'a' });                    // running
    const b = useCase.accept({ url: V2, target: 'tv' });         // queued
    const c = useCase.accept({ url: V3, target: 'tv' });         // newer on the same screen
    expect(await useCase.status(b.jobId)).toMatchObject({ state: 'failed', failure: 'superseded', supersededBy: c.jobId });
    source.calls[0].done();
    await flush();
    expect(source.calls.map((x) => x.sourceId)).toEqual(['one', 'three']);
  });

  it('a screen that will not start keeps the fetch: a retarget plays at once, no second fetch', async () => {
    const source = gatedSource();
    const load = vi.fn(async (device) => (device === 'tv' ? { ok: false, error: 'did not wake' } : { ok: true }));
    const { useCase } = build({ source, load });
    const a = useCase.accept({ url: V1, target: 'tv' });
    await flush();
    expect(await useCase.status(a.jobId)).toMatchObject({ state: 'failed', failure: 'screen-unreachable' });
    expect(source.cancel).not.toHaveBeenCalled();
    source.calls[0].done();                                      // the fetch finishes while it is "failed"
    await flush();
    const r = await useCase.retry(a.jobId, { target: 'office' });
    expect(r).toMatchObject({ ok: true, summary: { jobId: a.jobId, target: 'office', reused: true } });
    expect(await useCase.status(a.jobId)).toMatchObject({ state: 'ready', target: 'office', failure: null, failed: null });
    expect(load).toHaveBeenLastCalledWith('office', { play: `share:${a.jobId}` }, expect.any(Object));
    expect(source.fetch).toHaveBeenCalledTimes(1);
    expect(await useCase.media(a.jobId)).toBe(MEDIA);
  });

  it('a screen failure with the fetch still running: the retarget picks the running fetch up', async () => {
    const source = gatedSource();
    const load = vi.fn(async (device) => (device === 'tv' ? { ok: false, error: 'x' } : { ok: true }));
    const { useCase } = build({ source, load });
    const a = useCase.accept({ url: V1, target: 'tv' });
    await flush();
    await useCase.retry(a.jobId, { target: 'office' });
    expect(await useCase.status(a.jobId)).toMatchObject({ state: 'downloading', target: 'office', failure: null });
    source.calls[0].done();
    await flush();
    expect((await useCase.status(a.jobId)).state).toBe('ready');
    expect(source.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('PlaySharedVideo: who shared, for the screen\'s acknowledgement', () => {
  it('the status carries the sharer\'s display name, or null', async () => {
    const named = build({ displayName: (u) => (u === 'user_1' ? 'Sam' : null) });
    const a = named.useCase.accept({ url: 'https://video.example/v/1', target: 'tv', username: 'user_1' });
    expect((await named.useCase.status(a.jobId)).sharedBy).toBe('Sam');
    const anon = build({ displayName: () => null });
    const b = anon.useCase.accept({ url: 'https://video.example/v/1', target: 'tv', username: 'x' });
    expect((await anon.useCase.status(b.jobId)).sharedBy).toBeNull();
    const none = build();
    const c = none.useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    expect((await none.useCase.status(c.jobId)).sharedBy).toBeNull();
  });
});

describe('PlaySharedVideo: pre-deploy review', () => {
  const V1 = 'https://video.example/v/one';
  const V2 = 'https://video.example/v/two';
  const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

  describe('a load superseded while it was in flight', () => {
    it('A\'s load failing late changes nothing: B (the newer share) is untouched', async () => {
      const source = gatedSource();
      const gates = [];
      const load = vi.fn(() => { const d = deferred(); gates.push(d); return d.promise; });
      const { useCase, stop } = build({ source, load });
      const a = useCase.accept({ url: V1, target: 'tv', username: 'a' });
      const b = useCase.accept({ url: V2, target: 'tv', username: 'b' });
      gates[0].resolve({ ok: false, error: 'woke too late' });
      await flush();
      expect(await useCase.status(a.jobId)).toMatchObject({ failure: 'superseded' });
      expect(await useCase.status(b.jobId)).toMatchObject({ state: 'downloading', failure: null });
      expect(stop).not.toHaveBeenCalled();
    });

    it('A\'s load succeeding late does not stop the screen B is about to own', async () => {
      const source = gatedSource();
      const gates = [];
      const load = vi.fn(() => { const d = deferred(); gates.push(d); return d.promise; });
      const { useCase, stop } = build({ source, load });
      useCase.accept({ url: V1, target: 'tv' });
      useCase.accept({ url: V2, target: 'tv' });
      gates[0].resolve({ ok: true });
      await flush();
      expect(stop).not.toHaveBeenCalled();
    });
  });

  describe('attaching to a running share', () => {
    it('a finished job on a screen that now plays something else is NOT attached to: a new job starts', async () => {
      const source = gatedSource();
      const { useCase, playing } = build({ source });
      const a = useCase.accept({ url: V1, target: 'tv' });
      source.calls[0].done();
      await flush();
      playing.tv = 'plex:something-else';
      const again = useCase.accept({ url: V1, target: 'tv' });
      expect(again.attached).toBeUndefined();
      expect(again.jobId).not.toBe(a.jobId);
    });

    it('a finished job the screen still plays is attached to; a loading job always is', async () => {
      const source = gatedSource();
      const { useCase } = build({ source });
      const a = useCase.accept({ url: V1, target: 'tv' });
      expect(useCase.accept({ url: V1, target: 'tv' })).toMatchObject({ attached: true, jobId: a.jobId });
      source.calls[0].done();
      await flush();
      expect(useCase.accept({ url: V1, target: 'tv' })).toMatchObject({ attached: true, jobId: a.jobId });
    });

    it('when what the screen plays cannot be read at once, only a loading job is attached to', async () => {
      const source = gatedSource();
      const { useCase } = build({ source, current: () => new Promise(() => {}) });
      const a = useCase.accept({ url: V1, target: 'tv' });
      source.calls[0].done();
      await flush();
      expect(useCase.accept({ url: V1, target: 'tv' }).jobId).not.toBe(a.jobId);
    });
  });

  describe('a fetch that outlives its job', () => {
    it('after a screen failure the stall watchdog still bounds the held fetch', async () => {
      const source = gatedSource();
      const load = vi.fn(async () => ({ ok: false, error: 'x' }));
      const { useCase, scheduled, advance } = build({ source, load, stallMs: 30_000 });
      const a = useCase.accept({ url: V1, target: 'tv' });
      await flush();
      expect((await useCase.status(a.jobId)).failure).toBe('screen-unreachable');
      advance(11 * 60_000);
      scheduled.filter((x) => x.ms === 10_000).forEach((x) => x.fn());
      expect(source.cancel).toHaveBeenCalledWith(a.jobId);
    });

    it('a held fetch inside the deadline is left running', async () => {
      const source = gatedSource();
      const load = vi.fn(async () => ({ ok: false, error: 'x' }));
      const { useCase, scheduled, advance } = build({ source, load, stallMs: 30_000 });
      useCase.accept({ url: V1, target: 'tv' });
      await flush();
      advance(60_000);
      scheduled.filter((x) => x.ms === 10_000).forEach((x) => x.fn());
      expect(source.cancel).not.toHaveBeenCalled();
    });

    it('a queued job that waits too long fails fetch-failed and leaves the queue', async () => {
      const source = gatedSource();
      const { useCase, scheduled, advance } = build({ source, maxConcurrentFetches: 1, stallMs: 30_000 });
      useCase.accept({ url: V1, target: 'a' });
      const q = useCase.accept({ url: V2, target: 'b' });
      advance(4 * 60_000);
      scheduled.filter((x) => x.ms === 10_000).forEach((x) => x.fn());
      expect(await useCase.status(q.jobId)).toMatchObject({ state: 'failed', failure: 'fetch-failed', queued: false });
      source.calls[0].done();
      await flush();
      expect(source.fetch).toHaveBeenCalledTimes(1);
    });

    it('a queued job inside the wait is kept', async () => {
      const source = gatedSource();
      const { useCase, scheduled, advance } = build({ source, maxConcurrentFetches: 1, stallMs: 600_000 });
      useCase.accept({ url: V1, target: 'a' });
      const q = useCase.accept({ url: V2, target: 'b' });
      advance(60_000);
      scheduled.filter((x) => x.ms === 200_000).forEach((x) => x.fn());
      expect((await useCase.status(q.jobId)).queued).toBe(true);
    });
  });

  describe('a screen on an older bundle that rejects origin kind share', () => {
    it('is retried once with a routine origin carrying a readable name, and plays', async () => {
      const load = vi.fn()
        .mockResolvedValueOnce({ ok: false, error: 'TV did not start', steps: { load: { ok: false, method: 'websocket', wsError: 'receiver rejected command: origin.kind: must be device|routine' } } })
        .mockResolvedValueOnce({ ok: true });
      const { useCase } = build({ load, displayName: () => 'Sam' });
      const { jobId } = useCase.accept({ url: V1, target: 'tv', username: 'u' });
      await flush();
      expect(load).toHaveBeenCalledTimes(2);
      expect(load.mock.calls[0][2]).toEqual({ origin: { kind: 'share', device: 'phone', name: 'Sam' } });
      expect(load.mock.calls[1][2]).toEqual({ origin: { kind: 'routine', name: "Sam's phone" } });
      expect((await useCase.status(jobId)).state).toBe('downloading');
    });

    it('a different failure is not retried, and the fallback is tried once only', async () => {
      const a = build({ load: vi.fn(async () => ({ ok: false, error: 'TV did not wake' })) });
      a.useCase.accept({ url: V1, target: 'tv' });
      await flush();
      expect(a.load).toHaveBeenCalledTimes(1);
      const b = build({ load: vi.fn(async () => ({ ok: false, error: 'TV did not start', steps: { load: { ok: false, method: 'websocket', wsError: 'receiver rejected command: origin.kind: must be device|routine' } } })) });
      const { jobId } = b.useCase.accept({ url: V1, target: 'tv' });
      await flush();
      expect(b.load).toHaveBeenCalledTimes(2);
      expect((await b.useCase.status(jobId)).failure).toBe('screen-unreachable');
    });

    it('with no name known the label is still readable', async () => {
      const load = vi.fn().mockResolvedValueOnce({ ok: false, error: 'TV did not start', steps: { load: { ok: false, method: 'websocket', wsError: 'receiver rejected command: origin.kind: must be device|routine' } } }).mockResolvedValueOnce({ ok: true });
      const { useCase } = build({ load });
      useCase.accept({ url: V1, target: 'tv' });
      await flush();
      expect(load.mock.calls[1][2]).toEqual({ origin: { kind: 'routine', name: 'A phone' } });
    });
  });

  describe('the origin retry only when it can matter', () => {
    const real = { ok: false, error: 'TV did not start', steps: { load: { ok: false, method: 'websocket', wsError: 'origin.kind: must be device|routine' } } };

    it('a load that played through the URL fallback (rejection recorded, ok true) is not retried', async () => {
      const load = vi.fn(async () => ({ ok: true, steps: { load: { ok: true, method: 'fkb-fallback', wsError: 'origin.kind: must be device|routine' } } }));
      const { useCase } = build({ load });
      const { jobId } = useCase.accept({ url: V1, target: 'tv' });
      await flush();
      expect(load).toHaveBeenCalledTimes(1);
      expect((await useCase.status(jobId)).state).toBe('downloading');
    });

    it('a job a newer share already superseded does not retry its load', async () => {
      const source = gatedSource();
      const gates = [];
      const load = vi.fn(() => { const d = deferred(); gates.push(d); return d.promise; });
      const { useCase } = build({ source, load });
      useCase.accept({ url: V1, target: 'tv' });
      useCase.accept({ url: V2, target: 'tv' });
      gates[0].resolve(real);
      await flush();
      expect(load).toHaveBeenCalledTimes(2);   // A once, B once: A's origin retry never ran
    });

    it('a job superseded DURING the retry load is not stopped (the newer share owns the screen)', async () => {
      const source = gatedSource();
      const gates = [];
      const load = vi.fn(() => { const d = deferred(); gates.push(d); return d.promise; });
      const { useCase, stop } = build({ source, load });
      useCase.accept({ url: V1, target: 'tv' });
      gates[0].resolve(real);                         // A's first load is rejected: the retry starts
      await flush();
      useCase.accept({ url: V2, target: 'tv' });      // a newer share arrives while A's retry load is in flight
      gates[1].resolve({ ok: true });
      await flush();
      expect(stop).not.toHaveBeenCalled();
    });
  });
});

describe('PlaySharedVideo: a link played from the household site', () => {
  it('names the device that asked, not a phone, on the screen and on a retarget', async () => {
    const { useCase, load } = build();
    const origin = { kind: 'device', id: 'browser:abc', name: 'Kitchen iPad' };
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv', origin });
    expect(load).toHaveBeenCalledWith('tv', { play: `share:${jobId}` }, { origin });
    await useCase.retry(jobId, { target: 'office' });
    expect(load).toHaveBeenLastCalledWith('office', { play: `share:${jobId}` }, { origin });
  });
});

describe('PlaySharedVideo: quickstart (a long video streams at once while the file downloads)', () => {
  const LONG = 'https://video.example/v/long';
  const SHORT = 'https://video.example/v/short';
  const OTHER = 'https://video.example/v/other';
  const src = (extra = {}) => gatedSource({ durations: { long: 6980, long2: 5000, short: 120, other: 90 }, stream: 'youtube:abc', ...extra });

  it('long: the job goes to streaming at once, quickstart, and the fetch keeps running', async () => {
    const source = src();
    const { useCase } = build({ source });
    const { jobId } = useCase.accept({ url: LONG, target: 'tv' });
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'streaming', quickstart: true, fileReady: false, failure: null });
    expect((await useCase.item(jobId))).toMatchObject({ state: 'streaming', streamContentId: 'youtube:abc', quickstart: true, fileReady: false });
    expect(source.fetch).toHaveBeenCalledTimes(1);
    expect(source.cancel).not.toHaveBeenCalled();
  });

  it('the file arriving is recorded and does NOT interrupt: still streaming, fileReady, media served', async () => {
    const source = src();
    const { useCase } = build({ source });
    const { jobId } = useCase.accept({ url: LONG, target: 'tv' });
    await flush();
    expect(await useCase.media(jobId)).toBeNull();
    source.calls[0].done();
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'streaming', quickstart: true, fileReady: true, progress: 1 });
    expect(await useCase.item(jobId)).toMatchObject({ fileReady: true });
    expect(await useCase.media(jobId)).toBe(MEDIA);
  });

  it('short: download first; unknown length: streams first (a timed-out lookup must not wait for the whole download)', async () => {
    const source = src();
    const { useCase } = build({ source });
    const s = useCase.accept({ url: SHORT, target: 'tv' });
    const unknown = useCase.accept({ url: 'https://video.example/v/mystery', target: 'office' });
    await flush();
    expect(await useCase.status(s.jobId)).toMatchObject({ state: 'downloading', quickstart: false });
    expect(await useCase.status(unknown.jobId)).toMatchObject({ state: 'streaming', quickstart: true });
  });

  it('the threshold is configurable', async () => {
    const source = src();
    const { useCase } = build({ source, quickstartMinSec: 60 });
    const a = useCase.accept({ url: SHORT, target: 'tv' });
    await flush();
    expect((await useCase.status(a.jobId)).quickstart).toBe(true);
  });

  it('no stream to start from, or one the phone cannot play: stays download-first', async () => {
    const none = build({ source: src({ stream: null }) });
    const a = none.useCase.accept({ url: LONG, target: 'tv' });
    await flush();
    expect((await none.useCase.status(a.jobId)).state).toBe('downloading');
    const phone = build({ source: src(), streamPlayable: async () => false });
    const b = phone.useCase.accept({ url: LONG, target: 'phone' });
    await flush();
    expect((await phone.useCase.status(b.jobId)).state).toBe('downloading');
    const phoneOk = build({ source: src(), streamPlayable: async () => true });
    const c = phoneOk.useCase.accept({ url: LONG, target: 'phone' });
    await flush();
    expect((await phoneOk.useCase.status(c.jobId)).quickstart).toBe(true);
  });

  it('before the file is ready a stream failure has the old ladder: the job still streams, a stalled background fetch only ends the fetch', async () => {
    const source = src();
    const { useCase, scheduled, advance } = build({ source, stallMs: 30_000 });
    const { jobId } = useCase.accept({ url: LONG, target: 'tv' });
    await flush();
    advance(31_000);
    scheduled.filter((x) => x.ms === 10_000).forEach((x) => x.fn());
    expect(source.cancel).toHaveBeenCalledWith(jobId);
    expect(await useCase.status(jobId)).toMatchObject({ state: 'streaming', fileReady: false, failure: null });
  });

  it('a failed background fetch changes nothing for the playing stream', async () => {
    const source = src();
    const { useCase, notify } = build({ source });
    const { jobId } = useCase.accept({ url: LONG, target: 'tv', username: 'u' });
    await flush();
    source.calls[0].done({ kind: 'failed', error: 'x', reason: 'error' });
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'streaming', fileReady: false });
    expect(notify).not.toHaveBeenCalled();
  });

  describe('slots: a long fetch never holds a short share back', () => {
    it('a short share starts at once beside a running quickstart fetch, even at the cap', async () => {
      const source = src();
      const { useCase } = build({ source, maxConcurrentFetches: 1 });
      useCase.accept({ url: LONG, target: 'tv' });
      await flush();                                     // long is quickstart now, its fetch holds the one slot
      const s = useCase.accept({ url: SHORT, target: 'office' });
      expect(source.fetch).toHaveBeenCalledTimes(2);
      expect((await useCase.status(s.jobId)).queued).toBe(false);
      const second = useCase.accept({ url: OTHER, target: 'kitchen' });
      expect((await useCase.status(second.jobId)).queued).toBe(true);   // only ONE extra slot
    });

    it('a waiting short share starts before a waiting quickstart fetch', async () => {
      const source = src();
      const { useCase } = build({ source, maxConcurrentFetches: 1 });
      useCase.accept({ url: SHORT, target: 'a' });                       // running, normal
      const q = useCase.accept({ url: 'https://video.example/v/long2', target: 'b' });   // queued, then quickstart
      await flush();
      expect((await useCase.status(q.jobId))).toMatchObject({ quickstart: true, queued: true });
      const s = useCase.accept({ url: OTHER, target: 'c' });             // queued behind it, but a short share
      source.calls[0].done();
      await flush();
      expect(source.calls.map((c) => c.sourceId)).toEqual(['short', 'other']);   // 'other' before 'long2'
      source.calls[1].done();
      await flush();
      expect(source.calls.map((c) => c.sourceId)).toEqual(['short', 'other', 'long2']);
      expect((await useCase.status(s.jobId)).state).toBe('ready');
    });
  });
});

describe('PlaySharedVideo thumbnails: the stills, 16:9 first', () => {
  it('the relay tries the stored thumbnail, then the source\'s stills in order', async () => {
    const source = fakeSource({ preview: { title: 'T', thumbnail: 'https://i.ytimg.com/vi/abc/maxresdefault.jpg' } });
    source.thumbnailCandidates = (id) => ['maxresdefault', 'sddefault', 'hqdefault'].map((n) => `https://i.ytimg.com/vi/${id}/${n}.jpg`);
    const fetchImage = vi.fn(async (url) => (url.endsWith('hqdefault.jpg') ? { contentType: 'image/jpeg', body: Buffer.from('hq') } : null));
    const { useCase } = build({ source, fetchImage });
    const { jobId } = useCase.accept({ url: 'https://video.example/v/1', target: 'tv' });
    await flush();
    expect((await useCase.thumbnail(jobId)).body.toString()).toBe('hq');
    expect(fetchImage.mock.calls.map(([u]) => u.split('/').pop())).toEqual(['maxresdefault.jpg', 'sddefault.jpg', 'hqdefault.jpg']);
  });
});

describe('PlaySharedVideo: quickstart review fixes', () => {
  const LONG = 'https://video.example/v/long';
  const LONG2 = 'https://video.example/v/long2';
  const src = (extra = {}) => gatedSource({ durations: { long: 6980, long2: 5000 }, stream: 'youtube:abc', ...extra });

  it('an embed (not a playable stream) is never a quickstart, on ANY target; the embed stays for the failover only', async () => {
    const source = src();
    const streamPlayable = vi.fn(async () => false);
    const { useCase } = build({ source, streamPlayable });
    const tv = useCase.accept({ url: LONG, target: 'tv' });
    await flush();
    expect(streamPlayable).toHaveBeenCalledWith('youtube:abc');
    expect(await useCase.status(tv.jobId)).toMatchObject({ state: 'downloading', quickstart: false });
    // The failover still streams the embed on a screen when the fetch fails.
    source.calls[0].done({ kind: 'failed', error: 'x', reason: 'error' });
    await flush();
    expect((await useCase.status(tv.jobId)).state).toBe('streaming');
  });

  describe('a length that is not known (the metadata lookup timed out)', () => {
    it('streams first at once rather than wait for the whole download (live 2026-11-28: a 40-minute video waited 62 s)', async () => {
      const source = src();
      source.preview = vi.fn(async () => null);
      const { useCase } = build({ source });
      const { jobId } = useCase.accept({ url: LONG, target: 'tv' });
      await flush();
      expect(await useCase.status(jobId)).toMatchObject({ state: 'streaming', quickstart: true });
    });

    it('keeps asking for the title and length while it streams, and stops once the job is over', async () => {
      const answers = [null, { title: 'The title', durationSec: 2400 }];
      const source = src();
      source.preview = vi.fn(async () => (answers.length ? answers.shift() : { title: 'The title', durationSec: 2400 }));
      const { useCase, scheduled } = build({ source });
      const { jobId } = useCase.accept({ url: LONG, target: 'tv' });
      await flush();
      expect((await useCase.status(jobId)).state).toBe('streaming');
      for (const r of scheduled.filter((x) => x.ms === 1500)) { r.fn(); await flush(); }
      expect((await useCase.status(jobId)).title).toBe('The title');
      source.calls[0].done();
      await flush();
      const before = source.preview.mock.calls.length;
      scheduled.filter((x) => x.ms === 5000).forEach((x) => x.fn());
      await flush();
      expect(source.preview.mock.calls.length).toBe(before);
    });

    it('a video KNOWN to be short still downloads first', async () => {
      const source = src();
      source.preview = vi.fn(async () => ({ title: 'Short', durationSec: 120 }));
      const { useCase } = build({ source });
      const { jobId } = useCase.accept({ url: LONG, target: 'tv' });
      await flush();
      expect(await useCase.status(jobId)).toMatchObject({ state: 'downloading', quickstart: false });
    });
  });

  describe('a newer share replaces a quickstart job still fetching', () => {
    it('the older job (streaming, file not ready) is superseded and its fetch cancelled', async () => {
      const source = src();
      const { useCase } = build({ source });
      const a = useCase.accept({ url: LONG, target: 'tv' });
      await flush();
      expect((await useCase.status(a.jobId)).quickstart).toBe(true);
      const b = useCase.accept({ url: LONG2, target: 'tv' });
      expect(source.cancel).toHaveBeenCalledWith(a.jobId);
      expect(await useCase.status(a.jobId)).toMatchObject({ state: 'failed', failure: 'superseded', supersededBy: b.jobId });
    });

    it('a quickstart job whose file is ready (or on another screen) is left alone', async () => {
      const source = src();
      const { useCase } = build({ source });
      const a = useCase.accept({ url: LONG, target: 'tv' });
      await flush();
      source.calls[0].done();
      await flush();
      useCase.accept({ url: LONG2, target: 'tv' });
      expect((await useCase.status(a.jobId)).state).toBe('streaming');
      const other = useCase.accept({ url: 'https://video.example/v/long3', target: 'office' });
      expect((await useCase.status(other.jobId)).state).not.toBe('failed');
    });

    it('the background fetch is cancelled when the screen has moved on to something else', async () => {
      const source = src();
      const { useCase, scheduled, playing } = build({ source, stallMs: 30_000 });
      const a = useCase.accept({ url: LONG, target: 'tv' });
      await flush();
      scheduled.filter((x) => x.ms === 10_000).forEach((x) => x.fn());
      expect(source.cancel).not.toHaveBeenCalled();                    // the screen still shows the share
      playing.tv = 'plex:something-else';
      scheduled.filter((x) => x.ms === 10_000).forEach((x) => x.fn());
      expect(source.cancel).toHaveBeenCalledWith(a.jobId);
    });

    it('a screen whose session cannot be read yet does not cancel the fetch', async () => {
      const source = src();
      const { useCase, scheduled } = build({ source, stallMs: 30_000, current: () => null });
      useCase.accept({ url: LONG, target: 'tv' });
      await flush();
      scheduled.filter((x) => x.ms === 10_000).forEach((x) => x.fn());
      expect(source.cancel).not.toHaveBeenCalled();
    });
  });

  it('retargeting a quickstart job whose file is ready to the phone skips the stream check', async () => {
    const source = src();
    const streamPlayable = vi.fn(async () => true);
    const { useCase } = build({ source, streamPlayable });
    const a = useCase.accept({ url: LONG, target: 'tv' });
    await flush();
    source.calls[0].done();
    await flush();
    streamPlayable.mockClear();
    streamPlayable.mockImplementation(async () => false);   // an embed now: would refuse
    expect((await useCase.retry(a.jobId, { target: 'phone' })).ok).toBe(true);
    expect(streamPlayable).not.toHaveBeenCalled();
  });
});

describe('PlaySharedVideo: the heights the screen compares before swapping to the file', () => {
  it('the status carries fileHeight (when the fetch says) and streamHeight (null when unknown)', async () => {
    const source = gatedSource({ durations: { long: 6980 }, stream: 'youtube:abc' });
    const { useCase } = build({ source });
    const a = useCase.accept({ url: 'https://video.example/v/long', target: 'tv' });
    await flush();
    expect(await useCase.status(a.jobId)).toMatchObject({ fileHeight: null, streamHeight: null });
    source.calls[0].done({ kind: 'downloaded', title: 'T', duration: 6980, media: MEDIA, height: 1080 });
    await flush();
    expect(await useCase.status(a.jobId)).toMatchObject({ fileReady: true, fileHeight: 1080, streamHeight: null });
  });
});

describe('PlaySharedVideo: the background fetch and the screen (review)', () => {
  const LONG = 'https://video.example/v/long';
  const src = () => gatedSource({ durations: { long: 6980 }, stream: 'youtube:abc' });
  const tick = (scheduled) => scheduled.filter((x) => x.ms === 10_000).forEach((x) => x.fn());

  it('a screen still waking (showing what was there before) never abandons the fetch; only after it was seen on the share', async () => {
    const source = src();
    let shown = 'plex:the-programme-before';
    const { useCase, scheduled } = build({ source, stallMs: 30_000, current: () => shown });
    useCase.accept({ url: LONG, target: 'tv' });
    await flush();
    tick(scheduled);                                         // still the old programme: not "moved on"
    expect(source.cancel).not.toHaveBeenCalled();
    expect((await useCase.status('s000000000001')).backgroundFetch).toBe('running');
  });

  it('seen on the share once, then something else: the fetch is cancelled and the job says so', async () => {
    const source = src();
    let shown = 'plex:before';
    const { useCase, scheduled } = build({ source, stallMs: 30_000, current: () => shown });
    const { jobId } = useCase.accept({ url: LONG, target: 'tv' });
    await flush();
    shown = `share:${jobId}`;
    tick(scheduled);                                         // seen playing the share
    expect(source.cancel).not.toHaveBeenCalled();
    shown = 'plex:something-else';
    scheduled.filter((x) => x.ms === 10_000 || x.ms === 15_000 || x.ms < 10_000).forEach((x) => x.fn());
    expect(source.cancel).toHaveBeenCalledWith(jobId);
    expect(await useCase.status(jobId)).toMatchObject({ state: 'streaming', quickstart: true, backgroundFetch: 'cancelled' });
  });

  it('backgroundFetch says running, ready, failed or cancelled; null when not a quickstart', async () => {
    const running = src();
    const a = build({ source: running });
    const j = a.useCase.accept({ url: LONG, target: 'tv' });
    await flush();
    expect((await a.useCase.status(j.jobId)).backgroundFetch).toBe('running');
    running.calls[0].done();
    await flush();
    expect((await a.useCase.status(j.jobId)).backgroundFetch).toBe('ready');

    const bad = src();
    const b = build({ source: bad });
    const k = b.useCase.accept({ url: LONG, target: 'tv' });
    await flush();
    bad.calls[0].done({ kind: 'failed', error: 'x', reason: 'error' });
    await flush();
    expect(await b.useCase.status(k.jobId)).toMatchObject({ state: 'streaming', backgroundFetch: 'failed' });

    const short = build({ source: gatedSource({ durations: { short: 60 } }) });
    const s = short.useCase.accept({ url: 'https://video.example/v/short', target: 'tv' });
    await flush();
    expect((await short.useCase.status(s.jobId)).backgroundFetch).toBeNull();
  });

  // The fetch follows the share, never the play state: the screens port reads only the current item
  // (`createShareScreens.current`: `{ contentId, share }` of `snapshot.currentItem`), so a paused screen is still
  // on the share. Requirement 4 of the share upgrade indicator spec.
  it('a screen paused on the share keeps the fetch running to the file', async () => {
    const source = src();
    let session = null;
    const current = () => {
      const item = session?.snapshot?.currentItem ?? null;
      return item?.contentId ? { contentId: item.contentId, share: item.share ?? null } : null;
    };
    const { useCase, scheduled } = build({ source, stallMs: 30_000, current });
    const { jobId } = useCase.accept({ url: LONG, target: 'tv' });
    await flush();
    const onShare = { contentId: 'youtube:abc', share: { jobId } };
    session = { snapshot: { state: 'playing', position: 300, currentItem: onShare } };
    tick(scheduled);                                         // seen playing the share
    session = { snapshot: { state: 'paused', position: 312.4, currentItem: onShare } };
    tick(scheduled);
    tick(scheduled);
    expect(source.cancel).not.toHaveBeenCalled();
    expect((await useCase.status(jobId)).backgroundFetch).toBe('running');
    source.calls[0].done({ kind: 'downloaded', title: 'T', duration: 6980, media: MEDIA, height: 1080 });
    await flush();
    expect(await useCase.status(jobId)).toMatchObject({ state: 'streaming', quickstart: true, fileReady: true, backgroundFetch: 'ready' });
  });

  it('a stalled background fetch ends as cancelled (the screen stops polling)', async () => {
    const source = src();
    const { useCase, scheduled, advance } = build({ source, stallMs: 30_000 });
    const { jobId } = useCase.accept({ url: LONG, target: 'tv' });
    await flush();
    advance(31_000);
    tick(scheduled);
    expect((await useCase.status(jobId)).backgroundFetch).toBe('cancelled');
  });
});
