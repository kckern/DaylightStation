// The provisional frame of a quickstart share: inset with an "HD" mark and the fetch's progress while the stream
// stands in for the file, grown back to full-bleed at the swap; never for a share that has nothing coming.
// Also: a pause during the fetch neither pauses nor cancels it, and the swap lands paused at the same position.
import React from 'react';
import { renderHook, render, screen, waitFor, cleanup, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let respond = () => ({ status: 404, body: { state: 'gone' } });
vi.mock('../../../../../frontend/src/lib/api.mjs', () => ({
  daylightApiResponse: vi.fn(async (path, opts) => {
    const a = respond(String(path), opts);
    return { ok: a.status === 200, status: a.status, headers: { get: () => null }, json: async () => a.body };
  }),
}));
const events = [];
vi.mock('../../../../../frontend/src/lib/logging/singleton.js', () => {
  const log = (level) => (event, data) => events.push({ level, event, data });
  const child = { debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error'), sampled: log('sampled') };
  return { getChildLogger: () => child, default: () => child };
});
class FakeImage { set src(v) { this._src = v; setTimeout(() => this.onload?.(), 0); } get src() { return this._src; } }

const { useShareIntro, resetShareCeremoniesForTests, resetPlaylistJobsForTests, SHARE_QUICKSTART_POLL_MS } = await import('./useShareIntro.jsx');
const { resetFileSwapsForTests, wasSwapped } = await import('./shareFileSwap.js');
const { provisionalFrame, fetchProgress, resetShareFramesForTests, SHARE_FRAME_LANDED_NOTE_MS, noteFrameShown, noteLanded } = await import('./upgradeFrameRules.js');
const { getActionBus, resetActionBus } = await import('../../../../../__capabilities/screen-host/browser/input.mjs');
const { getPlayerSessionRegistry, __resetPlayerSessionRegistryForTests } = await import('../../../../../__capabilities/playback/browser/sessions/playerSessionRegistry.js');
const { swapShareToFile } = await import('../../../../../frontend/src/composition/screens/session/shareFileSwap.js');
const { daylightApiResponse } = await import('../../../../../frontend/src/lib/api.mjs');
const { ShareUpgradeMark } = await import('./ShareUpgradeFrame.jsx');

const ID = 's000000000001';
const provenance = { provider: 'example', logo: '/api/v1/provenance/logo/example', accent: null };
const quick = (extra = {}) => ({ id: ID, state: 'streaming', quickstart: true, fileReady: false, backgroundFetch: 'running', progress: 0.12, thumbnail: 'https://i.example/x.jpg', fileHeight: null, streamHeight: null, provenance, ...extra });
const media = { assetId: 'youtube:abcdefghijk', share: { jobId: ID, playlist: null } };
const named = (event) => events.filter((e) => e.event === event);

/** A screen player in the registry, with the element the frame reads (its height, whether a frame shows). */
function registerPlayer({ state = 'playing', el = {} } = {}) {
  const subs = new Set();
  const player = {
    state, el,
    getState: () => player.state, getPosition: () => 0,
    getMediaElement: () => player.el,
    subscribe: (cb) => { subs.add(cb); return () => subs.delete(cb); },
  };
  getPlayerSessionRegistry().registerPlayerSession({ player });
  return player;
}

beforeEach(() => {
  events.length = 0;
  daylightApiResponse.mockClear();
  resetShareCeremoniesForTests(); resetPlaylistJobsForTests(); resetFileSwapsForTests(); resetShareFramesForTests();
  resetActionBus(); __resetPlayerSessionRegistryForTests();
  vi.stubGlobal('Image', FakeImage);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('the rule: framed only while an upgrade is coming', () => {
  it('a quickstart streaming while its file is fetched is framed', () => {
    expect(provisionalFrame(ID, quick())).toEqual({ framed: true, reason: null });
  });

  it('nothing coming: not a quickstart, the file ready before the frame, a fetch that failed or was cancelled, a wait that ended', () => {
    expect(provisionalFrame(ID, quick({ quickstart: false }))).toEqual({ framed: false, reason: null });
    expect(provisionalFrame(ID, { ...quick(), state: 'ready' })).toEqual({ framed: false, reason: null });
    expect(provisionalFrame(ID, quick({ fileReady: true, backgroundFetch: 'ready' }))).toEqual({ framed: false, reason: 'file-ready' });
    expect(provisionalFrame(ID, quick({ backgroundFetch: 'failed' }))).toEqual({ framed: false, reason: 'fetch-failed' });
    expect(provisionalFrame(ID, quick({ backgroundFetch: 'cancelled' }))).toEqual({ framed: false, reason: 'fetch-cancelled' });
    expect(provisionalFrame(ID, quick(), { fileWaitEnded: true })).toEqual({ framed: false, reason: 'file-wait-ended' });
  });

  it('a stream already as tall as the file (the job says, or the playing element does, against the 1080 ceiling)', () => {
    expect(provisionalFrame(ID, quick({ streamHeight: 1080 })).reason).toBe('stream-as-tall-as-file');
    expect(provisionalFrame(ID, quick(), { streamHeight: 1080 }).reason).toBe('stream-as-tall-as-file');
    expect(provisionalFrame(ID, quick(), { streamHeight: 360 }).framed).toBe(true);
    expect(provisionalFrame(ID, quick({ fileHeight: 720 }), { streamHeight: 720 }).framed).toBe(false);
  });

  it('a frame already up stays while the swap is tried, and goes when the swap is not coming', () => {
    const ready = quick({ fileReady: true, backgroundFetch: 'ready', progress: 1 });
    expect(provisionalFrame(ID, ready, { shown: true, swapPending: true })).toEqual({ framed: true, reason: null });
    expect(provisionalFrame(ID, ready, { shown: true, swapPending: false })).toEqual({ framed: false, reason: 'swap-skipped' });
  });

  it('progress is a fraction when the fetch says, null (an indeterminate bar) before it does, 1 once the file is there', () => {
    expect(fetchProgress(quick({ progress: 0 }))).toBeNull();
    expect(fetchProgress(quick({ progress: 0.37 }))).toBe(0.37);
    expect(fetchProgress(quick({ fileReady: true }))).toBe(1);
    expect(fetchProgress(null)).toBeNull();
  });
});

describe('a long share on the screen', () => {
  it('is inset with the HD mark and a moving percent; the frame is logged once with the job and the item', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let progress = 0.12;
    respond = () => ({ status: 200, body: quick({ progress }) });
    const { result } = renderHook(() => useShareIntro({ media }));
    await waitFor(() => expect(result.current?.frame).toMatchObject({ inset: true, coversLoading: false, provisional: { progress: 0.12 } }));
    const { unmount } = render(<>{result.current.frame.backdrop}{result.current.frame.chrome}</>);
    expect(screen.getByText('HD')).toBeTruthy();
    expect(screen.getByTestId('share-upgrade-pct').textContent).toBe('12%');
    expect(screen.getByTestId('share-frame-backdrop').querySelector('img').getAttribute('src')).toBe(`/api/v1/share/jobs/${ID}/thumbnail`);
    unmount();
    progress = 0.41;
    await act(async () => { await vi.advanceTimersByTimeAsync(SHARE_QUICKSTART_POLL_MS + 50); });
    await waitFor(() => expect(result.current.frame.provisional.progress).toBe(0.41));
    expect(named('share-frame.shown')).toHaveLength(1);
    expect(named('share-frame.shown')[0].data).toMatchObject({ jobId: ID, contentId: 'youtube:abcdefghijk', progress: 0.12 });
  });

  it('a progress not known yet is an indeterminate bar, no percent', () => {
    render(<ShareUpgradeMark progress={null} />);
    expect(screen.getByRole('progressbar').className).toContain('share-upgrade__bar--indeterminate');
    expect(screen.queryByTestId('share-upgrade-pct')).toBeNull();
  });

  it('a short (download-first) share is never framed', async () => {
    let state = 'downloading';
    respond = () => ({ status: 200, body: { id: ID, state, quickstart: false, fileReady: false, backgroundFetch: null, progress: 0.5, provenance } });
    const { result } = renderHook(() => useShareIntro({ media }));
    await waitFor(() => expect(result.current?.hold?.state).toBe('downloading'));
    expect(result.current.frame).toBeNull();
    state = 'ready';
    await waitFor(() => expect(result.current?.holdRequest).toBe(false), { timeout: 3000 });
    expect(result.current.frame).toBeNull();
    expect(named('share-frame.shown')).toHaveLength(0);
  });

  it('a fetch that fails for good drops the frame (full-bleed on the stream) and shows no failure', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let backgroundFetch = 'running';
    respond = () => ({ status: 200, body: quick({ backgroundFetch }) });
    const { result } = renderHook(() => useShareIntro({ media }));
    await waitFor(() => expect(result.current?.frame?.inset).toBe(true));
    backgroundFetch = 'failed';
    await act(async () => { await vi.advanceTimersByTimeAsync(SHARE_QUICKSTART_POLL_MS + 50); });
    await waitFor(() => expect(result.current.frame).toBeNull());
    expect(result.current.abandon).toBe(false);
    expect(named('share-frame.cleared')[0].data).toMatchObject({ jobId: ID, reason: 'fetch-failed' });
  });

  it('a stream the element reports at 1080 lines is not framed', async () => {
    registerPlayer({ el: { videoHeight: 1080 } });
    respond = () => ({ status: 200, body: quick() });
    const { result } = renderHook(() => useShareIntro({ media }));
    await waitFor(() => expect(result.current?.status).toBe('ready'));
    expect(result.current.frame).toBeNull();
  });
});

describe('the seamless swap lands before the remount', () => {
  it('once the file is shown the frame is full-bleed with the note, and the note carries across the remount', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    respond = () => ({ status: 200, body: quick({ fileReady: true, backgroundFetch: 'ready', progress: 1, fileHeight: 1080 }) });
    noteFrameShown(ID, Date.now() - 60_000, { contentId: media.assetId, thumbnail: true });
    noteLanded(ID, Date.now(), { fileHeight: 1080, method: 'handoff' });
    const before = renderHook(() => useShareIntro({ media }));
    await waitFor(() => expect(before.result.current?.frame).toMatchObject({ inset: false, coversLoading: false, provisional: null }));
    render(<>{before.result.current.frame.chrome}</>);
    expect(screen.getByTestId('share-landed').textContent).toBe('1080p');
    before.unmount();
    expect(named('share-frame.cleared')).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    const after = renderHook(() => useShareIntro({ media }));   // the remount: no landing wait, the same note
    await waitFor(() => expect(after.result.current?.frame?.inset).toBe(false));
    expect(after.result.current.frame.coversLoading).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(SHARE_FRAME_LANDED_NOTE_MS); });
    await waitFor(() => expect(after.result.current?.frame ?? null).toBeNull());
  });
});

describe('the swap grows the frame back', () => {
  it('inset until the file shows its first frame (spinner held down), then full-bleed with the 1080p note, then nothing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const player = registerPlayer({ el: { videoHeight: 360, readyState: 4, isConnected: true, paused: false } });
    let fileReady = false;
    respond = () => ({ status: 200, body: fileReady ? quick({ fileReady: true, backgroundFetch: 'ready', progress: 1, fileHeight: 1080 }) : quick() });
    let asked = 0;
    getActionBus().subscribe('media:share-file-ready', (req) => { asked += 1; req.result = { swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position: 61, paused: false }; });
    const first = renderHook(() => useShareIntro({ media }));
    await waitFor(() => expect(first.result.current?.frame?.inset).toBe(true));
    fileReady = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(SHARE_QUICKSTART_POLL_MS + 50); });
    await waitFor(() => expect(asked).toBe(1));
    expect(wasSwapped(ID)).toBe(true);
    // Before the remount the stream's element (which has frames) is still the player's: that is not the landing.
    first.rerender();
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(first.result.current.frame).toMatchObject({ inset: true });
    expect(named('share-frame.landed')).toHaveLength(0);
    // The swap remounts the Player: the new mount has no element with a frame yet.
    first.unmount();
    player.el = { videoHeight: 0, readyState: 0, isConnected: true, paused: false };
    const second = renderHook(() => useShareIntro({ media }));
    expect(second.result.current).toMatchObject({ status: 'none', frame: { inset: true, coversLoading: true } });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(second.result.current.frame.inset).toBe(true);
    player.el = { videoHeight: 1080, readyState: 4, isConnected: true, paused: false };   // the file's first frame
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    await waitFor(() => expect(second.result.current.frame).toMatchObject({ inset: false, coversLoading: false }));
    render(<>{second.result.current.frame.chrome}</>);
    expect(screen.getByTestId('share-landed').textContent).toBe('1080p');
    const landed = named('share-frame.landed')[0].data;
    expect(landed).toMatchObject({ jobId: ID, timedOut: false, paused: false });
    expect(landed.swapMs).toBeGreaterThanOrEqual(400);
    expect(landed.shownMs).toBeGreaterThanOrEqual(landed.swapMs);
    await act(async () => { await vi.advanceTimersByTimeAsync(SHARE_FRAME_LANDED_NOTE_MS + 50); });
    await waitFor(() => expect(second.result.current).toBeNull());
    expect(named('share-frame.cleared')).toHaveLength(0);   // the swap is not a "cleared"
  });

  it('a file that never shows lets the frame go after its bound', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const player = registerPlayer({ el: { videoHeight: 360 } });
    let fileReady = false;
    respond = () => ({ status: 200, body: fileReady ? quick({ fileReady: true, backgroundFetch: 'ready', progress: 1 }) : quick() });
    getActionBus().subscribe('media:share-file-ready', (req) => { req.result = { swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position: 61, paused: false }; });
    const first = renderHook(() => useShareIntro({ media }));
    await waitFor(() => expect(first.result.current?.frame?.inset).toBe(true));
    fileReady = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(SHARE_QUICKSTART_POLL_MS + 50); });
    await waitFor(() => expect(wasSwapped(ID)).toBe(true));
    first.unmount();
    player.el = null;
    const second = renderHook(() => useShareIntro({ media }));
    await act(async () => { await vi.advanceTimersByTimeAsync(6200); });
    await waitFor(() => expect(second.result.current?.frame?.inset).toBe(false));
    expect(named('share-frame.landed')[0].data).toMatchObject({ timedOut: true });
    render(<>{second.result.current.frame.chrome}</>);
    expect(screen.getByTestId('share-landed').textContent).toBe('HD');   // the fetch said no height
  });
});

// Requirement 4: the fetch is the backend's and follows the share, not the play state. The screen only reads it
// (GET /share/jobs/<id>); a pause changes nothing it sends, and the swap keeps the viewer's pause and position.
describe('a pause during the fetch', () => {
  it('neither pauses nor cancels the fetch, and the swap lands paused at the same position', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    registerPlayer({ state: 'paused', el: { videoHeight: 360, paused: true } });
    let fileReady = false;
    respond = () => ({ status: 200, body: fileReady ? quick({ fileReady: true, backgroundFetch: 'ready', progress: 1 }) : quick() });
    // The screen host, over a session that is paused at 312.4 s on this share.
    const adopt = vi.fn(() => ({ ok: true }));
    const snapshot = { state: 'paused', position: 312.4, currentItem: { contentId: media.assetId, share: { jobId: ID } } };
    const source = { getSnapshot: () => snapshot, adopt };
    getActionBus().subscribe('media:share-file-ready', (req) => { req.result = swapShareToFile({ source, jobId: req.jobId, contentId: req.contentId, mountedSrc: 'https://stream.example/v.mp4' }); });

    const { result } = renderHook(() => useShareIntro({ media }));
    await waitFor(() => expect(result.current?.frame?.inset).toBe(true));
    const before = daylightApiResponse.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(SHARE_QUICKSTART_POLL_MS * 3 + 50); });
    // Still asking about the fetch while paused (the backend's fetch is not ours to pause), and only asking:
    expect(daylightApiResponse.mock.calls.length).toBeGreaterThanOrEqual(before + 3);
    for (const [path, opts] of daylightApiResponse.mock.calls) {
      expect(path).toBe(`/api/v1/share/jobs/${ID}`);
      expect(opts?.method ?? 'GET').toBe('GET');
    }
    expect(result.current.frame.inset).toBe(true);   // the pause does not end the frame either
    expect(adopt).not.toHaveBeenCalled();

    fileReady = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(SHARE_QUICKSTART_POLL_MS + 50); });
    await waitFor(() => expect(adopt).toHaveBeenCalledTimes(1));
    const [adopted, opts] = adopt.mock.calls[0];
    expect(adopted).toMatchObject({ state: 'paused', position: 312.4 });
    expect(opts).toMatchObject({ reason: 'share-file-ready', autoplay: false });
    expect(named('share-intro.file-swap')[0].data).toMatchObject({ jobId: ID, paused: true, position: 312.4 });
  });
});

describe('a shared playlist', () => {
  const PL = 'pl-0a1b2c3d';
  const item = (index) => ({ media: { assetId: `youtube:v${index}aaaaaaaa`, share: { jobId: null, playlist: { id: PL, index } } } });

  it('a later item that starts from the stream is framed (no scene); one fetched ahead starts full-bleed', async () => {
    respond = (path) => {
      if (path.startsWith(`/api/v1/share/playlists/${PL}/items/1/job`)) return { status: 200, body: { jobId: 's000000000011', index: 1, count: 3, unavailable: [] } };
      if (path.startsWith(`/api/v1/share/playlists/${PL}/items/2/job`)) return { status: 200, body: { jobId: 's000000000012', index: 2, count: 3, unavailable: [] } };
      if (path === '/api/v1/share/jobs/s000000000011') return { status: 200, body: quick({ id: 's000000000011' }) };
      if (path === '/api/v1/share/jobs/s000000000012') return { status: 200, body: { id: 's000000000012', state: 'ready', quickstart: false, fileReady: false, progress: 1, provenance } };
      return { status: 404, body: { state: 'gone' } };
    };
    const streamed = renderHook(() => useShareIntro(item(1)));
    await waitFor(() => expect(streamed.result.current?.frame?.inset).toBe(true));
    expect(streamed.result.current).toMatchObject({ status: 'none', holdRequest: false });
    expect(named('share-frame.shown')[0].data).toMatchObject({ jobId: 's000000000011', playlist: PL, index: 1 });
    streamed.unmount();
    expect(named('share-frame.cleared')[0].data).toMatchObject({ jobId: 's000000000011', reason: 'unmounted' });

    const fetched = renderHook(() => useShareIntro(item(2)));
    await waitFor(() => expect(daylightApiResponse.mock.calls.some(([p]) => p === '/api/v1/share/jobs/s000000000012')).toBe(true));
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(fetched.result.current).toBeNull();
  });
});
