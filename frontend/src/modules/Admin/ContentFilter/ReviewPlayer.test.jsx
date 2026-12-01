import { describe, it, expect, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { previewStore } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';

const seen = [];
const clipsAskedFor = [];
vi.mock('./useReviewClips.js', () => ({ useReviewClips: (rk) => { clipsAskedFor.push(rk); } }));
vi.mock('../../../../../__app_modules/media/media/browser/playback.mjs', () => ({ default: (props) => { seen.push({ play: props.play, forced: previewStore.isForced('77'), auxiliary: props.auxiliary, suppressPauseOverlay: props.suppressPauseOverlay }); return <div data-testid="player" />; } }));
const { ReviewPlayer } = await import('./ReviewPlayer.jsx');

describe('ReviewPlayer', () => {
  it('forces the filter on before the Player renders, without resume or progress logging (auxiliary), and clears it on unmount', async () => {
    const { findByTestId } = render(<MantineProvider><ReviewPlayer ratingKey="77" /></MantineProvider>);
    await findByTestId('player');
    expect(seen[0]).toEqual({ play: { contentId: 'plex:77', resume: false }, forced: true, auxiliary: true, suppressPauseOverlay: false });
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
});
