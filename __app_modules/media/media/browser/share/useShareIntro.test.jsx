import React from 'react';
import { renderHook, render, screen, waitFor, cleanup, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const answers = [];
vi.mock('../../../../../frontend/src/lib/api.mjs', () => ({
  daylightApiResponse: vi.fn(async () => {
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next.throws) throw new Error('network down');
    return { ok: next.status === 200, status: next.status, headers: { get: (k) => (k.toLowerCase() === 'retry-after' ? (next.retryAfter ?? null) : null) }, json: async () => next.body };
  }),
}));

class FakeImage { set src(v) { this._src = v; setTimeout(() => this.onload?.(), 0); } get src() { return this._src; } }

const { useShareIntro, useShareFileSwap, shareJobIdOf, SHARE_FAILED_SHOW_MS, SHARE_FAILING_GIVE_UP_MS, resetPlaylistJobsForTests, resetShareCeremoniesForTests } = await import('./useShareIntro.jsx');
// Each test is a share of its own: the once-per-share ceremony starts fresh (useShareIntro.playlist.test.jsx covers it).
beforeEach(() => resetShareCeremoniesForTests());
const { getPlayerSessionRegistry, __resetPlayerSessionRegistryForTests } = await import('../../../../../__capabilities/playback/browser/sessions/playerSessionRegistry.js');
const { ShareAcknowledgement, sharedFromLabel, shareThumbnailUrl } = await import('./ShareAcknowledgement.jsx');
const { wasSwapped: wasSwappedForTest, shouldSwapToFile, dueForSwap, requestFileSwap, markStreamed, markSwapped, resetFileSwapsForTests, backgroundFetchOver } = await import('./shareFileSwap.js');
const { getActionBus, resetActionBus } = await import('../../../../../__capabilities/screen-host/browser/input.mjs');
const { resetShareFramesForTests } = await import('./upgradeFrameRules.js');
const job = (state, progress) => ({ status: 200, body: { id: 's000000000001', state, progress, provenance: { provider: 'example', logo: '/api/v1/provenance/logo/example', accent: null } } });

describe('useShareIntro', () => {
  beforeEach(() => { answers.length = 0; vi.stubGlobal('Image', FakeImage); });
  afterEach(() => vi.unstubAllGlobals());

  it('answers only for share ids', () => {
    expect(shareJobIdOf('share:s000000000001')).toBe('s000000000001');
    expect(shareJobIdOf('plex:123')).toBeNull();
    const { result } = renderHook(() => useShareIntro({ media: { assetId: 'plex:123' } }));
    expect(result.current).toBeNull();
  });

  it('holds the play request from the first render, until the job is ready', async () => {
    answers.push(job('downloading', 0.4), job('ready', 1));
    const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000001' } }));
    expect(result.current).toMatchObject({ holdRequest: true, startSec: 0 });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await waitFor(() => expect(result.current.holdRequest).toBe(false), { timeout: 3000 });
  });

  it('says what it is holding for: the job, its state and its progress (the screen publishes it)', async () => {
    answers.push(job('downloading', 0.4));
    const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000001' } }));
    expect(result.current.hold).toEqual({ kind: 'share', jobId: 's000000000001', state: 'pending', progress: 0 });
    await waitFor(() => expect(result.current.hold).toEqual({ kind: 'share', jobId: 's000000000001', state: 'downloading', progress: 0.4 }));
  });

  it('stays held on a failed job (the backend stops the screen)', async () => {
    answers.push(job('failed', 0.2));
    const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000001' } }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.holdRequest).toBe(true);
  });

  it('lets go for a streaming share (the last fallback)', async () => {
    answers.push(job('streaming', 1));
    const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000001' } }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.holdRequest).toBe(false);
  });

  it('abandons the play after showing a failed share', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      answers.push(job('failed', 0.2));
      const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000001' } }));
      await waitFor(() => expect(result.current.status).toBe('ready'));
      expect(result.current.abandon).toBe(false);
      await vi.advanceTimersByTimeAsync(SHARE_FAILED_SHOW_MS + 50);
      await waitFor(() => expect(result.current.abandon).toBe(true));
    } finally { vi.useRealTimers(); }
  });

  // With the request held, the resilience deadline no longer backstops a share
  // whose status route keeps failing: the intro bounds it itself.
  describe('a status route that keeps failing', () => {
    async function runUntilAbandon(answer) {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        answers.push(answer);
        const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000001' } }));
        await vi.advanceTimersByTimeAsync(SHARE_FAILING_GIVE_UP_MS - 2000);
        expect(result.current.hold.state).not.toBe('gone');
        expect(result.current.abandon).toBe(false);
        await vi.advanceTimersByTimeAsync(4000);
        await waitFor(() => expect(result.current.hold.state).toBe('gone'));
        // The failed scene shows, the request stays held, then the play is abandoned.
        expect(result.current.render('covering').props.failed).toBe(true);
        expect(result.current.holdRequest).toBe(true);
        await vi.advanceTimersByTimeAsync(SHARE_FAILED_SHOW_MS + 50);
        await waitFor(() => expect(result.current.abandon).toBe(true));
      } finally { vi.useRealTimers(); }
    }

    it('a persistent 503 gives up after the bound: gone, failed scene, abandon', async () => {
      expect(SHARE_FAILING_GIVE_UP_MS).toBe(60_000);
      await runUntilAbandon({ status: 503, body: null });
    });

    it('a poll that keeps throwing gives up the same way', async () => {
      await runUntilAbandon({ throws: true });
    });

    it('a failing spell that recovers (a backend restart) starts the bound over', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const fail = { status: 503, body: null };
        const polls = Math.ceil(50_000 / 700);
        for (let i = 0; i < polls; i += 1) answers.push(fail);
        answers.push(job('downloading', 0.5));
        for (let i = 0; i < polls; i += 1) answers.push(fail);
        answers.push(job('downloading', 0.6));
        const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000001' } }));
        await vi.advanceTimersByTimeAsync(100_000);
        expect(result.current.hold.state).not.toBe('gone');
        expect(result.current.abandon).toBe(false);
      } finally { vi.useRealTimers(); }
    });
  });
});

describe('the screen acknowledges what is loading', () => {
  const ID = 's000000000001';

  it('words who shared it: the name, or "a phone", never an id', () => {
    expect(sharedFromLabel('Sam')).toBe("Shared from Sam's phone");
    expect(sharedFromLabel('  ')).toBe('Shared from a phone');
    expect(sharedFromLabel(null)).toBe('Shared from a phone');
  });

  it('takes the top margin while the picture is inset, leaving the bottom margin to the HD mark', () => {
    const job = { title: 'A long title', channel: null, thumbnail: null, sharedBy: null, quickstart: true };
    const { rerender } = render(<ShareAcknowledgement jobId={ID} phase="linking" job={job} framed />);
    expect(screen.getByTestId('share-ack').classList.contains('share-ack--framed')).toBe(true);
    rerender(<ShareAcknowledgement jobId={ID} phase="linking" job={job} />);
    expect(screen.getByTestId('share-ack').classList.contains('share-ack--framed')).toBe(false);
  });

  it('shows the thumbnail through the backend relay, the title, the channel and the sharer', () => {
    render(<ShareAcknowledgement jobId={ID} phase="linking" job={{ title: 'A long title', channel: 'A channel', thumbnail: 'https://i.ytimg.com/x.jpg', sharedBy: 'Sam' }} />);
    expect(screen.getByText('A long title')).toBeTruthy();
    expect(screen.getByText('A channel')).toBeTruthy();
    expect(screen.getByText("Shared from Sam's phone")).toBeTruthy();
    const img = document.querySelector('.share-ack__thumb');
    expect(img.getAttribute('src')).toBe(shareThumbnailUrl(ID));
    expect(img.getAttribute('src')).not.toMatch(/ytimg|https?:/);
  });

  it('draws only what is known: no title yet is no title line, never "Shared video"; the title appears when it arrives', () => {
    const { rerender } = render(<ShareAcknowledgement jobId={ID} phase="linking" job={{ title: null, channel: null, thumbnail: null, sharedBy: null }} />);
    expect(document.querySelector('.share-ack__title')).toBeNull();
    expect(document.querySelector('.share-ack__thumb')).toBeNull();
    expect(screen.getByText('Shared from a phone')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Shared video/);
    rerender(<ShareAcknowledgement jobId={ID} phase="linking" job={{ title: 'Late title', channel: null, thumbnail: null, sharedBy: null }} />);
    expect(screen.getByText('Late title')).toBeTruthy();
  });

  it('draws nothing before the job is known, and fades out as the scene leaves', () => {
    const { container, rerender } = render(<ShareAcknowledgement jobId={ID} phase="linking" job={null} />);
    expect(container.firstChild).toBeNull();
    rerender(<ShareAcknowledgement jobId={ID} phase="docked" job={{ title: 'T' }} />);
    expect(document.querySelector('.share-ack--leaving')).toBeTruthy();
  });

  it('drops a thumbnail that fails to load, keeping the words', () => {
    render(<ShareAcknowledgement jobId={ID} phase="linking" job={{ title: 'T', thumbnail: 'https://i.ytimg.com/x.jpg' }} />);
    document.querySelector('.share-ack__thumb').dispatchEvent(new Event('error'));
    return waitFor(() => expect(document.querySelector('.share-ack__thumb')).toBeNull());
  });

  it('says "Starting…" for a quickstart share, and nothing of the kind for a normal one', () => {
    render(<ShareAcknowledgement jobId={ID} phase="linking" job={{ title: 'T', quickstart: true }} />);
    expect(screen.getByText('Starting…')).toBeTruthy();
    document.body.innerHTML = '';
    render(<ShareAcknowledgement jobId={ID} phase="linking" job={{ title: 'T', quickstart: false }} />);
    expect(screen.queryByText('Starting…')).toBeNull();
  });
});

describe('a quickstart share in the intro hook', () => {
  it('lets go at once (the stream plays) and its scene does not follow the background download', async () => {
    answers.length = 0;
    vi.stubGlobal('Image', FakeImage);
    answers.push({ status: 200, body: { id: 's000000000001', state: 'streaming', quickstart: true, progress: 0.02, provenance: { provider: 'example', logo: '/api/v1/provenance/logo/example', accent: null } } });
    const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000001' } }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.holdRequest).toBe(false);
    vi.unstubAllGlobals();
  });

  // The give-up bound (SHARE_FAILING_GIVE_UP_MS) is for a share still being
  // prepared. A quickstart already plays from the stream: a status route that
  // then keeps failing only ends the slow wait for the file, never "gone".
  it('a status route failing after the stream started does not make a playing share gone', async () => {
    cleanup(); // earlier hooks would keep polling
    const { daylightApiResponse } = await import('../../../../../frontend/src/lib/api.mjs');
    const streaming = { id: 's000000000003', state: 'streaming', quickstart: true, fileReady: false, backgroundFetch: 'running', progress: 0.02, provenance: { provider: 'example', logo: '/api/v1/provenance/logo/example', accent: null } };
    let polls = 0;
    // Its own answers: the first poll says streaming, every later one is a 503.
    daylightApiResponse.mockImplementation(async (path) => {
      if (!String(path).includes('s000000000003')) return { ok: false, status: 404, json: async () => null };
      polls += 1;
      return polls === 1 ? { ok: true, status: 200, json: async () => streaming } : { ok: false, status: 503, json: async () => null };
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.stubGlobal('Image', FakeImage);
      const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000003' } }));
      await waitFor(() => expect(result.current.holdRequest).toBe(false));
      await act(async () => { await vi.advanceTimersByTimeAsync(SHARE_FAILING_GIVE_UP_MS + 30_000); });
      expect(polls).toBeGreaterThan(2);
      expect(result.current.hold.state).toBe('streaming');
      expect(result.current.abandon).toBe(false);
    } finally {
      vi.useRealTimers(); vi.unstubAllGlobals();
      daylightApiResponse.mockReset();
      daylightApiResponse.mockImplementation(async () => {
        const next = answers.length > 1 ? answers.shift() : answers[0];
        if (next.throws) throw new Error('network down');
        return { ok: next.status === 200, status: next.status, json: async () => next.body };
      });
    }
  });
});

describe('swapping a quickstart stream to the file once it is there', () => {
  const ID = 's000000000001';
  const ready = { quickstart: true, fileReady: true, state: 'streaming' };
  beforeEach(() => { resetFileSwapsForTests(); resetShareFramesForTests(); resetActionBus(); });

  it('the rule: only a quickstart job whose file is ready, unless the stream is already as tall as the file', () => {
    expect(shouldSwapToFile(ready)).toBe(true);
    expect(shouldSwapToFile({ ...ready, fileReady: false })).toBe(false);
    expect(shouldSwapToFile({ ...ready, quickstart: false })).toBe(false);
    expect(shouldSwapToFile({ ...ready, streamHeight: 720, fileHeight: 1080 })).toBe(true);
    expect(shouldSwapToFile({ ...ready, streamHeight: 1080, fileHeight: 1080 })).toBe(false);
    expect(shouldSwapToFile({ ...ready, streamHeight: 1080, fileHeight: 720 })).toBe(false);
    expect(shouldSwapToFile(null)).toBe(false);
    // The job reports null heights when the fetcher does not know them (Number(null) is 0, not unknown).
    expect(shouldSwapToFile({ ...ready, streamHeight: null, fileHeight: null })).toBe(true);
    expect(shouldSwapToFile({ ...ready, streamHeight: null, fileHeight: 1080 })).toBe(true);
    expect(shouldSwapToFile({ ...ready, streamHeight: 0, fileHeight: 0 })).toBe(true);
  });

  it('is due for any quickstart job whose file is ready, once: what is mounted (the screen host) decides, not what the intro happened to observe', () => {
    expect(dueForSwap(ID, ready)).toBe(true);           // first seen already fileReady: the stream may well be what plays
    expect(dueForSwap(ID, { ...ready, fileReady: false })).toBe(false);
    markSwapped(ID);
    expect(dueForSwap(ID, ready)).toBe(false);
  });

  it('asks the screen host through the bus and returns its answer; no host is no swap and no retry', () => {
    getActionBus().subscribe('media:share-file-ready', (req) => { req.result = { swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position: 12, paused: false }; });
    expect(requestFileSwap(getActionBus(), ID)).toMatchObject({ swapped: true, toSrcKind: 'file' });
    resetActionBus();
    expect(requestFileSwap(getActionBus(), ID)).toEqual({ swapped: false, retry: false, reason: 'no-host' });
  });

  it('a background fetch that is over (ready, failed or cancelled) is terminal', () => {
    for (const s of ['ready', 'failed', 'cancelled']) expect(backgroundFetchOver({ backgroundFetch: s })).toBe(true);
    for (const s of ['running', null, undefined]) expect(backgroundFetchOver({ backgroundFetch: s })).toBe(false);
  });
});

describe('the intro and the swap, end to end in the hook', () => {
  const body = (extra) => ({ id: 's000000000001', state: 'streaming', quickstart: true, progress: 0.3, backgroundFetch: 'running', provenance: { provider: 'example', logo: '/api/v1/provenance/logo/example', accent: null }, ...extra });
  beforeEach(() => { answers.length = 0; resetFileSwapsForTests(); resetShareFramesForTests(); resetActionBus(); vi.stubGlobal('Image', FakeImage); });
  afterEach(() => vi.unstubAllGlobals());

  it('asks for exactly ONE swap, and the remounted intro draws no scene (only the frame growing back)', async () => {
    const swaps = [];
    getActionBus().subscribe('media:share-file-ready', (req) => { swaps.push(req.jobId); req.result = { swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position: 99, paused: true }; });
    answers.push({ status: 200, body: body({ fileReady: false }) }, { status: 200, body: body({ fileReady: true, backgroundFetch: 'ready', progress: 1 }) });
    const first = renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000001' } }));
    await waitFor(() => expect(first.result.current.status).toBe('ready'));
    await waitFor(() => expect(swaps).toEqual(['s000000000001']), { timeout: 6000 });
    // the swap remounts the Player and the intro with it: the new one draws nothing and asks for nothing
    first.unmount();
    answers.length = 0;
    answers.push({ status: 200, body: body({ fileReady: true, backgroundFetch: 'ready', progress: 1 }) });
    const second = renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000001' } }));
    // No scene, no hold: status 'none' (the gate goes off) and nothing in the intro layer; the frame it inherits stays inset.
    expect(second.result.current).toMatchObject({ status: 'none', holdRequest: false, abandon: false, frame: { inset: true, coversLoading: true } });
    expect(second.result.current.render('covering')).toBeNull();
    await new Promise((r) => setTimeout(r, 300));
    expect(swaps).toEqual(['s000000000001']);
  }, 12000);

  it('LIVE: the first status the intro sees is streaming + fileReady while the stream is what plays -> exactly one swap', async () => {
    const swaps = [];
    getActionBus().subscribe('media:share-file-ready', (req) => { swaps.push(req.jobId); req.result = { swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position: 61, paused: false }; });
    answers.push({ status: 200, body: body({ fileReady: true, backgroundFetch: 'ready', progress: 1 }) });
    renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000001' } }));
    await waitFor(() => expect(swaps).toEqual(['s000000000001']), { timeout: 4000 });
    await new Promise((r) => setTimeout(r, 300));
    expect(swaps).toEqual(['s000000000001']);
  });

  it('a job whose file already plays (the host says so) is asked once and not retried', async () => {
    let asked = 0;
    getActionBus().subscribe('media:share-file-ready', (req) => { asked += 1; req.result = { swapped: false, retry: false, reason: 'already-file' }; });
    answers.push({ status: 200, body: body({ fileReady: true, backgroundFetch: 'ready', progress: 1 }) });
    const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000001' } }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await new Promise((r) => setTimeout(r, 300));
    expect(asked).toBe(1);
  });

  it('stops asking once the background fetch has failed or been cancelled', async () => {
    const { daylightApiResponse } = await import('../../../../../frontend/src/lib/api.mjs');
    daylightApiResponse.mockClear();
    answers.push({ status: 200, body: body({ fileReady: false, backgroundFetch: 'failed' }) });
    const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000001' } }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await new Promise((r) => setTimeout(r, 400));
    expect(daylightApiResponse).toHaveBeenCalledTimes(1);
  });

  it('a swap the host refuses is retried, a bounded number of times', async () => {
    let asked = 0;
    getActionBus().subscribe('media:share-file-ready', (req) => { asked += 1; req.result = asked < 2 ? { swapped: false, retry: true, reason: 'seeking' } : { swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position: 5, paused: false }; });
    answers.push({ status: 200, body: body({ fileReady: false }) }, { status: 200, body: body({ fileReady: true, backgroundFetch: 'ready' }) });
    const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:s000000000001' } }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    await waitFor(() => expect(asked).toBe(2), { timeout: 8000 });
  }, 12000);
});

describe('a swap that ran out of tries is re-armed once, at the next play', () => {
  const ID = 's000000000001';
  const job = { quickstart: true, fileReady: true, state: 'streaming' };
  beforeEach(() => { resetFileSwapsForTests(); resetShareFramesForTests(); resetActionBus(); __resetPlayerSessionRegistryForTests(); markStreamed(ID); });

  function fakePlayer() {
    const subs = new Set();
    let state = 'seeking';
    return {
      getState: () => state, getPosition: () => 10,
      subscribe: (cb) => { subs.add(cb); return () => subs.delete(cb); },
      setState: (next) => { state = next; [...subs].forEach((cb) => cb()); },
      get subscribers() { return subs.size; },
    };
  }

  it('gives up after its tries, then asks again the next time the player plays, and no more than once per job', async () => {
    let asked = 0;
    let accept = false;
    getActionBus().subscribe('media:share-file-ready', (req) => { asked += 1; req.result = accept ? { swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position: 10, paused: false } : { swapped: false, retry: true, reason: 'seeking' }; });
    const player = fakePlayer();
    getPlayerSessionRegistry().registerPlayerSession({ player });
    renderHook(() => useShareFileSwap(ID, job, { retryMs: 5, maxTries: 3 }));
    await waitFor(() => expect(asked).toBe(3), { timeout: 2000 });
    await waitFor(() => expect(player.subscribers).toBe(1));
    expect(wasSwappedForTest(ID)).toBe(false);
    accept = true;
    player.setState('buffering');                       // not playing yet: still waiting
    expect(asked).toBe(3);
    player.setState('playing');
    await waitFor(() => expect(asked).toBe(4));
    expect(wasSwappedForTest(ID)).toBe(true);
  });

  it('one re-arm per job: a second exhaustion does not subscribe again', async () => {
    getActionBus().subscribe('media:share-file-ready', (req) => { req.result = { swapped: false, retry: true, reason: 'seeking' }; });
    const player = fakePlayer();
    getPlayerSessionRegistry().registerPlayerSession({ player });
    renderHook(() => useShareFileSwap(ID, job, { retryMs: 2, maxTries: 2 }));
    await waitFor(() => expect(player.subscribers).toBe(1), { timeout: 2000 });
    player.setState('playing');                         // re-armed: tries again, fails again
    await new Promise((r) => setTimeout(r, 100));
    expect(player.subscribers).toBe(0);                 // and does not subscribe a second time
  });
});

describe('an item of a shared playlist (a job created when the queue reaches it)', () => {
  beforeEach(() => { answers.length = 0; resetFileSwapsForTests(); resetShareFramesForTests(); vi.stubGlobal('Image', FakeImage); });
  afterEach(() => vi.unstubAllGlobals());

  it('asks the backend for the item\'s job, holds the request meanwhile, then follows that job like any share', async () => {
    const { daylightApiResponse } = await import('../../../../../frontend/src/lib/api.mjs');
    daylightApiResponse.mockClear();
    answers.push({ status: 200, body: { jobId: 's000000000001', index: 1, count: 3 } }, job('downloading', 0.2), job('ready', 1));
    const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:pl-0a1b2c3d:1' } }));
    expect(result.current).toMatchObject({ holdRequest: true });          // held from the first render, before any job exists
    await waitFor(() => expect(daylightApiResponse.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(daylightApiResponse.mock.calls[0][0]).toBe('/api/v1/share/playlists/pl-0a1b2c3d/items/1/job');
    expect(daylightApiResponse.mock.calls[0][1]).toMatchObject({ method: 'POST' });
    expect(daylightApiResponse.mock.calls[1][0]).toBe('/api/v1/share/jobs/s000000000001');
    await waitFor(() => expect(result.current).toBeNull(), { timeout: 4000 });   // a later item of the share, ready: it plays at once (no ceremony, no intro)
  }, 8000);

  it('an id that is not a share or a playlist item draws nothing', () => {
    const { result } = renderHook(() => useShareIntro({ media: { assetId: 'plex:9' } }));
    expect(result.current).toBeNull();
  });
});

describe('a playlist item whose job cannot be created', () => {
  const answerSeq = (...a) => { answers.length = 0; answers.push(...a); };
  beforeEach(() => { answers.length = 0; resetFileSwapsForTests(); resetShareFramesForTests(); resetPlaylistJobsForTests(); vi.stubGlobal('Image', FakeImage); });
  afterEach(() => vi.unstubAllGlobals());

  it('a 404 (the playlist is gone after a restart) shows ONE failed scene, then abandons the QUEUE (not item by item); later items do not ask again', async () => {
    const { daylightApiResponse } = await import('../../../../../frontend/src/lib/api.mjs');
    daylightApiResponse.mockClear();
    answerSeq({ status: 404, body: { state: 'gone' } });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const first = renderHook(() => useShareIntro({ media: { assetId: 'share:pl-0a1b2c3d:1' } }));
      expect(first.result.current).toMatchObject({ holdRequest: true, abandon: false });
      await waitFor(() => expect(first.result.current.status).toBe('none'));
      expect(first.result.current.abandon).toBe(false);                     // the scene is shown first
      await vi.advanceTimersByTimeAsync(SHARE_FAILED_SHOW_MS + 50);
      await waitFor(() => expect(first.result.current.abandon).toBe('queue'));
      const asked = daylightApiResponse.mock.calls.length;
      // an item of the same queue that still mounts: no new ask, and it too says "the queue", after the scene, never at once
      const second = renderHook(() => useShareIntro({ media: { assetId: 'share:pl-0a1b2c3d:2' } }));
      await waitFor(() => expect(second.result.current.status).toBe('none'));
      expect(second.result.current.abandon).toBe(false);
      await vi.advanceTimersByTimeAsync(SHARE_FAILED_SHOW_MS + 50);
      await waitFor(() => expect(second.result.current.abandon).toBe('queue'));
      expect(daylightApiResponse.mock.calls.length).toBe(asked);
    } finally { vi.useRealTimers(); }
  });

  it('giving up on ONE item (the job route keeps failing) advances past it, not the whole queue', async () => {
    answerSeq({ status: 503, body: {} });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:pl-0a1b2c3d:4' } }));
      await vi.advanceTimersByTimeAsync(SHARE_FAILING_GIVE_UP_MS + 10_000);
      await waitFor(() => expect(result.current.status).toBe('none'));
      await vi.advanceTimersByTimeAsync(SHARE_FAILED_SHOW_MS + 50);
      await waitFor(() => expect(result.current.abandon).toBe(true));
    } finally { vi.useRealTimers(); }
  });

  it('a 429 waits as long as Retry-After says WITHOUT spending the give-up time', async () => {
    const { daylightApiResponse } = await import('../../../../../frontend/src/lib/api.mjs');
    daylightApiResponse.mockClear();
    answerSeq({ status: 429, body: {}, retryAfter: '30' }, { status: 200, body: { jobId: 's000000000001', index: 1, count: 3 } }, job('ready', 1));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:pl-0a1b2c3d:1' } }));
      await vi.advanceTimersByTimeAsync(SHARE_FAILING_GIVE_UP_MS - 5_000);   // more than one 429 wait inside the give-up window
      expect(result.current.status).not.toBe('none');                        // not given up
      await vi.advanceTimersByTimeAsync(40_000);
      await waitFor(() => expect(daylightApiResponse.mock.calls.length).toBeGreaterThanOrEqual(2));
      await waitFor(() => expect(result.current).toBeNull());   // a later item of the share, ready: it plays at once (no ceremony, no intro)
    } finally { vi.useRealTimers(); }
  });

  it('a successful ask forgets remembered jobs outside {i, i+1} of that playlist (skipping back never flashes a superseded job)', async () => {
    answerSeq({ status: 200, body: { jobId: 's000000000001', index: 1, count: 9 } }, job('ready', 1),
      { status: 200, body: { jobId: 's000000000005', index: 5, count: 9 } }, job('ready', 1),
      { status: 200, body: { jobId: 's000000000001', index: 1, count: 9 } }, job('ready', 1));
    const one = renderHook(() => useShareIntro({ media: { assetId: 'share:pl-0a1b2c3d:1' } }));
    await waitFor(() => expect(one.result.current.status).toBe('ready'));
    one.unmount();
    const five = renderHook(() => useShareIntro({ media: { assetId: 'share:pl-0a1b2c3d:5' } }));
    await waitFor(() => expect(five.result.current.status).toBe('ready'));
    five.unmount();
    // back to item 1: its remembered job was dropped when item 5 resolved, so the hook asks again and holds
    const back = renderHook(() => useShareIntro({ media: { assetId: 'share:pl-0a1b2c3d:1' } }));
    expect(back.result.current.holdRequest).toBe(true);
  });
  it('any other failure is retried with a backoff, and the item plays when a retry succeeds', async () => {
    answerSeq({ status: 503, body: {} }, { status: 503, body: {} }, { status: 200, body: { jobId: 's000000000001', index: 1, count: 3 } }, job('ready', 1));
    const { result } = renderHook(() => useShareIntro({ media: { assetId: 'share:pl-0a1b2c3d:1' } }));
    expect(result.current.holdRequest).toBe(true);
    await waitFor(() => expect(result.current).toBeNull(), { timeout: 9000 });   // a later item of the share, ready: it plays at once (no ceremony, no intro)
  }, 20000);

  it('a job once resolved is remembered for the page: a remount knows it without a flash of the hold', async () => {
    answerSeq({ status: 200, body: { jobId: 's000000000001', index: 1, count: 3 } }, job('ready', 1));
    const first = renderHook(() => useShareIntro({ media: { assetId: 'share:pl-0a1b2c3d:1' } }));
    await waitFor(() => expect(first.result.current.status).toBe('ready'));
    first.unmount();
    answerSeq({ status: 200, body: { jobId: 's000000000001', index: 1, count: 3 } }, job('ready', 1));
    const again = renderHook(() => useShareIntro({ media: { assetId: 'share:pl-0a1b2c3d:1' } }));
    // seeded synchronously: the job id is known on the first render (no "creating the job" gap)
    expect(again.result.current).not.toBeNull();
  });
});

describe('the quickstart swap for a playlist item', () => {
  beforeEach(() => { resetFileSwapsForTests(); resetShareFramesForTests(); resetActionBus(); });
  it('asks the screen to swap the item by its QUEUE id (share:pl-…:i), which is what the screen shows', async () => {
    const asked = [];
    getActionBus().subscribe('media:share-file-ready', (req) => { asked.push([req.jobId, req.contentId]); req.result = { swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position: 3, paused: false }; });
    markStreamed('s000000000001');
    renderHook(() => useShareFileSwap('s000000000001', { quickstart: true, fileReady: true, state: 'streaming' }, { contentId: 'share:pl-0a1b2c3d:1' }));
    await waitFor(() => expect(asked).toEqual([['s000000000001', 'share:pl-0a1b2c3d:1']]));
  });
});

describe('a share under the video\'s own id (the item\'s share metadata, not a share: id)', () => {
  const answerSeq = (...a) => { answers.length = 0; answers.push(...a); };
  beforeEach(() => { answers.length = 0; resetFileSwapsForTests(); resetShareFramesForTests(); resetPlaylistJobsForTests(); resetActionBus(); vi.stubGlobal('Image', FakeImage); });
  afterEach(() => vi.unstubAllGlobals());
  const video = (share) => ({ media: { assetId: 'example:abc', share } });

  it('keys on currentItem.share.jobId: holds and follows that job', async () => {
    const { daylightApiResponse } = await import('../../../../../frontend/src/lib/api.mjs');
    daylightApiResponse.mockClear();
    answerSeq(job('downloading', 0.4), job('ready', 1));
    const { result } = renderHook(() => useShareIntro(video({ jobId: 's000000000001', playlist: null })));
    expect(result.current).toMatchObject({ holdRequest: true, hold: { kind: 'share', jobId: 's000000000001' } });
    expect(daylightApiResponse.mock.calls[0][0]).toBe('/api/v1/share/jobs/s000000000001');
    await waitFor(() => expect(result.current.holdRequest).toBe(false), { timeout: 3000 });
  });

  it('the same id with no share metadata (played from a menu) has no share intro', () => {
    const { result } = renderHook(() => useShareIntro(video(undefined)));
    expect(result.current).toBeNull();
  });

  it('a job the backend lost (a restart) lets go: no failed scene, no abandon, the id plays as itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      answerSeq({ status: 404, body: { state: 'gone' } });
      const { result } = renderHook(() => useShareIntro(video({ jobId: 's000000000001', playlist: null })));
      expect(result.current).toMatchObject({ holdRequest: true });
      await vi.advanceTimersByTimeAsync(7000);
      await waitFor(() => expect(result.current).toBeNull());
      await vi.advanceTimersByTimeAsync(SHARE_FAILED_SHOW_MS + 50);
      expect(result.current).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('a failed job (not fetchable, nothing to stream) still shows the failed scene and abandons', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      answerSeq(job('failed', 0.2));
      const { result } = renderHook(() => useShareIntro(video({ jobId: 's000000000001', playlist: null })));
      await waitFor(() => expect(result.current.status).toBe('ready'));
      await vi.advanceTimersByTimeAsync(SHARE_FAILED_SHOW_MS + 50);
      await waitFor(() => expect(result.current.abandon).toBe(true));
    } finally { vi.useRealTimers(); }
  });

  it('a playlist item asks its job just in time with the session\'s share (playlist id and index), then follows it', async () => {
    const { daylightApiResponse } = await import('../../../../../frontend/src/lib/api.mjs');
    daylightApiResponse.mockClear();
    answerSeq({ status: 200, body: { jobId: 's000000000001', index: 2, count: 3 } }, job('ready', 1));
    const { result } = renderHook(() => useShareIntro({ media: { assetId: 'example:v3', share: { jobId: null, playlist: { id: 'pl-0a1b2c3d', index: 2 } } } }));
    expect(result.current).toMatchObject({ holdRequest: true });
    await waitFor(() => expect(daylightApiResponse.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(daylightApiResponse.mock.calls[0][0]).toBe('/api/v1/share/playlists/pl-0a1b2c3d/items/2/job?contentId=example%3Av3');   // found by its video, the index a hint
    expect(daylightApiResponse.mock.calls[1][0]).toBe('/api/v1/share/jobs/s000000000001');
    await waitFor(() => expect(result.current).toBeNull(), { timeout: 4000 });   // a later item of the share, ready: it plays at once (no ceremony, no intro)
  });

  it('a playlist the backend lost (a restart): the item and the rest of the queue play as themselves, no abandon', async () => {
    const { daylightApiResponse } = await import('../../../../../frontend/src/lib/api.mjs');
    daylightApiResponse.mockClear();
    answerSeq({ status: 404, body: { state: 'gone' } });
    const first = renderHook(() => useShareIntro({ media: { assetId: 'example:v2', share: { jobId: null, playlist: { id: 'pl-0a1b2c3d', index: 1 } } } }));
    await waitFor(() => expect(first.result.current).toBeNull());
    const asked = daylightApiResponse.mock.calls.length;
    const next = renderHook(() => useShareIntro({ media: { assetId: 'example:v3', share: { jobId: null, playlist: { id: 'pl-0a1b2c3d', index: 2 } } } }));
    expect(next.result.current).toBeNull();                       // no hold: Next plays the next item at once
    expect(daylightApiResponse.mock.calls.length).toBe(asked);   // and does not ask again
  });

  it('the file swap asks with the job and the item\'s own id; the host matches it by currentItem.share', async () => {
    const asked = [];
    getActionBus().subscribe('media:share-file-ready', (req) => { asked.push([req.jobId, req.contentId]); req.result = { swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position: 3, paused: false }; });
    answerSeq({ status: 200, body: { id: 's000000000001', state: 'streaming', quickstart: true, fileReady: true, backgroundFetch: 'ready', progress: 1, provenance: { provider: 'example', logo: '/api/v1/provenance/logo/example', accent: null } } });
    renderHook(() => useShareIntro(video({ jobId: 's000000000001', playlist: null })));
    await waitFor(() => expect(asked).toEqual([['s000000000001', 'example:abc']]), { timeout: 4000 });
  });
});
