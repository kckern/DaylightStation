/**
 * A DIRECT source turns a shared link into a content id with no fetch (a Libby audiobook on loan): the job is born
 * streaming that id, a screen is loaded with it (`queue=` for a container), and nothing downstream of a fetch (the
 * stall watchdog, the stream fallback, a retry's refetch) ever touches it. A made-up host, so nothing here depends
 * on one service.
 */
import { describe, it, expect, vi } from 'vitest';
import { PlaySharedMedia, SHARE_DIRECT_RESOLVE_MS, SHARE_DIRECT_PREVIEW_MS, SHARE_STALL_MS } from './PlaySharedMedia.mjs';
import { ShareJobs } from './ShareJobs.mjs';

const flush = async () => { for (let k = 0; k < 4; k += 1) await new Promise((r) => setTimeout(r, 0)); };
const URL_ = 'https://book.example/title/1';
const RESOLVED = { contentId: 'libby:loan/1/2', load: 'queue', mediaKind: 'audio', title: 'Book', channel: 'Author', thumbnail: 'https://img1.od-cdn.com/x.jpg', durationSec: 3600 };

function directSource(resolve = vi.fn(async () => ({ ...RESOLVED }))) {
  return {
    recognize: vi.fn((url) => (String(url).startsWith('https://book.example/') ? { provider: 'libby', sourceId: 't1' } : null)),
    label: 'Libby audiobook',
    imageHosts: [],
    resolve,
  };
}

/** A fetched video source beside the direct one: its fetch waits until told. */
function videoSource() {
  let release;
  const gate = new Promise((r) => { release = r; });
  return {
    release: () => release(),
    recognize: vi.fn((url) => (String(url).startsWith('https://video.example/') ? { provider: 'example', sourceId: 'v1' } : null)),
    contentIdFor: (id) => `example:${id}`,
    fetch: vi.fn(async () => { await gate; return { kind: 'downloaded', title: 'V', duration: 30, media: { size: 1 } }; }),
    preview: vi.fn(async () => ({ title: 'V', durationSec: 30 })),
    stored: vi.fn(async () => null),
    cancel: vi.fn(async () => {}),
    streamContentId: () => null,
  };
}

/** A promise settled from outside. */
function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function build({ source = directSource(), current = null, extra = [], notify = vi.fn(async () => {}) } = {}) {
  let n = 0;
  let now = 1_000_000;
  const clock = () => now;
  const jobs = new ShareJobs({ clock, newId: () => `s${String(++n).padStart(12, '0')}` });
  const scheduled = [];
  const load = vi.fn(async () => ({ ok: true }));
  const stop = vi.fn(async () => {});
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  const useCase = new PlaySharedMedia({
    jobs, sources: [source, ...extra], logger, clock, notify,
    screens: { load, stop, current: current || vi.fn(() => null) },
    presentation: (provider) => ({ provider, logo: `/logo/${provider}`, accent: null }),
    schedule: (fn, ms) => scheduled.push({ fn, ms }),
  });
  const runDue = async (ms) => {
    now += ms;
    const due = scheduled.splice(0).filter((s) => s.ms <= ms);
    for (const s of due) await s.fn();
    await flush();
  };
  return { useCase, jobs, source, load, stop, logger, scheduled, notify, runDue, advance: (ms) => { now += ms; } };
}

describe('PlaySharedMedia with a direct source', () => {
  it('creates the job already streaming its content id and loads the screen with queue=', async () => {
    const { useCase, jobs, load } = build();
    const out = await useCase.accept({ url: URL_, target: 'livingroom-tv', username: 'kc' });
    expect(out).toEqual({ kind: 'audio', provider: 'libby', jobId: 's000000000001', target: 'livingroom-tv', canonicalContentId: 'libby:loan/1/2', direct: true });
    expect(jobs.get(out.jobId)).toMatchObject({
      state: 'streaming', streamContentId: 'libby:loan/1/2', direct: true, load: 'queue', mediaKind: 'audio',
      title: 'Book', channel: 'Author', thumbnail: 'https://img1.od-cdn.com/x.jpg', duration: 3600, progress: 1,
    });
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    // clearRest: an awake screen gets the load as play-now, and only clearRest makes its Player queue the whole
    // container (without it a share with a jobId is taken for ONE shared video).
    // resume: a book plays from its playhead (each part keeps its own resume), where a shared video plays from 0.
    expect(load).toHaveBeenCalledWith('livingroom-tv', { queue: 'libby:loan/1/2', clearRest: true }, { origin: { kind: 'share', device: 'phone' }, share: { jobId: out.jobId, resume: true } });
  });

  it('wakes no screen for the phone', async () => {
    const { useCase, load } = build();
    const out = await useCase.accept({ url: URL_, target: 'phone', username: 'kc' });
    await flush();
    expect(out).toEqual({ kind: 'audio', provider: 'libby', jobId: 's000000000001', target: 'phone', canonicalContentId: 'libby:loan/1/2', direct: true });
    expect(load).not.toHaveBeenCalled();
  });

  it('a declined link makes no job', async () => {
    const { useCase, jobs, load, logger } = build({ source: directSource(vi.fn(async () => ({ declined: 'not-loaned' }))) });
    const out = await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    expect(out).toEqual({ declined: 'not-loaned', kind: 'audio', provider: 'libby' });
    expect(jobs.get('s000000000001')).toBeNull();
    expect(load).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith('share.media.declined', { provider: 'libby', reason: 'not-loaned' });
  });

  it('a resolve that throws is declined unavailable, logged with its URLs redacted', async () => {
    const { useCase, jobs, logger } = build({ source: directSource(vi.fn(async () => { throw new Error('GET https://api.example/loans?token=abc failed'); })) });
    const out = await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    expect(out).toEqual({ declined: 'unavailable', kind: 'audio', provider: 'libby' });
    expect(jobs.get('s000000000001')).toBeNull();
    const [event, data] = logger.warn.mock.calls.find(([e]) => e === 'share.media.declined');
    expect(event).toBe('share.media.declined');
    expect(data).toMatchObject({ provider: 'libby', reason: 'unavailable' });
    expect(data.error).toBe('GET https://api.example/<redacted> failed');
  });

  it('a resolve slower than SHARE_DIRECT_RESOLVE_MS is declined unavailable, and its signal aborted', async () => {
    expect(SHARE_DIRECT_RESOLVE_MS).toBe(8000);
    let signal = null;
    const resolve = vi.fn((_id, opts) => { signal = opts?.signal ?? null; return new Promise(() => {}); });
    const { useCase, scheduled } = build({ source: directSource(resolve) });
    const pending = useCase.accept({ url: URL_, target: 'livingroom-tv' });
    await flush();
    const timer = scheduled.find((s) => s.ms === SHARE_DIRECT_RESOLVE_MS);
    expect(timer).toBeTruthy();
    timer.fn();
    expect(await pending).toEqual({ declined: 'unavailable', kind: 'audio', provider: 'libby' });
    expect(signal?.aborted).toBe(true);
  });

  it('the stall watchdog never fails a direct job', async () => {
    const { useCase, jobs, runDue } = build();
    const { jobId } = await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    for (let k = 0; k < 5; k += 1) await runDue(SHARE_STALL_MS);
    expect(jobs.get(jobId).state).toBe('streaming');
  });

  it('a retry to another screen moves the job and loads queue= there, never fetching', async () => {
    const current = vi.fn((device) => (device === 'livingroom-tv' ? { contentId: 'libby:loan/1/2', share: { jobId: 's000000000001' } } : null));
    const { useCase, jobs, load, stop, source } = build({ current });
    const { jobId } = await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    await flush();
    const r = await useCase.retry(jobId, { target: 'office-tv' });
    await flush();
    expect(r).toMatchObject({ ok: true, summary: { jobId, target: 'office-tv', reused: true, kind: 'audio' } });
    expect(jobs.get(jobId).target).toBe('office-tv');
    expect(stop).toHaveBeenCalledWith('livingroom-tv');
    expect(load).toHaveBeenLastCalledWith('office-tv', { queue: 'libby:loan/1/2', clearRest: true }, expect.objectContaining({ share: { jobId, resume: true } }));
    expect(source.resolve).toHaveBeenCalledTimes(1);
    expect(source.fetch).toBeUndefined();
  });

  it('a retry of a direct job whose screen failed resolves again, with a new job', async () => {
    const { useCase, jobs, load } = build();
    load.mockResolvedValueOnce({ ok: false, error: 'no answer' });
    const { jobId } = await useCase.accept({ url: URL_, target: 'livingroom-tv', username: 'kc' });
    await flush();
    expect(jobs.get(jobId)).toMatchObject({ state: 'failed', failure: 'screen-unreachable' });
    const r = await useCase.retry(jobId, { target: 'office-tv' });
    await flush();
    expect(r).toMatchObject({ ok: true, summary: { kind: 'audio', direct: true, target: 'office-tv', reused: false, previousJobId: jobId } });
    expect(r.summary.jobId).not.toBe(jobId);
    expect(jobs.get(r.summary.jobId)).toMatchObject({ state: 'streaming', direct: true });
    expect(load).toHaveBeenLastCalledWith('office-tv', { queue: 'libby:loan/1/2', clearRest: true }, expect.objectContaining({ share: { jobId: r.summary.jobId, resume: true } }));
  });

  it('status reports it streaming, with its content id and no quickstart', async () => {
    const { useCase } = build();
    const { jobId } = await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    expect(await useCase.status(jobId)).toMatchObject({
      id: jobId, kind: 'audio', state: 'streaming', canonicalContentId: 'libby:loan/1/2', quickstart: false,
      title: 'Book', channel: 'Author', durationSec: 3600, progress: 1, stage: 'play', failed: null,
      provenance: { provider: 'libby', logo: '/logo/libby', accent: null },
    });
  });

  it('item says it is direct, how it loads and what kind of media it is', async () => {
    const { useCase } = build();
    const { jobId } = await useCase.accept({ url: URL_, target: 'phone' });
    expect(await useCase.item(jobId)).toMatchObject({ id: jobId, state: 'streaming', streamContentId: 'libby:loan/1/2', direct: true, load: 'queue', mediaKind: 'audio', provider: 'libby' });
  });

  it('preview describes the link from resolve', async () => {
    const { useCase } = build();
    expect(await useCase.preview(URL_)).toEqual({ kind: 'audio', provider: 'libby', title: 'Book', channel: 'Author', thumbnail: 'https://img1.od-cdn.com/x.jpg', durationSec: 3600 });
  });

  it('preview of a declined link says it is not castable, and why', async () => {
    const { useCase } = build({ source: directSource(vi.fn(async () => ({ declined: 'not-loaned' }))) });
    expect(await useCase.preview(URL_)).toEqual({ kind: 'audio', provider: 'libby', castable: false, reason: 'not-loaned' });
  });

  it('preview never throws: a failing resolve is unavailable', async () => {
    const { useCase } = build({ source: directSource(vi.fn(async () => { throw new Error('boom'); })) });
    expect(await useCase.preview(URL_)).toEqual({ kind: 'audio', provider: 'libby', castable: false, reason: 'unavailable' });
  });

  it('preview gives up after a short timeout', async () => {
    const { useCase, scheduled } = build({ source: directSource(vi.fn(() => new Promise(() => {}))) });
    const pending = useCase.preview(URL_);
    await flush();
    const timer = scheduled.at(-1);
    expect(SHARE_DIRECT_PREVIEW_MS).toBe(5000);
    expect(timer.ms).toBe(SHARE_DIRECT_PREVIEW_MS);
    timer.fn();
    expect(await pending).toEqual({ kind: 'audio', provider: 'libby', castable: false, reason: 'unavailable' });
  });

  it('the same book shared again to a screen still playing it attaches', async () => {
    const current = vi.fn(() => ({ contentId: 'libby:loan/1/2', share: { jobId: 's000000000001' } }));
    const { useCase, load } = build({ current });
    const first = await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    await flush();
    const second = await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    await flush();
    expect(second).toEqual({ kind: 'audio', provider: 'libby', jobId: first.jobId, target: 'livingroom-tv', canonicalContentId: 'libby:loan/1/2', direct: true, attached: true });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('attaching asks nothing of the source: the live job already knows its content id', async () => {
    const current = vi.fn(() => ({ contentId: 'libby:loan/1/2', share: { jobId: 's000000000001' } }));
    const { useCase, source } = build({ current });
    await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    await flush();
    source.resolve.mockImplementation(() => new Promise(() => {}));   // a second resolve would never answer
    const second = await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    expect(second).toMatchObject({ attached: true, canonicalContentId: 'libby:loan/1/2' });
    expect(source.resolve).toHaveBeenCalledTimes(1);
  });

  it('the same book shared again after the screen moved on plays again', async () => {
    const { useCase, load } = build();
    const first = await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    await flush();
    const second = await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    await flush();
    expect(second.jobId).not.toBe(first.jobId);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a slow resolve never takes the screen from a share made after it: its job ends superseded', async () => {
    const slow = deferred();
    const video = videoSource();
    const { useCase, jobs, load, logger } = build({ source: directSource(vi.fn(() => slow.promise)), extra: [video] });
    const pending = useCase.accept({ url: URL_, target: 'livingroom-tv' });
    await flush();
    const v = await useCase.accept({ url: 'https://video.example/watch', target: 'livingroom-tv' });
    await flush();
    slow.resolve({ ...RESOLVED });
    const out = await pending;
    await flush();
    expect(out).toMatchObject({ kind: 'audio', provider: 'libby', target: 'livingroom-tv', direct: true, superseded: true });
    expect(jobs.get(out.jobId)).toMatchObject({ state: 'failed', failure: 'superseded' });
    expect(load).toHaveBeenCalledTimes(1);
    expect(load.mock.calls[0][1]).toEqual({ play: 'example:v1' });
    expect(jobs.get(v.jobId).state).toBe('downloading');   // the newer share is left alone
    expect(logger.info).toHaveBeenCalledWith('share.media.superseded', expect.objectContaining({ jobId: out.jobId, target: 'livingroom-tv' }));
  });

  it('a slow resolve for the phone is not superseded by a screen share', async () => {
    const slow = deferred();
    const { useCase, jobs } = build({ source: directSource(vi.fn(() => slow.promise)), extra: [videoSource()] });
    const pending = useCase.accept({ url: URL_, target: 'phone' });
    await flush();
    await useCase.accept({ url: 'https://video.example/watch', target: 'livingroom-tv' });
    slow.resolve({ ...RESOLVED });
    const out = await pending;
    expect(out.superseded).toBeUndefined();
    expect(jobs.get(out.jobId).state).toBe('streaming');
  });

  it('the deadline of a resolve that already answered aborts nothing', async () => {
    let signal = null;
    const resolve = vi.fn(async (_id, opts) => { signal = opts.signal; return { ...RESOLVED }; });
    const { useCase, scheduled } = build({ source: directSource(resolve) });
    await useCase.accept({ url: URL_, target: 'phone' });
    scheduled.filter((t) => t.ms === SHARE_DIRECT_RESOLVE_MS).forEach((t) => t.fn());
    expect(signal.aborted).toBe(false);
  });

  it('a screen that will not start tells the sharer about the audiobook, not a video', async () => {
    const { useCase, load, notify } = build();
    load.mockResolvedValueOnce({ ok: false, error: 'no answer' });
    await useCase.accept({ url: URL_, target: 'livingroom-tv', username: 'kc' });
    await flush();
    expect(notify).toHaveBeenCalledWith('kc', { title: 'Share did not play', body: 'The screen did not start, so the shared audiobook was not played.' });
  });

  it('the share.video.* lines a direct job emits say direct: true', async () => {
    const { useCase, logger } = build();
    const { jobId } = await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    await flush();
    expect(logger.info).toHaveBeenCalledWith('share.video.screen-loaded', { jobId, target: 'livingroom-tv', direct: true });
  });

  it('a retry of a failed direct job that is now declined says why, and is not counted', async () => {
    const { useCase, jobs, load, source } = build();
    load.mockResolvedValueOnce({ ok: false, error: 'no answer' });
    const { jobId } = await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    await flush();
    source.resolve.mockResolvedValueOnce({ declined: 'not-loaned' });
    expect(await useCase.retry(jobId, { target: 'office-tv' })).toEqual({ ok: false, reason: 'declined', declined: 'not-loaned' });
    expect(jobs.get(jobId).retries).toBe(0);
  });

  it('a declined answer may name its media kind', async () => {
    const { useCase } = build({ source: directSource(vi.fn(async () => ({ declined: 'unavailable', mediaKind: 'video' }))) });
    expect(await useCase.accept({ url: URL_, target: 'livingroom-tv' })).toEqual({ declined: 'unavailable', kind: 'video', provider: 'libby' });
    expect(await useCase.preview(URL_)).toEqual({ kind: 'video', provider: 'libby', castable: false, reason: 'unavailable' });
  });

  it('a video beside a direct source still fetches and plays its own id', async () => {
    const video = videoSource();
    const { useCase, jobs, load, source } = build({ extra: [video] });
    const out = useCase.accept({ url: 'https://video.example/watch', target: 'livingroom-tv' });
    expect(out).not.toBeInstanceOf(Promise);   // a video share still answers at once
    expect(out).toEqual({ kind: 'video', provider: 'example', jobId: 's000000000001', target: 'livingroom-tv', canonicalContentId: 'example:v1' });
    await flush();
    expect(video.fetch).toHaveBeenCalledTimes(1);
    expect(source.resolve).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledWith('livingroom-tv', { play: 'example:v1' }, expect.objectContaining({ share: { jobId: out.jobId } }));
    video.release();
    await flush();
    expect(jobs.get(out.jobId).state).toBe('ready');
  });
});
