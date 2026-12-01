import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';

const seen = [];
const clipsAskedFor = [];
vi.mock('./useReviewClips.js', () => ({ useReviewClips: (rk) => { clipsAskedFor.push(rk); } }));
const fallBack = vi.fn();
let playback = { mode: 'transcode', reason: 'browser-cannot-play', startSeconds: null };
const watchArgs = [];
vi.mock('./useReviewPlayback.js', () => ({ useReviewPlayback: () => ({ ...playback, fallBack }) }));
vi.mock('./useDirectPlayWatch.js', () => ({ useDirectPlayWatch: (args) => { watchArgs.push(args); } }));
vi.mock('../../../../../__app_modules/media/media/browser/playback.mjs', () => ({ default: (props) => { seen.push({ maxResolution: props.maxResolution, maxVideoBitrate: props.maxVideoBitrate, play: props.play, forced: previewStore.isForced('77'), auxiliary: props.auxiliary, suppressPauseOverlay: props.suppressPauseOverlay }); return <div data-testid="player" />; } }));
const { ReviewPlayer } = await import('./ReviewPlayer.jsx');

describe('ReviewPlayer', () => {
  beforeEach(() => { cleanup(); seen.length = 0; watchArgs.length = 0; fallBack.mockClear(); playback = { mode: 'transcode', reason: 'browser-cannot-play', startSeconds: null }; });
  it('forces the filter on before the Player renders, without resume or progress logging (auxiliary), and clears it on unmount', async () => {
    const { findByTestId } = render(<MantineProvider><ReviewPlayer ratingKey="77" /></MantineProvider>);
    await findByTestId('player');
    expect(seen[0]).toEqual({ maxResolution: 360, maxVideoBitrate: 1000, play: { contentId: 'plex:77', resume: false }, forced: true, auxiliary: true, suppressPauseOverlay: false });
    expect(clipsAskedFor).toContain('77');
    // A review clip playing over the paused stream is not the viewer's pause: no pause overlay.
    act(() => previewStore.publish({ clipActive: true }));
    expect(seen.at(-1).suppressPauseOverlay).toBe(true);
    act(() => previewStore.publish({ clipActive: false }));
    cleanup();
    expect(previewStore.isForced('77')).toBe(false);
  });
  it('while Original plays it shows the "Original: filter off" badge and marks the player', async () => {
    const { findByTestId, container } = render(<MantineProvider><ReviewPlayer ratingKey="77" original /></MantineProvider>);
    await findByTestId('player');
    expect(container.querySelector('.cf-review__original').textContent).toBe('Original: filter off');
    expect(container.querySelector('.cf-review__player').getAttribute('data-original')).toBe('true');
  });
  it('pending mounts nothing but the loading state', async () => {
    playback = { mode: 'pending', reason: null, startSeconds: null };
    const { queryByTestId } = render(<MantineProvider><ReviewPlayer ratingKey="77" /></MantineProvider>);
    expect(queryByTestId('player')).toBeNull();
    expect(seen).toHaveLength(0);
  });
  for (const mode of ['direct', 'stream']) {
    it(`${mode}: the Player gets no caps and the watch is active`, async () => {
      playback = { mode, reason: 'x', startSeconds: null };
      const { findByTestId } = render(<MantineProvider><ReviewPlayer ratingKey="77" /></MantineProvider>);
      await findByTestId('player');
      expect(seen.at(-1)).toMatchObject({ play: { contentId: 'plex:77', resume: false }, maxResolution: undefined, maxVideoBitrate: undefined });
      expect(watchArgs.at(-1)).toMatchObject({ active: true, ratingKey: '77' });
    });
  }
  it('transcode: the Player gets REVIEW_QUALITY and the watch is off', async () => {
    const { findByTestId } = render(<MantineProvider><ReviewPlayer ratingKey="77" /></MantineProvider>);
    await findByTestId('player');
    expect(seen.at(-1)).toMatchObject({ maxResolution: 360, maxVideoBitrate: 1000 });
    expect(watchArgs.at(-1).active).toBe(false);
  });
  for (const mode of ['direct', 'stream']) {
    it(`after a ${mode} failure the capped Player starts at the saved position`, async () => {
      playback = { mode: 'transcode', reason: 'fell-back', startSeconds: 1234 };
      const { findByTestId } = render(<MantineProvider><ReviewPlayer ratingKey="77" /></MantineProvider>);
      await findByTestId('player');
      expect(seen.at(-1).play).toEqual({ contentId: 'plex:77', resume: false, seconds: 1234 });
      expect(seen.at(-1)).toMatchObject({ maxResolution: 360, maxVideoBitrate: 1000 });
    });
  }
  it('the watch failure is wired to fallBack', async () => {
    playback = { mode: 'stream', reason: 'server-no-direct', startSeconds: null };
    const { findByTestId } = render(<MantineProvider><ReviewPlayer ratingKey="77" /></MantineProvider>);
    await findByTestId('player');
    watchArgs.at(-1).onFail({ cause: 'stall' });
    expect(fallBack).toHaveBeenCalledWith({ cause: 'stall' });
  });
});
