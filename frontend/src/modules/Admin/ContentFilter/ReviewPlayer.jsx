import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { LoadingState } from '../../../lib/ui/index.js';
import { previewStore, useFilterPreview } from '../../../../../__app_modules/media/media/browser/content-filter/adminWorkspace.mjs';
import { useReviewClips } from './useReviewClips.js';
import { useReviewPlayback } from './useReviewPlayback.js';
import { useDirectPlayWatch } from './useDirectPlayWatch.js';

// The Media Player is heavy: load it with the review page only.
const Player = lazy(() => import('../../../../../__app_modules/media/media/browser/playback.mjs'));

/**
 * Review is for timing, not viewing (owner, 2026-11-23: "quality isn't a consideration"): the film
 * is requested small so seeks and jumps land fast. Plex transcodes down to these caps (see
 * __docs/reference/player/playback-quality.md). Raise `maxResolution` (480, 720) if a picture
 * effect needs a closer look; `null` for each removes the cap.
 */
export const REVIEW_QUALITY = Object.freeze({ maxResolution: 360, maxVideoBitrate: 1000 });

/**
 * The film in the Media Player with the filter forced on, whatever its certification, so a
 * grown-up sees each effect as the household will. Driven only through previewStore
 * (jumpToCue, peek, currentTime). No resume and no progress logging: a review must not move
 * anyone's place.
 *
 * How the film plays is decided before the Player mounts (useReviewPlayback): `direct` (the file
 * itself) and `stream` (Plex remuxes without re-encoding) mount the Player with no caps; both are
 * watched (useDirectPlayWatch) and a decode error or stall falls back, once per film per page load,
 * to `transcode`: the capped REVIEW_QUALITY stream, started at the position where playback failed.
 * `pending` shows only the loading state.
 *
 * Review clips (useReviewClips): short 480p cuts around each part, made ahead by the filter worker.
 * Inside a clip's window the clip plays instead of the stream, so a jump to a part never waits on a
 * live transcode; outside every window the stream plays. A paused stream under a clip is not the
 * viewer's pause, so the Player's pause overlay stays away while a clip plays.
 */
export function ReviewPlayer({ ratingKey, original = false }) {
  // Before the Player's first render: its filter hook reads the force while it decides.
  useState(() => { previewStore.forceFilter(ratingKey); return null; });
  useEffect(() => {
    previewStore.forceFilter(ratingKey);
    return () => { previewStore.forceFilter(null); previewStore.clearPending(); };
  }, [ratingKey]);
  const { mode, startSeconds, fallBack } = useReviewPlayback(ratingKey);
  const capped = mode === 'transcode';
  const play = useMemo(() => ({
    contentId: `plex:${ratingKey}`, resume: false,
    ...(capped && startSeconds != null ? { seconds: startSeconds } : {}),
  }), [ratingKey, capped, startSeconds]);
  useReviewClips(ratingKey);
  useDirectPlayWatch({ active: mode === 'direct' || mode === 'stream', ratingKey: String(ratingKey), onFail: fallBack });
  const { clipActive } = useFilterPreview();
  return (
    <div className="cf-review__player" data-original={original || undefined} data-clip={clipActive || undefined}>
      {original ? <span className="cf-review__original">Original: filter off</span> : null}
      <Suspense fallback={<LoadingState label="player" rows={1} />}>
        {/* The auxiliary preview leaves viewing progress and queue commands alone.
            Review owns shortcuts and native controls keep their activation keys. */}
        {mode === 'pending' ? <LoadingState label="player" rows={1} /> : (
          <Player key={capped ? 'transcode' : 'direct'} play={play} clear={() => {}} playerType="preview" auxiliary ignoreKeys suppressPauseOverlay={clipActive}
            {...(capped ? { maxResolution: REVIEW_QUALITY.maxResolution, maxVideoBitrate: REVIEW_QUALITY.maxVideoBitrate } : {})} />
        )}
      </Suspense>
    </div>
  );
}

export default ReviewPlayer;
