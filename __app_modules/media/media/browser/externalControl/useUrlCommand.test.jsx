import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { clearUrlCommandToken, useUrlCommand } from "./useUrlCommand.js";

// A deep link is a play picked by following it.
const LINK = { surface: 'media', initiation: 'picked', entry: { point: 'link', section: null, position: null } };

function makeController() {
  return {
    snapshot: { state: 'idle', currentItem: null },
    queue: { playNow: vi.fn(), add: vi.fn() },
    config: { setShuffle: vi.fn(), setShader: vi.fn(), setVolume: vi.fn() },
  };
}

describe('useUrlCommand', () => {
  beforeEach(() => { localStorage.clear(); });

  it('invokes queue.playNow for ?play=<contentId>', () => {
    const ctl = makeController();
    renderHook(() => useUrlCommand(ctl, '?play=plex-main:12345'));
    expect(ctl.queue.playNow).toHaveBeenCalledWith({ contentId: 'plex-main:12345', playContext: LINK }, { clearRest: true });
  });

  it('invokes queue.add for ?queue=<contentId>', () => {
    const ctl = makeController();
    renderHook(() => useUrlCommand(ctl, '?queue=plex:555'));
    expect(ctl.queue.add).toHaveBeenCalledWith({ contentId: 'plex:555', playContext: LINK });
  });

  it('applies ?shuffle=1, ?shader=dark, ?volume=0.5 as config patches', () => {
    const ctl = makeController();
    renderHook(() => useUrlCommand(ctl, '?play=plex:1&shuffle=1&shader=dark&volume=0.5'));
    expect(ctl.config.setShuffle).toHaveBeenCalledWith(true);
    expect(ctl.config.setShader).toHaveBeenCalledWith('dark');
    expect(ctl.config.setVolume).toHaveBeenCalledWith(50); // 0.5 * 100
  });

  it('ignores duplicate URL command on remount (dedupe token)', () => {
    const ctl1 = makeController();
    renderHook(() => useUrlCommand(ctl1, '?play=plex:1'));
    expect(ctl1.queue.playNow).toHaveBeenCalledTimes(1);

    const ctl2 = makeController();
    renderHook(() => useUrlCommand(ctl2, '?play=plex:1'));
    expect(ctl2.queue.playNow).not.toHaveBeenCalled();
  });

  it('runs a queue command once during the mount when dedupe storage is unavailable', () => {
    const controller = makeController();
    vi.stubGlobal('localStorage', undefined);
    try {
      const { rerender } = renderHook(({ query }) => useUrlCommand(controller, query), {
        initialProps: { query: '?queue=plex:42' }, wrapper: React.StrictMode,
      });
      rerender({ query: '?queue=plex:42&view=browse' });
      expect(controller.queue.add).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not block a reset when dedupe storage refuses removal', () => {
    const removeItem = vi.fn(() => { throw new DOMException('Storage unavailable', 'SecurityError'); });
    vi.stubGlobal('localStorage', { removeItem });
    try {
      expect(() => clearUrlCommandToken()).not.toThrow();
      expect(removeItem).toHaveBeenCalledWith('media-app.url-command-token');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects remote-dispatch params silently (device=...)', () => {
    const ctl = makeController();
    renderHook(() => useUrlCommand(ctl, '?play=plex:1&device=livingroom-tv'));
    expect(ctl.queue.playNow).toHaveBeenCalled(); // play still honored
  });

  it('does nothing when search is empty', () => {
    const ctl = makeController();
    renderHook(() => useUrlCommand(ctl, ''));
    expect(ctl.queue.playNow).not.toHaveBeenCalled();
    expect(ctl.queue.add).not.toHaveBeenCalled();
  });
});

// Audit P1#3: the dedupe token must cover ONLY the playback namespace —
// nav params change as the user navigates, and a raw-search token replayed
// ?play on reload-after-navigation, destroying the session.
import { tokenFor } from "./useUrlCommand.js";

describe('tokenFor', () => {
  it('is identical with and without nav params', () => {
    expect(tokenFor('?play=plex:1')).toBe(tokenFor('?play=plex:1&view=fleet'));
    expect(tokenFor('?play=plex:1&view=browse&path=plex/video')).toBe(tokenFor('?play=plex:1'));
  });

  it('differs when playback params differ', () => {
    expect(tokenFor('?play=plex:1')).not.toBe(tokenFor('?play=plex:2'));
    expect(tokenFor('?play=plex:1')).not.toBe(tokenFor('?play=plex:1&shuffle=1'));
  });
});

it('keeps quality fields in Media deep links and includes them in dedupe identity', () => {
  localStorage.clear();
  const first = makeController();
  const { unmount } = renderHook(() => useUrlCommand(first, '?play=plex:42&maxResolution=720&maxVideoBitrate=4000&transcode=force&adaptive=false'));
  expect(first.queue.playNow).toHaveBeenCalledWith({ contentId: 'plex:42', maxResolution: '720', maxVideoBitrate: 4000, transcode: 'force', adaptive: false, playContext: LINK }, { clearRest: true });
  unmount();
  const second = makeController();
  renderHook(() => useUrlCommand(second, '?play=plex:42&maxResolution=480'));
  expect(second.queue.playNow).toHaveBeenCalledWith({ contentId: 'plex:42', maxResolution: '480', playContext: LINK }, { clearRest: true });
});

it('does not replay an unchanged legacy URL after quality keys are added to the protocol', () => {
  localStorage.clear();
  localStorage.setItem('media-app.url-command-token', 'v2:play=plex:42&queue=&shuffle=&shader=&volume=');
  const controller = makeController();
  renderHook(() => useUrlCommand(controller, '?play=plex:42'));
  expect(controller.queue.playNow).not.toHaveBeenCalled();
});

// A clip query must not be expanded by the session's container path, which
// lists children through `/list` and keeps only their ids: the session holds
// the query as one item, and the Player resolves it through `/queue`, where
// each clip keeps its window (see useQueueController's clip-query spec).
it('queues a saved query by id, as one session item the Player resolves', async () => {
  const { isContainerInput } = await import('../session/containerExpansion.js');
  const controller = makeController();
  renderHook(() => useUrlCommand(controller, '?queue=query:winter-songs&shuffle=1'));
  expect(controller.queue.add).toHaveBeenCalledWith({ contentId: 'query:winter-songs', playContext: LINK });
  expect(isContainerInput(controller.queue.add.mock.calls[0][0])).toBe(false);
});
