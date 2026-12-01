import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { act, render, renderHook, waitFor } from '@testing-library/react';
import { previewStore } from './previewStore.js';
import { clipAt, clipFacade } from './clipStage.js';
import { useClipStage } from './useClipStage.jsx';
import { isSkipCardPaused } from '../skipCardState.js';

/** A media element whose play state the test controls (jsdom has no playback). */
function fakeMedia(el = document.createElement('video')) {
  let paused = true;
  Object.defineProperty(el, 'paused', { configurable: true, get: () => paused });
  el.play = vi.fn(() => { paused = false; el.dispatchEvent(new Event('play')); return Promise.resolve(); });
  el.pause = vi.fn(() => { paused = true; el.dispatchEvent(new Event('pause')); });
  return el;
}

const CLIPS = [{ start: 85, end: 116, url: '/c/a.mp4' }, { start: 116, end: 140, url: '/c/b.mp4' }, { start: 885, end: 916, url: '/c/z.mp4' }];

describe('clipAt and clipFacade', () => {
  it('finds the clip that runs on longest, never at its very end, never a bad one', () => {
    expect(clipAt(CLIPS, 100)).toBe(CLIPS[0]);
    expect(clipAt(CLIPS, 116)).toBe(CLIPS[1]);
    // The last half second of a clip: entered when the next clip carries on, else the stream plays it.
    expect(clipAt(CLIPS, 115.8)).toBe(CLIPS[0]);
    expect(clipAt(CLIPS, 915.8)).toBeNull();
    expect(clipAt(CLIPS, 500)).toBeNull();
    expect(clipAt(CLIPS, 100, new Set(['/c/a.mp4']))).toBeNull();
  });
  it('reads and seeks in film seconds and passes the rest to the element', () => {
    const el = fakeMedia();
    const f = clipFacade(el, () => 85);
    f.currentTime = 100;
    expect(el.currentTime).toBe(15);
    expect(f.currentTime).toBe(100);
    f.muted = true;
    expect(el.muted).toBe(true);
    f.play();
    expect(f.paused).toBe(false);
  });
});

describe('useClipStage', () => {
  let main; let stage; let view;
  function Harness({ rk = '42' }) {
    stage = useClipStage({ ratingKey: rk, getMediaEl: () => main });
    return <div>{stage.node}</div>;
  }
  const clipEl = () => view.container.querySelector('video.cf-review-clip');
  beforeEach(() => { main = fakeMedia(); });
  afterEach(() => { view?.unmount(); previewStore.setClips(null, []); });

  it('is inert with no clips: the stream is the element and takes the seek', () => {
    view = render(<Harness />);
    expect(clipEl()).toBeNull();
    expect(stage.getEl()).toBe(main);
    act(() => stage.seek(100));
    expect(main.currentTime).toBe(100);
  });

  it('plays a seek inside a window from the clip, on the film\'s timeline, and hands back to the stream outside', async () => {
    view = render(<Harness />);
    act(() => previewStore.setClips('plex:42', CLIPS));
    await waitFor(() => expect(clipEl()).toBeTruthy());
    const v = fakeMedia(clipEl());
    main.play();
    act(() => stage.seek(100));
    expect(v.getAttribute('src')).toBe('/c/a.mp4');
    expect(v.currentTime).toBe(15);
    expect(main.pause).toHaveBeenCalled();
    expect(v.play).toHaveBeenCalled();
    expect(stage.active).toBe(true);
    expect(stage.getEl().currentTime).toBe(100);
    expect(previewStore.getSnapshot().clipActive).toBe(true);
    // The stream's loading spinner stays away while a clip covers it.
    expect(isSkipCardPaused()).toBe(true);
    act(() => stage.seek(500));
    expect(stage.active).toBe(false);
    expect(main.currentTime).toBe(500);
    expect(main.play).toHaveBeenCalledTimes(2);
    expect(stage.getEl()).toBe(main);
    expect(isSkipCardPaused()).toBe(false);
  });

  it('runs on into the next clip at its end, then back to the stream', async () => {
    view = render(<Harness />);
    act(() => previewStore.setClips('42', CLIPS));
    await waitFor(() => expect(clipEl()).toBeTruthy());
    const v = fakeMedia(clipEl());
    act(() => stage.seek(110));
    act(() => { v.currentTime = 31; v.dispatchEvent(new Event('timeupdate')); });
    expect(v.getAttribute('src')).toBe('/c/b.mp4');
    expect(v.currentTime).toBe(0);
    act(() => { v.currentTime = 24; v.dispatchEvent(new Event('ended')); });
    expect(stage.active).toBe(false);
    expect(main.currentTime).toBe(140);
    expect(main.play).toHaveBeenCalled();
  });

  it('a clip that fails goes back to the stream and is not tried again', async () => {
    view = render(<Harness />);
    act(() => previewStore.setClips('42', CLIPS));
    await waitFor(() => expect(clipEl()).toBeTruthy());
    const v = fakeMedia(clipEl());
    act(() => stage.seek(100));
    act(() => { v.dispatchEvent(new Event('error')); });
    expect(stage.active).toBe(false);
    expect(main.currentTime).toBe(100);
    act(() => stage.seek(101));
    expect(stage.active).toBe(false);
    expect(main.currentTime).toBe(101);
  });

  it('keeps the stream paused while a clip plays, whoever starts it', async () => {
    view = render(<Harness />);
    act(() => previewStore.setClips('42', CLIPS));
    await waitFor(() => expect(clipEl()).toBeTruthy());
    fakeMedia(clipEl());
    act(() => stage.seek(100));
    view.rerender(<Harness />);
    main.play();
    expect(main.paused).toBe(true);
  });

  it('clips set for another title do nothing here', () => {
    previewStore.setClips('7', CLIPS);
    view = render(<Harness rk="42" />);
    expect(clipEl()).toBeNull();
  });
});

describe('the filter on a clip', () => {
  afterEach(() => { vi.unstubAllGlobals(); previewStore.setClips(null, []); previewStore.forceFilter(null); window.history.replaceState({}, '', '/'); });

  it('mutes the clip for a mute inside its window, and the overlay sits over the clip', async () => {
    const { useMediaVideoPresentation } = await import('../videoPresentation.jsx');
    previewStore.forceFilter('80');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      edl: { cues: [{ id: 'm', effect: 'mute', in: 100, out: 102, category: 'language/x' }] }, profile: { categories: {} }, override: {},
    })));
    const main = fakeMedia();
    let p;
    function Host() {
      p = useMediaVideoPresentation({ media: { assetId: 'plex:80' }, isPlex: true, getMediaEl: () => main });
      return <div>{p.overlay || null}</div>;
    }
    const view = render(<Host />);
    await waitFor(() => expect(p.overlay).toBeTruthy());
    act(() => previewStore.setClips('80', [{ start: 85, end: 116, url: '/c/a.mp4' }]));
    await waitFor(() => expect(view.container.querySelector('video.cf-review-clip')).toBeTruthy());
    const v = fakeMedia(view.container.querySelector('video.cf-review-clip'));
    act(() => previewStore.seekTo(99));
    view.rerender(<Host />);
    await waitFor(() => expect(previewStore.currentTime()).toBe(99));
    act(() => { v.currentTime = 15.5; v.dispatchEvent(new Event('timeupdate')); });
    await waitFor(() => expect(v.muted).toBe(true));
    expect(main.muted).toBe(false);
    act(() => { v.currentTime = 18; v.dispatchEvent(new Event('timeupdate')); });
    await waitFor(() => expect(v.muted).toBe(false));
    // The clip is drawn before the filter's overlay, so the overlay paints over it.
    const kids = [...view.container.firstChild.children];
    expect(kids[0].tagName).toBe('VIDEO');
    expect(kids[1].className).toBe('filter-overlay');
    view.unmount();
    }, 90000);
});
