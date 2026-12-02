/**
 * A DIRECT source turns a shared link into a content id with no fetch (a Libby audiobook on loan): the job is born
 * streaming that id, a screen is loaded with it (`queue=` for a container), and nothing downstream of a fetch (the
 * stall watchdog, the stream fallback, a retry's refetch) ever touches it. A made-up host, so nothing here depends
 * on one service.
 */
import { describe, it, expect, vi } from 'vitest';
import { PlaySharedMedia, SHARE_DIRECT_RESOLVE_MS, SHARE_STALL_MS } from './PlaySharedMedia.mjs';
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

function build({ source = directSource(), current = null } = {}) {
  let n = 0;
  let now = 1_000_000;
  const clock = () => now;
  const jobs = new ShareJobs({ clock, newId: () => `s${String(++n).padStart(12, '0')}` });
  const scheduled = [];
  const load = vi.fn(async () => ({ ok: true }));
  const stop = vi.fn(async () => {});
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  const useCase = new PlaySharedMedia({
    jobs, sources: [source], logger, clock,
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
  return { useCase, jobs, source, load, stop, logger, scheduled, runDue, advance: (ms) => { now += ms; } };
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
    expect(load).toHaveBeenCalledWith('livingroom-tv', { queue: 'libby:loan/1/2' }, { origin: { kind: 'share', device: 'phone' }, share: { jobId: out.jobId } });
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
    expect(load).toHaveBeenLastCalledWith('office-tv', { queue: 'libby:loan/1/2' }, expect.objectContaining({ share: { jobId } }));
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
    expect(load).toHaveBeenLastCalledWith('office-tv', { queue: 'libby:loan/1/2' }, expect.objectContaining({ share: { jobId: r.summary.jobId } }));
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
    expect(timer.ms).toBeLessThanOrEqual(SHARE_DIRECT_RESOLVE_MS);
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

  it('the same book shared again after the screen moved on plays again', async () => {
    const { useCase, load } = build();
    const first = await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    await flush();
    const second = await useCase.accept({ url: URL_, target: 'livingroom-tv' });
    await flush();
    expect(second.jobId).not.toBe(first.jobId);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
