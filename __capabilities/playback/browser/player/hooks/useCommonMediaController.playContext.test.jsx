/**
 * The shared Player's own play/log reports carry the item's play context.
 *
 * The play ledger keeps the context of the report that opens a row, and the
 * shared Player usually posts before the host app does. An app that hands the
 * Player an item with `playContext` (Fitness, Piano) must see it on these
 * reports too, or its plays file as someone choosing to watch.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React, { useEffect } from 'react';
import { render, act } from '@testing-library/react';
import { useCommonMediaController } from './useCommonMediaController.js';
import { DaylightAPI } from '../../../../../frontend/src/lib/api.mjs';

vi.mock('../../../../../frontend/src/lib/api.mjs', () => ({
  DaylightAPI: vi.fn(() => Promise.resolve({})),
}));

function makeFakeVideo({ currentTime, duration }) {
  const listeners = {};
  const el = {
    _ct: currentTime,
    duration,
    paused: false,
    ended: false,
    readyState: 4,
    networkState: 2,
    shadowRoot: null,
    buffered: { length: 1, start: () => 0, end: () => duration },
    play: vi.fn(() => Promise.resolve()),
    pause: vi.fn(() => { el.paused = true; }),
    load: vi.fn(),
    getAttribute: () => null,
    setAttribute: () => {},
    removeAttribute: () => {},
    addEventListener: (t, cb) => { (listeners[t] ||= []).push(cb); },
    removeEventListener: (t, cb) => { listeners[t] = (listeners[t] || []).filter((f) => f !== cb); },
    getVideoPlaybackQuality: () => ({ totalVideoFrames: 0, droppedVideoFrames: 0 }),
    fire: (t) => { (listeners[t] || []).forEach((cb) => cb({ type: t })); },
  };
  Object.defineProperty(el, 'currentTime', { get: () => el._ct, set: (v) => { el._ct = v; } });
  return el;
}

// A fresh meta each render, as the renderers pass it, so the hook's listener
// effect re-runs once the fake element is in place.
function Harness({ video, meta }) {
  const api = useCommonMediaController({ meta: { ...meta }, isVideo: true });
  useEffect(() => { api.containerRef.current = video; }, [api, video]);
  return null;
}

const logCalls = () => DaylightAPI.mock.calls.filter(([path]) => path === 'api/v1/play/log');
const playContext = { surface: 'fitness', initiation: 'app', audience: ['rider-a'] };

beforeEach(() => { DaylightAPI.mockClear(); });

describe('useCommonMediaController — play context on progress reports', () => {
  it('carries meta.playContext on the timeupdate report and the unmount save', () => {
    const el = makeFakeVideo({ currentTime: 30, duration: 100 });
    const view = render(<Harness video={el} meta={{ assetId: 'plex:1', title: 'Ride', playContext }} />);

    act(() => { el.fire('durationchange'); el.fire('timeupdate'); });
    expect(logCalls()).toHaveLength(1);
    expect(logCalls()[0][1]).toMatchObject({ assetId: 'plex:1', context: playContext });

    view.unmount();
    expect(logCalls()).toHaveLength(2);
    expect(logCalls()[1][1]).toMatchObject({ assetId: 'plex:1', context: playContext });
  });

  it('sends no context when the item has none', () => {
    const el = makeFakeVideo({ currentTime: 30, duration: 100 });
    const view = render(<Harness video={el} meta={{ assetId: 'plex:2', title: 'Film' }} />);

    act(() => { el.fire('durationchange'); el.fire('timeupdate'); });
    view.unmount();

    expect(logCalls()).toHaveLength(2);
    for (const [, body] of logCalls()) expect(body).not.toHaveProperty('context');
  });
});
