// The frame slot on the video: the classes Player.scss insets (and grows back) the picture with.
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VideoPlayer } from './VideoPlayer.jsx';

vi.mock('../lib/crtShaderSource.js', () => ({ loadCrtGeomSource: vi.fn().mockResolvedValue('shader') }));
vi.mock('../lib/crtRenderer.js', () => ({ createCrtRenderer: vi.fn(() => ({ supported: false, start: vi.fn(), destroy: vi.fn() })), CRT_GEOM_PRESET: {}, DEFAULT_PRE_FILTER: {} }));

const noop = () => {};
const videoWith = (frameInset) => (
  <VideoPlayer media={{ title: 'Test video', mediaUrl: '/v.mp4', mediaType: 'video', queueLength: 1 }} advance={noop} clear={noop} frameInset={frameInset} />
);

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe = vi.fn(); disconnect = vi.fn(); });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('VideoPlayer in a frame', () => {
  it('inset: framed and inset; a frame growing back: framed only; no frame: neither', () => {
    const { container, rerender } = render(videoWith(true));
    const box = () => container.querySelector('.video-player');
    expect(box().classList.contains('video-player--framed')).toBe(true);
    expect(box().classList.contains('video-player--inset')).toBe(true);
    rerender(videoWith(false));
    expect(box().classList.contains('video-player--framed')).toBe(true);
    expect(box().classList.contains('video-player--inset')).toBe(false);
    rerender(videoWith(null));
    expect(box().classList.contains('video-player--framed')).toBe(false);
    expect(box().classList.contains('video-player--inset')).toBe(false);
  });
});
