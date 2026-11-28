import React from 'react';
import { renderHook, render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const answers = [];
vi.mock('../../../../../frontend/src/lib/api.mjs', () => ({
  daylightApiResponse: vi.fn(async () => {
    const next = answers.length > 1 ? answers.shift() : answers[0];
    if (next.throws) throw new Error('network down');
    return { ok: next.status === 200, status: next.status, json: async () => next.body };
  }),
}));

class FakeImage { set src(v) { this._src = v; setTimeout(() => this.onload?.(), 0); } get src() { return this._src; } }

const { useShareIntro, shareJobIdOf, SHARE_FAILED_SHOW_MS, SHARE_FAILING_GIVE_UP_MS } = await import('./useShareIntro.jsx');
const { ShareAcknowledgement, sharedFromLabel, shareThumbnailUrl } = await import('./ShareAcknowledgement.jsx');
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
});
