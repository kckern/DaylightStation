import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getChildLogger } from '../../../../../../frontend/src/lib/logging/singleton.js';
import { previewStore, useReviewClipList } from './previewStore.js';
import { clipAt, clipFacade } from './clipStage.js';
import { setClipCovering } from '../skipCardState.js';

let _logger;
const logger = () => (_logger ||= getChildLogger({ component: 'content-filter-clips' }));

/** The clip hands back this close to its end (timeupdate comes every ~250 ms). */
const HANDBACK_SEC = 0.1;

/**
 * Review clips in the player (Admin review, owner 2026-11-30): while the playhead is inside a clip's
 * window, a clip element covers the film's stream and plays instead of it, so stepping to a part
 * never waits on a live transcode. Outside every window, or when a clip fails, the stream plays as
 * before. Inert (no element, `getEl` is the stream's) unless a host set clips for this title
 * (previewStore.setClips), so every other screen is untouched.
 *
 * @param {{ ratingKey: string|null, getMediaEl: () => HTMLMediaElement|null }} p
 * @returns {{ getEl: () => object|null, seek: (s: number) => void, active: boolean, node: React.ReactNode }}
 *   getEl: the element the filter and transport act on (the clip, on the film's timeline, while one plays)
 */
export function useClipStage({ ratingKey, getMediaEl }) {
  const clips = useReviewClipList(ratingKey);
  const clipsRef = useRef(clips);
  clipsRef.current = clips;
  const videoRef = useRef(null);
  const activeRef = useRef(null);
  const [active, setActive] = useState(null);
  const badRef = useRef(new Set());
  const facadeRef = useRef(null);
  const getMainRef = useRef(getMediaEl);
  getMainRef.current = getMediaEl;

  const facade = useCallback(() => {
    const v = videoRef.current;
    if (!v) return null;
    if (facadeRef.current?.el !== v) facadeRef.current = clipFacade(v, () => activeRef.current?.start ?? 0);
    return facadeRef.current;
  }, []);

  const getEl = useCallback(() => (activeRef.current && videoRef.current ? facade() : (getMainRef.current?.() || null)), [facade]);

  const show = useCallback((clip) => {
    activeRef.current = clip;
    setActive(clip);
    setClipCovering(!!clip);
    previewStore.publish({ clipActive: !!clip });
  }, []);

  /** Play film time `t` from `clip`. `play` null keeps whatever was playing playing. */
  const enter = useCallback((clip, t, { play = null, reason = 'seek' } = {}) => {
    const v = videoRef.current;
    if (!v) return false;
    const main = getMainRef.current?.() || null;
    const was = activeRef.current;
    const playing = play ?? (was ? !v.paused : !!(main && !main.paused));
    try { if (main && !main.paused) main.pause(); } catch (_) { /* ignore */ }
    if (was?.url !== clip.url) {
      v.src = clip.url;
      if (main && Number.isFinite(main.volume)) v.volume = main.volume;
    }
    show(clip);
    try { v.currentTime = Math.max(0, t - clip.start); } catch (_) { /* applied once loaded */ }
    if (playing) v.play?.()?.catch?.((e) => logger().debug('content-filter.clip.play-refused', { error: e?.message }));
    if (was?.url !== clip.url) logger().info('content-filter.clip.entered', { ratingKey, start: clip.start, end: clip.end, at: +t.toFixed(2), reason, from: was ? 'clip' : 'stream' });
    return true;
  }, [ratingKey, show]);

  /** Back to the stream at film time `t`. */
  const leave = useCallback((t, { play = null, reason = 'seek' } = {}) => {
    const v = videoRef.current;
    const was = activeRef.current;
    if (!was) return;
    const playing = play ?? !!(v && !v.paused);
    try { v?.pause?.(); } catch (_) { /* ignore */ }
    show(null);
    const main = getMainRef.current?.() || null;
    if (main && Number.isFinite(t)) { try { main.currentTime = t; } catch (_) { /* ignore */ } }
    if (playing) main?.play?.()?.catch?.((e) => logger().debug('content-filter.clip.play-refused', { error: e?.message, on: 'stream' }));
    logger().info('content-filter.clip.left', { ratingKey, start: was.start, end: was.end, at: Number.isFinite(t) ? +t.toFixed(2) : null, reason });
  }, [ratingKey, show]);

  /** The review transport's seek: into a clip when one holds `s`, else the stream. */
  const seek = useCallback((s) => {
    if (!Number.isFinite(s)) return;
    const clip = videoRef.current ? clipAt(clipsRef.current, s, badRef.current) : null;
    if (clip) { enter(clip, s); return; }
    if (activeRef.current) { leave(s); return; }
    const main = getMainRef.current?.();
    if (main) { try { main.currentTime = s; } catch (_) { /* ignore */ } }
  }, [enter, leave]);

  // The clip element: hand on at its end (the next clip, else the stream), drop a clip that fails.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return undefined;
    const onTime = () => {
      const clip = activeRef.current;
      if (!clip) return;
      const t = v.currentTime + clip.start;
      if (!v.ended && t < clip.end - HANDBACK_SEC) return;
      const next = clipAt(clipsRef.current.filter((c) => c.url !== clip.url), t, badRef.current);
      if (next) enter(next, t, { play: true, reason: 'end' });
      else leave(t, { play: true, reason: 'end' });
    };
    const onError = () => {
      const clip = activeRef.current;
      if (!clip) return;
      badRef.current.add(clip.url);
      const t = (Number.isFinite(v.currentTime) ? v.currentTime : 0) + clip.start;
      logger().warn('content-filter.clip.failed', { ratingKey, start: clip.start, end: clip.end, code: v.error?.code ?? null });
      leave(t, { reason: 'error' });
    };
    v.addEventListener('timeupdate', onTime);
    v.addEventListener('ended', onTime);
    v.addEventListener('error', onError);
    return () => {
      v.removeEventListener('timeupdate', onTime);
      v.removeEventListener('ended', onTime);
      v.removeEventListener('error', onError);
    };
  }, [clips.length > 0, enter, leave, ratingKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // While a clip plays, the stream stays paused: the Player starts it on its own (start-up, recovery).
  const guardedRef = useRef({ el: null, fn: null });
  useEffect(() => {
    const main = getMainRef.current?.() || null;
    const g = guardedRef.current;
    if (g.el === main) return;
    g.el?.removeEventListener?.('play', g.fn);
    g.el = main;
    g.fn = () => { if (activeRef.current) { try { main.pause(); } catch (_) { /* ignore */ } logger().debug('content-filter.clip.stream-held'); } };
    main?.addEventListener?.('play', g.fn);
  });
  useEffect(() => () => { const g = guardedRef.current; g.el?.removeEventListener?.('play', g.fn); }, []);

  // The clips went away (another title, the host left): back to the stream where the clip was.
  useEffect(() => {
    if (activeRef.current && !clips.some((c) => c.url === activeRef.current.url)) leave(previewStore.currentTime(), { reason: 'clips-changed' });
  }, [clips, leave]);
  useEffect(() => () => { if (activeRef.current) { setClipCovering(false); previewStore.publish({ clipActive: false }); } }, []);

  const toggle = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play?.()?.catch?.(() => {}); else v.pause();
  }, []);

  const node = useMemo(() => (clips.length ? (
    <video
      ref={videoRef}
      className="cf-review-clip"
      data-active={active ? 'true' : undefined}
      playsInline
      preload="auto"
      onClick={toggle}
      // Over the stream, under the filter's overlay (z-index 50), so blurs and cards cover the clip too.
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', background: 'var(--mantine-color-black)', zIndex: 49, display: active ? 'block' : 'none' }}
    />
  ) : null), [clips.length > 0, active, toggle]); // eslint-disable-line react-hooks/exhaustive-deps

  return { getEl, seek, active: !!active, node };
}
