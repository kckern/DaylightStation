// A shared playlist on the screen: the connecting ceremony plays ONCE per share (its first item); later items play
// at once when ready, or hold quietly (their own still and title, "Loading…", no service logo); an item the service
// refused is skipped with no scene; the next item is warmed before the current one ends.
import React from 'react';
import { renderHook, render, screen, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const answers = new Map();   // url prefix -> answer
vi.mock('../../../../../frontend/src/lib/api.mjs', () => ({
  daylightApiResponse: vi.fn(async (url) => {
    const key = [...answers.keys()].find((k) => url.startsWith(k));
    const a = key ? answers.get(key) : { status: 404, body: { state: 'gone' } };
    return { ok: a.status === 200, status: a.status, headers: { get: () => null }, json: async () => a.body };
  }),
}));
class FakeImage { set src(v) { this._src = v; setTimeout(() => this.onload?.(), 0); } get src() { return this._src; } }

const { useShareIntro, resetPlaylistJobsForTests, resetShareCeremoniesForTests, SHARE_PLAYLIST_FAILED_SHOW_MS } = await import('./useShareIntro.jsx');
const { resetFileSwapsForTests } = await import('./shareFileSwap.js');
const { daylightApiResponse } = await import('../../../../../frontend/src/lib/api.mjs');

const PL = 'pl-0a1b2c3d';
const provenance = { provider: 'example', logo: '/api/v1/provenance/logo/example', accent: null };
const job = (id, state, extra = {}) => ({ status: 200, body: { id, state, progress: state === 'downloading' ? 0.3 : 1, title: `Title ${id}`, thumbnail: 'https://i.example/x.jpg', provenance, ...extra } });
const itemJob = (index, jobId, extra = {}) => ({ status: 200, body: { jobId, index, count: 5, unavailable: [], ...extra } });
const item = (index, pl = PL) => ({ media: { assetId: `example:v${index}`, share: { jobId: null, playlist: { id: pl, index } } } });
const asked = () => daylightApiResponse.mock.calls.map(([u]) => u);

beforeEach(() => {
  answers.clear(); daylightApiResponse.mockClear();
  resetPlaylistJobsForTests(); resetShareCeremoniesForTests(); resetFileSwapsForTests();
  vi.stubGlobal('Image', FakeImage);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the connecting ceremony plays once per share', () => {
  it('the first item shows it; Next to item 2 shows no intro when its file is ready (it plays at once)', async () => {
    answers.set(`/api/v1/share/playlists/${PL}/items/0/job`, itemJob(0, 's000000000001'));
    answers.set('/api/v1/share/jobs/s000000000001', job('s000000000001', 'ready'));
    const first = renderHook(() => useShareIntro(item(0)));
    await waitFor(() => expect(first.result.current?.status).toBe('ready'));
    expect(first.result.current.quiet).toBe(false);                     // the ceremony
    await waitFor(() => expect(first.result.current.holdRequest).toBe(false));
    first.unmount();

    answers.set(`/api/v1/share/playlists/${PL}/items/1/job`, itemJob(1, 's000000000002'));
    answers.set('/api/v1/share/jobs/s000000000002', job('s000000000002', 'ready'));
    const second = renderHook(() => useShareIntro(item(1)));
    expect(second.result.current).toMatchObject({ quiet: true });        // never the ceremony
    await waitFor(() => expect(second.result.current).toBeNull());       // ready: plays straight away
  });

  it('a later item not ready yet holds QUIETLY: its still, title and "Loading…", no service logo', async () => {
    answers.set(`/api/v1/share/playlists/${PL}/items/0/job`, itemJob(0, 's000000000001'));
    answers.set('/api/v1/share/jobs/s000000000001', job('s000000000001', 'ready'));
    const first = renderHook(() => useShareIntro(item(0)));
    await waitFor(() => expect(first.result.current?.holdRequest).toBe(false));
    first.unmount();

    answers.set(`/api/v1/share/playlists/${PL}/items/2/job`, itemJob(2, 's000000000003'));
    answers.set('/api/v1/share/jobs/s000000000003', job('s000000000003', 'downloading'));
    const later = renderHook(() => useShareIntro(item(2)));
    await waitFor(() => expect(later.result.current?.hold?.state).toBe('downloading'));
    expect(later.result.current).toMatchObject({ quiet: true, holdRequest: true, minHoldMs: 0 });
    render(later.result.current.render('holding'));
    await waitFor(() => expect(screen.getByTestId('share-quiet')).toHaveTextContent('Title s000000000003'));
    expect(screen.getByTestId('share-quiet')).toHaveTextContent('Loading…');
    expect(document.querySelector('.provenance-handoff, img[src*="provenance/logo"]')).toBeNull();
    // and plays as soon as it is ready
    answers.set('/api/v1/share/jobs/s000000000003', job('s000000000003', 'ready'));
    await waitFor(() => expect(later.result.current).toBeNull(), { timeout: 3000 });
  });

  it('a jump back to the first item after the ceremony is quiet too', async () => {
    answers.set(`/api/v1/share/playlists/${PL}/items/0/job`, itemJob(0, 's000000000001'));
    answers.set('/api/v1/share/jobs/s000000000001', job('s000000000001', 'ready'));
    const first = renderHook(() => useShareIntro(item(0)));
    await waitFor(() => expect(first.result.current?.holdRequest).toBe(false));
    first.unmount();
    const again = renderHook(() => useShareIntro(item(0)));
    expect(again.result.current?.quiet ?? true).toBe(true);
  });

  it('a NEW share (a new playlist id, even of the same list) starts a fresh ceremony', async () => {
    answers.set(`/api/v1/share/playlists/${PL}/items/0/job`, itemJob(0, 's000000000001'));
    answers.set('/api/v1/share/jobs/s000000000001', job('s000000000001', 'ready'));
    const first = renderHook(() => useShareIntro(item(0)));
    await waitFor(() => expect(first.result.current?.holdRequest).toBe(false));
    first.unmount();
    const NEW = 'pl-ffff0000';
    answers.set(`/api/v1/share/playlists/${NEW}/items/0/job`, itemJob(0, 's000000000009'));
    answers.set('/api/v1/share/jobs/s000000000009', job('s000000000009', 'downloading'));
    const fresh = renderHook(() => useShareIntro(item(0, NEW)));
    await waitFor(() => expect(fresh.result.current?.status).toBe('ready'));
    expect(fresh.result.current.quiet).toBe(false);
  });
});

describe('an item the service refused', () => {
  it('is skipped at once: no intro scene, abandon on the first answer', async () => {
    answers.set(`/api/v1/share/playlists/${PL}/items/1/job`, itemJob(1, null, { state: 'unavailable', unavailable: ['example:v1'] }));
    const { result } = renderHook(() => useShareIntro(item(1)));
    await waitFor(() => expect(result.current?.abandon).toBe(true));
    expect(result.current.render('holding')).toBeNull();
    expect(asked().some((u) => u.startsWith('/api/v1/share/jobs/'))).toBe(false);
  });

  it('learned ahead: an item the backend already named unavailable is skipped without asking, consecutive ones too', async () => {
    answers.set(`/api/v1/share/playlists/${PL}/items/0/job`, itemJob(0, 's000000000001', { unavailable: ['example:v1', 'example:v2'] }));
    answers.set('/api/v1/share/jobs/s000000000001', job('s000000000001', 'ready'));
    const first = renderHook(() => useShareIntro(item(0)));
    await waitFor(() => expect(first.result.current?.holdRequest).toBe(false));
    first.unmount();
    const before = asked().length;
    const one = renderHook(() => useShareIntro(item(1)));
    expect(one.result.current).toMatchObject({ abandon: true });        // first render: no request, no scene
    const two = renderHook(() => useShareIntro(item(2)));
    expect(two.result.current).toMatchObject({ abandon: true });
    expect(asked().length).toBe(before);
  });

  it('when every remaining item is refused each is abandoned as an item (a normal end of the queue), never the queue', async () => {
    answers.set(`/api/v1/share/playlists/${PL}/items/4/job`, itemJob(4, null, { state: 'unavailable', unavailable: ['example:v4'] }));
    const { result } = renderHook(() => useShareIntro(item(4)));
    await waitFor(() => expect(result.current?.abandon).toBe(true));
    expect(result.current.abandon).not.toBe('queue');
  });

  it('the CURRENT item failing while the screen waits on it: the failure line, then on after 3 s (not 5)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      answers.set(`/api/v1/share/playlists/${PL}/items/1/job`, itemJob(1, 's000000000002'));
      answers.set('/api/v1/share/jobs/s000000000002', job('s000000000002', 'failed', { failure: 'fetch-failed' }));
      const { result } = renderHook(() => useShareIntro(item(1)));
      await waitFor(() => expect(result.current?.status).toBe('ready'));
      expect(SHARE_PLAYLIST_FAILED_SHOW_MS).toBe(3000);
      expect(result.current.abandon).toBe(false);
      await vi.advanceTimersByTimeAsync(SHARE_PLAYLIST_FAILED_SHOW_MS + 50);
      await waitFor(() => expect(result.current.abandon).toBe(true));
    } finally { vi.useRealTimers(); }
  });
});

describe('the next item is warmed before the current one ends', () => {
  it('once the current item plays, /play of the next item of the same share is asked (its file is chosen)', async () => {
    answers.set(`/api/v1/share/playlists/${PL}/items/0/job`, itemJob(0, 's000000000001'));
    answers.set('/api/v1/share/jobs/s000000000001', job('s000000000001', 'ready'));
    answers.set('/api/v1/play/', { status: 200, body: { id: 'example:v1', mediaUrl: '/api/v1/share/jobs/s000000000002/media' } });
    const next = { contentId: 'example:v1', share: { jobId: null, playlist: { id: PL, index: 1 } } };
    renderHook(() => useShareIntro({ media: { ...item(0).media, next } }));
    await waitFor(() => expect(asked()).toContain('/api/v1/play/example:v1?resume=false'));
  });

  it('a next item of another share, or one known refused, is not warmed', async () => {
    answers.set(`/api/v1/share/playlists/${PL}/items/0/job`, itemJob(0, 's000000000001', { unavailable: ['example:v1'] }));
    answers.set('/api/v1/share/jobs/s000000000001', job('s000000000001', 'ready'));
    const refused = { contentId: 'example:v1', share: { jobId: null, playlist: { id: PL, index: 1 } } };
    const { result } = renderHook(() => useShareIntro({ media: { ...item(0).media, next: refused } }));
    await waitFor(() => expect(result.current?.holdRequest).toBe(false));
    await new Promise((r) => setTimeout(r, 50));
    expect(asked().some((u) => u.startsWith('/api/v1/play/'))).toBe(false);
  });
});
