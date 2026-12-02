import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { FleetContext } from '../../fleet/FleetProvider.jsx';
import { ClientIdentityContext } from '../../identity/ClientIdentityProvider.jsx';
import { useLinkResult, isLinkItem } from './useLinkResult.js';

const TARGETS = {
  defaultTarget: 'livingroom-tv',
  targets: [
    { id: 'livingroom-tv', label: 'Living room TV', device: 'livingroom-tv' },
    { id: 'office-tv', label: 'Office', device: 'office-tv' },
  ],
  phone: true,
};
const DEVICES = [{ id: 'livingroom-tv', name: 'Living Room TV' }, { id: 'office-tv', name: 'Office' }, { id: 'yellow-room-tablet', name: 'Yellow Room' }, { id: 'phone', type: 'phone' }];
const PREVIEW = { kind: 'video', provider: 'youtube', title: 'Me at the zoo', channel: 'jawed', durationSec: 19, thumbnail: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg' };

function fakeApi({ preview = PREVIEW, targets = TARGETS } = {}) {
  return {
    fetchLinkPreview: vi.fn(async () => (typeof preview === 'function' ? preview() : preview)),
    fetchShareTargets: vi.fn(async () => targets),
    playLinkOn: vi.fn(async () => ({ ok: true, jobId: 's000000000001' })),
  };
}

function setup(text, { api = fakeApi(), devices = DEVICES, name = 'Kitchen iPad' } = {}) {
  const wrapper = ({ children }) => (
    <ClientIdentityContext.Provider value={{ name }}>
      <FleetContext.Provider value={{ devices, identity: { deviceId: 'browser:abc' } }}>{children}</FleetContext.Provider>
    </ClientIdentityContext.Provider>
  );
  const hook = renderHook(({ words }) => useLinkResult(words, { api, debounceMs: 300 }), { wrapper, initialProps: { words: text } });
  return { ...hook, api };
}

const settle = async (ms = 300) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

beforeEach(() => { vi.useFakeTimers(); try { localStorage.clear(); } catch { /* none */ } });
afterEach(() => { vi.useRealTimers(); });

describe('useLinkResult', () => {
  it('a pasted link shows one card after the debounce, with title, channel and length', async () => {
    const { result, api } = setup('https://youtu.be/jNQXAC9IVRw?si=track');
    expect(result.current.item).toBeNull();
    await settle(299);
    expect(api.fetchLinkPreview).not.toHaveBeenCalled();
    await settle(1);
    await settle(0);
    expect(api.fetchLinkPreview).toHaveBeenCalledWith('https://youtu.be/jNQXAC9IVRw?si=track', expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(isLinkItem(result.current.item)).toBe(true);
    expect(result.current.item).toMatchObject({ title: 'Me at the zoo', thumbnail: PREVIEW.thumbnail, mediaType: 'video' });
    expect(result.current.rowLabels).toMatchObject({ play: 'Living Room TV', playElsewhere: true, subtitle: 'jawed · 0:19' });
    expect(result.current.rowLabels.menu.map((e) => e.label)).toEqual(['Play on Living Room TV', 'Play on Office']);
  });

  it('a Libby book link shows an audio card and plays on a screen like a video link', async () => {
    const book = { kind: 'audio', provider: 'libby', title: 'The Hobbit', channel: 'J. R. R. Tolkien', durationSec: null, thumbnail: 'https://img1.od-cdn.com/510.jpg' };
    const { result, api } = setup('https://share.libbyapp.com/title/265565', { api: fakeApi({ preview: book }) });
    await settle(300);
    await settle(0);
    expect(result.current.item).toMatchObject({ title: 'The Hobbit', mediaType: 'audio', linkProvider: 'libby' });
    expect(result.current.rowLabels).toMatchObject({ play: 'Living Room TV', subtitle: 'J. R. R. Tolkien' });
    await act(async () => { result.current.playPrimary(); });
    expect(api.playLinkOn).toHaveBeenCalledWith('https://share.libbyapp.com/title/265565', 'livingroom-tv', expect.anything());
  });

  it('an 11-letter word the server cannot describe shows nothing', async () => {
    const api = fakeApi({ preview: { kind: 'video', provider: 'youtube', title: null, channel: null, durationSec: null, thumbnail: 'https://i.ytimg.com/vi/programmers/hqdefault.jpg' } });
    const { result } = setup('programmers', { api });
    await settle(); await settle(0);
    expect(api.fetchLinkPreview).toHaveBeenCalledWith('https://youtu.be/programmers', expect.anything());
    expect(result.current.item).toBeNull();
    expect(api.fetchShareTargets).not.toHaveBeenCalled();
  });

  it('a link nothing handles (404) shows nothing; plain words never ask', async () => {
    const api = fakeApi({ preview: null });
    const { result, rerender } = setup('https://example.com/page', { api });
    await settle(); await settle(0);
    expect(result.current.item).toBeNull();
    rerender({ words: 'bluey' });
    await settle(); await settle(0);
    expect(api.fetchLinkPreview).toHaveBeenCalledTimes(1);
  });

  it('changing the words aborts the lookup in flight and drops the old card at once', async () => {
    const signals = [];
    let resolveFirst;
    const api = fakeApi();
    api.fetchLinkPreview = vi.fn((url, { signal }) => {
      signals.push(signal);
      if (signals.length === 1) return new Promise((r) => { resolveFirst = r; });
      return Promise.resolve({ ...PREVIEW, title: 'Second' });
    });
    const { result, rerender } = setup('https://youtu.be/aaaaaaaaaaa', { api });
    await settle(); // first lookup started, still open
    rerender({ words: 'https://youtu.be/bbbbbbbbbbb' });
    expect(signals[0].aborted).toBe(true);
    resolveFirst(PREVIEW);
    await settle(0);
    expect(result.current.item).toBeNull();
    await settle(); await settle(0);
    expect(result.current.item.title).toBe('Second');
    rerender({ words: 'bluey' });
    expect(result.current.item).toBeNull();
  });

  it('▶ posts the link to the share target of the named screen; ⋯ to the picked one', async () => {
    const { result, api } = setup('Look https://www.youtube.com/watch?v=jNQXAC9IVRw&t=4 !');
    await settle(); await settle(0);
    await act(async () => { result.current.playPrimary(); });
    expect(api.playLinkOn).toHaveBeenLastCalledWith('https://www.youtube.com/watch?v=jNQXAC9IVRw&t=4', 'livingroom-tv', { from: 'Kitchen iPad' });
    await act(async () => { expect(result.current.onAction('linkPlayOn:office-tv')).toBe(true); });
    expect(api.playLinkOn).toHaveBeenLastCalledWith('https://www.youtube.com/watch?v=jNQXAC9IVRw&t=4', 'office-tv', { from: 'Kitchen iPad' });
    expect(result.current.rowLabels.subtitle).toBe('Sent to Office');
    // The screen it went to is learned for videos: the ▶ names it next time.
    expect(result.current.rowLabels.play).toBe('Office');
    expect(result.current.onAction('playNow')).toBe(false);
  });

  it('a refused play says so on the card', async () => {
    const api = fakeApi();
    api.playLinkOn = vi.fn(async () => ({ ok: false, status: 503, error: null }));
    const { result } = setup('https://youtu.be/jNQXAC9IVRw', { api });
    await settle(); await settle(0);
    await act(async () => { result.current.playPrimary(); });
    expect(result.current.rowLabels.subtitle).toBe('Couldn’t play on Living Room TV');
  });

  it('with no screen a share reaches, there is no card (a screen without a share target is never offered)', async () => {
    const api = fakeApi({ targets: { defaultTarget: 'den-tv', targets: [{ id: 'den-tv', label: 'Den', device: null }], phone: true } });
    const { result } = setup('https://youtu.be/jNQXAC9IVRw', { api });
    await settle(); await settle(0); await settle(0);
    expect(result.current.item).toBeNull();
  });

  it('a made-up browser name is not sent as who asked', async () => {
    const { result, api } = setup('https://youtu.be/jNQXAC9IVRw', { name: 'Browser 1a2b3c4d' });
    await settle(); await settle(0);
    await act(async () => { result.current.playPrimary(); });
    expect(api.playLinkOn).toHaveBeenLastCalledWith(expect.any(String), 'livingroom-tv', { from: null });
  });
});
