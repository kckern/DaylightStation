import React, { useMemo, useEffect, useRef, useCallback, useState } from 'react';
import { DaylightAPI } from '../../../../../frontend/src/lib/api.mjs';
import { useFilterData } from './useFilterData.js';
import { useContentFilter, baseId } from './useContentFilter.js';
import { FilterOverlay } from './FilterOverlay.jsx';
import { filterMode } from './filterMode.js';
import { getChildLogger } from "../../../../../frontend/src/lib/logging/singleton.js";
import { filterSummary, isProvisional, bumperStartWindowSec } from './filterSummary.js';
import { useBumper } from './useBumper.js';
import { previewStore, useTimingDrafts } from './preview/previewStore.js';
import { useSurroundOverride } from "../../../../../__capabilities/playback/browser/surround-override.mjs";
import { getDeviceFilterStore } from '../../../../../__capabilities/playback/browser/sessions/deviceFilterState.js';
import { playableContentId } from '../../../../../__capabilities/playback/browser/sessions/playerSessionBridge.js';
import { useClipStage } from './preview/useClipStage.jsx';

/** A Set that reports every change (the unfiltered-peek ids). */
class PeekSet extends Set {
  constructor(onChange) { super(); this.onChange = onChange; }
  add(v) { const had = this.has(v); super.add(v); if (!had) this.onChange?.(this); return this; }
  delete(v) { const r = super.delete(v); if (r) this.onChange?.(this); return r; }
  clear() { const had = this.size; super.clear(); if (had) this.onChange?.(this); }
}

/** What the shield opens: the filter rail on the right, the filter timeline below. */

export const FILTER_SURROUND = Object.freeze({
  id: 'content-filter',
  definition: {
    // Its own look (preview/contentFilterTheme.scss), not the concert-hall programme.
    theme: 'content-filter',
    regions: {
      right: { module: 'content-filter-rail', width: '28%' },
      bottom: { module: 'content-filter-timeline' },
    },
  },
});

/** Plex part id from a direct-play URL (/library/parts/<id>/...), or null (e.g. a transcode). */
export function partFromSrc(src) {
  const m = String(src || '').match(/\/library\/parts\/(\d+)\//);
  return m ? m[1] : null;
}

let _logger;
const logger = () => (_logger ||= getChildLogger({ component: 'content-filter' }));
// A hold (previewStore `hold`) guards the paused position while the Player starts up: for this long
// after the media element is ready, and never longer than the window in all.
const HOLD_SETTLE_MS = 12000;
const HOLD_WINDOW_MS = 40000;

/**
 * @param {object} args
 * @param {boolean} [args.bumperHeld] - hold the opening bumper back (the provenance
 *   handoff is still covering the opening); it shows once released, if still near the start
 */
export function useMediaVideoPresentation({ media, isPlex, getMediaEl: getStreamEl, bumperHeld = false }) {
  // --- Content filter: on by default for certified titles; ?filter=0 off, ?filter=1 forced on ---
  const search = typeof window !== 'undefined' ? window.location.search : '';
  const forcedOff = filterMode({ search, certification: null, status: 'idle' }).reason === 'forced-off';
  const filterContentId = (isPlex && !forcedOff)
    ? (media?.assetId || media?.key || media?.plex || null)
    : null;
  // Admin review's clips (useClipStage): while one plays, the filter and the review transport act on
  // it, on the film's timeline. Everywhere else there are none and this is the stream's element.
  const clipStage = useClipStage({ ratingKey: filterContentId ? String(filterContentId).replace(/^plex:/, '') : null, getMediaEl: getStreamEl });
  const getMediaEl = clipStage.getEl;
  const { data: filterData, status: filterStatus, reload: reloadFilterData } = useFilterData(filterContentId, { enabled: !!filterContentId });
  const mode = filterMode({ search, certification: filterData?.certification ?? null, status: filterStatus,
    force: filterContentId && previewStore.isForced(filterContentId) ? 'on' : null });
  const filterEnabled = mode.enabled;
  // Unfiltered peek: ids the preview asked to play once unfiltered. useContentFilter
  // reads it each tick and removes an id once playback passes that item's out.
  // The peek set tells the preview store when a peek starts and ends, so a host (Admin review) can
  // show "Unfiltered" exactly while the part plays unfiltered, not on a guessed timer.
  const bypassRef = useRef(null);
  if (!bypassRef.current) bypassRef.current = new PeekSet((set) => previewStore.publish({ peeking: set.size ? [...set][0] : null }));
  // A peek belongs to the title it was asked on: a new title starts with none.
  useEffect(() => { bypassRef.current.clear(); }, [filterContentId]);
  const loggedRef = useRef(null);
  useEffect(() => {
    if (!filterContentId || mode.reason === 'loading') return;
    const key = `${filterContentId}:${mode.enabled}`;
    if (loggedRef.current === key) return;
    loggedRef.current = key;
    logger().info(mode.enabled ? 'content-filter.default.on' : 'content-filter.default.off', { contentId: filterContentId, reason: mode.reason });
  }, [filterContentId, mode.enabled, mode.reason]);
  const clipSeek = clipStage.seek;
  const filterTransport = useMemo(() => ({ seek: (s) => clipSeek(s) }), [clipSeek]);
  // Admin review's unsaved timing (null everywhere else): the preview plays the dragged edges.
  const previewDrafts = useTimingDrafts();
  const { activeOverlays: filterOverlays, activeCard: filterCard, effectiveCues: filterCues, filterActive, lastFired } = useContentFilter({
    getMediaEl,
    transport: filterTransport,
    edl: filterData?.edl,
    profile: filterData?.profile,
    override: filterData?.override,
    part: partFromSrc(media?.mediaUrl || media?.url || getStreamEl?.()?.currentSrc),
    enabled: filterEnabled && !!filterData?.edl,
    bypass: bypassRef.current,
    drafts: previewDrafts,
  });

  // Viewer chrome (spec §2): the opening bumper and the filter-active badge. The
  // badge also shows (regardless of URL flags, except ?filter=0) when the filter data failed to load, crossed out, so an
  // absent filter never passes for an active one.
  const hasEdl = !!filterData?.edl;
  const filterSummaryLine = useMemo(() => filterSummary(filterCues), [filterCues]);
  const provisional = useMemo(
    () => isProvisional(filterCues, filterData?.certification ?? filterData?.edl?.certification),
    [filterCues, filterData],
  );
  const bumperWindowSec = useMemo(() => bumperStartWindowSec(filterCues), [filterCues]);
  const bumperShown = useBumper({ getMediaEl: getStreamEl, enabled: filterEnabled && hasEdl && !bumperHeld, startWindowSec: bumperWindowSec });
  const badgeState = filterStatus === 'failed' ? 'failed' : (provisional ? 'provisional' : 'certified');
  const showChrome = !!filterContentId && ((filterEnabled && hasEdl) || filterStatus === 'failed');

  // Art for title/skip cards, via the Plex image proxy. The proxy keys on the
  // bare ratingKey — filterContentId carries a `plex:` prefix (it's the mediaKey),
  // which 404s the proxy and would blank every card's poster/background/logo. Strip
  // it (mirrors FilterPoc). Cards degrade per-image when a title lacks an art asset.
  // The server picks the logo (selected, else a wide-enough alternative, else none); if that
  // call fails the cards use the proxy URLs directly.
  const defaultCardArt = useMemo(() => {
    if (!filterContentId) return null;
    const rk = String(filterContentId).replace(/^plex:/, '');
    const base = `/api/v1/proxy/plex/library/metadata/${rk}`;
    return { poster: `${base}/thumb`, background: `${base}/art`, logo: `${base}/clearLogo` };
  }, [filterContentId]);
  const [fetchedCardArt, setFetchedCardArt] = useState(null);
  useEffect(() => {
    setFetchedCardArt(null);
    if (!filterContentId || !filterEnabled || !hasEdl) return undefined;
    const rk = String(filterContentId).replace(/^plex:/, '');
    const controller = new AbortController();
    DaylightAPI(`/api/v1/content-filter/${encodeURIComponent(rk)}/art`, {}, 'GET', { signal: controller.signal })
      .then((a) => { if (!controller.signal.aborted && a && 'source' in a) setFetchedCardArt({ contentId: filterContentId, art: { poster: a.poster, background: a.background, logo: a.logo } }); })
      .catch((error) => { if (!controller.signal.aborted) logger().warn('content-filter.art.fetch-failed', { rk, error: error?.message }); });
    return () => controller.abort();
  }, [filterContentId, filterEnabled, hasEdl]);
  const filterCardArt = fetchedCardArt && fetchedCardArt.contentId === filterContentId ? fetchedCardArt.art : defaultCardArt;

  // --- Preview surround: publish live state; bind the transport and actions ---
  const ratingKey = filterContentId ? String(filterContentId).replace(/^plex:/, '') : null;
  const certification = filterData?.certification ?? filterData?.edl?.certification ?? null;
  const surround = useSurroundOverride();
  const surroundOpen = surround.open;
  const surroundClose = surround.close;
  const cuesRef = useRef(filterCues);
  cuesRef.current = filterCues;
  const ratingKeyRef = useRef(ratingKey);
  ratingKeyRef.current = ratingKey;
  const closeRef = useRef(surroundClose);
  closeRef.current = surroundClose;

  useEffect(() => {
    previewStore.publish({
      ratingKey,
      title: media?.title ?? null,
      cues: filterCues,
      scenes: filterData?.edl?.scenes || [],
      certification,
      summary: filterSummaryLine,
      override: filterData?.override ?? null,
      profile: filterData?.profile ?? null,
      lastFired,
      filterActive,
    });
  }, [ratingKey, media?.title, filterCues, filterData, certification, filterSummaryLine, lastFired, filterActive]);

  // Tell the fleet (snapshot.filter) whether this screen is filtering the film it plays. Not while
  // loading (the previous state stands); cleared when there is no title or no filter data for it.
  const screenProfile = filterData?.profile?.name ?? null;
  const screenLevel = filterData?.certification?.level ?? filterData?.edl?.certification?.level ?? 'none';
  const screenPart = partFromSrc(media?.mediaUrl || media?.url || getStreamEl?.()?.currentSrc);
  const screenOn = filterEnabled && hasEdl;
  // Exactly what the session bridge reports as currentItem.contentId, so the remote can match them.
  const screenContentId = filterContentId ? playableContentId(media) : null;
  useEffect(() => {
    const store = getDeviceFilterStore();
    if (filterStatus === 'loading') return;
    if (!screenContentId || filterStatus === 'none') { store.set(null); return; }
    const state = { contentId: screenContentId, on: screenOn, profile: screenProfile, level: screenLevel, part: screenPart };
    store.set(state);
    logger().debug('content-filter.screen-state.published', state);
  }, [screenContentId, filterStatus, screenOn, screenProfile, screenLevel, screenPart]);
  useEffect(() => () => getDeviceFilterStore().set(null), []);

  const closeSurround = useCallback(() => {
    if (!previewStore.getSnapshot().open) return;
    closeRef.current?.();
    previewStore.publish({ open: false });
    logger().info('content-filter.surround.closed', { ratingKey: ratingKeyRef.current });
  }, []);

  const openSurround = useCallback(() => {
    if (previewStore.getSnapshot().open) { closeSurround(); return; }
    if (surroundOpen(FILTER_SURROUND) === false) {
      logger().info('content-filter.surround.open-refused', { ratingKey: ratingKeyRef.current });
      return;
    }
    previewStore.publish({ open: true });
    logger().info('content-filter.surround.opened', { ratingKey: ratingKeyRef.current });
  }, [surroundOpen, closeSurround]);

  // hold(at): keep the film paused at `at` seconds until the viewer plays it (the Admin review
  // arrives with a part in hand). The element may not exist yet, a seek made before its metadata
  // loads is lost, and the Player starts the film itself once it can (more than once: measured
  // 2026-11-22, a start 4 s after the first), so for a short start-up window the hold re-applies
  // the position and the pause. Any play the viewer asks for ends it: the store's play / togglePlay,
  // or a press on the player itself. It outlives a re-bind.
  const holdRef = useRef(null);
  const getElRef = useRef(getMediaEl);
  getElRef.current = getMediaEl;
  const getStreamElRef = useRef(getStreamEl);
  getStreamElRef.current = getStreamEl;
  const release = useCallback(() => {
    const h = holdRef.current;
    if (!h) return;
    holdRef.current = null;
    clearInterval(h.timer);
    h.el?.removeEventListener?.('play', h.enforce);
    h.el?.removeEventListener?.('pointerdown', h.end);
  }, []);
  const hold = useCallback((at) => {
    release();
    const h = { timer: null, el: null, readyAt: null, at: Number.isFinite(at) ? at : null, started: Date.now() };
    holdRef.current = h;
    h.end = () => { if (holdRef.current === h) release(); };
    h.enforce = () => {
      const el = h.el;
      if (!el || holdRef.current !== h) return;
      try {
        if (h.at != null && el.readyState >= 1 && Math.abs((el.currentTime || 0) - h.at) > 1) el.currentTime = h.at;
        if (!el.paused) { el.pause?.(); logger().debug('content-filter.hold.paused', { at: h.at }); }
      } catch (_) { /* ignore */ }
    };
    const tick = () => {
      if (holdRef.current !== h) return;
      const el = getElRef.current?.() || null;
      if (el !== h.el) {
        h.el?.removeEventListener?.('play', h.enforce);
        h.el?.removeEventListener?.('pointerdown', h.end);
        h.el = el; h.readyAt = null;
        el?.addEventListener?.('play', h.enforce);
        el?.addEventListener?.('pointerdown', h.end);
      }
      h.enforce();
      if (el && el.readyState >= 1 && h.readyAt == null) h.readyAt = Date.now();
      // Over once the element has been ready for the settle time, or never became ready.
      if ((h.readyAt != null && Date.now() - h.readyAt > HOLD_SETTLE_MS) || Date.now() - h.started > HOLD_WINDOW_MS) release();
    };
    h.timer = setInterval(tick, 150);
    logger().debug('content-filter.hold', { at: h.at });
    tick();
  }, [release]);
  useEffect(() => release, [release]);

  const unbindRef = useRef(null);
  useEffect(() => {
    const seek = (s) => {
      logger().debug('content-filter.seek', { to: +s.toFixed(2) });
      filterTransport.seek(s);
    };
    const play = () => {
      release();
      const el = getMediaEl?.();
      const refused = (e) => logger().debug('content-filter.seek.play-refused', { error: e?.message });
      try { el?.play?.()?.catch?.(refused); } catch (e) { refused(e); }
    };
    const unbind = previewStore.bind({
      position: () => { const t = getMediaEl?.()?.currentTime; return Number.isFinite(t) ? t : null; },
      // The film's length: the stream's, also while a review clip plays.
      duration: () => { const d = getStreamElRef.current?.()?.duration; return Number.isFinite(d) && d > 0 ? d : null; },
      streamEl: () => getStreamElRef.current?.() ?? null,
      seek,
      play,
      hold,
      pause: () => { const el = getMediaEl?.(); if (el && !el.paused) el.pause?.(); },
      togglePlay: () => {
        const el = getMediaEl?.();
        if (!el) return null;
        release();
        if (el.paused) { play(); logger().debug('content-filter.toggle-play', { to: 'playing' }); return 'playing'; }
        el.pause?.(); logger().debug('content-filter.toggle-play', { to: 'paused' });
        return 'paused';
      },
      // `seek: false` lifts the filter where the film is (Admin review's in-place peek, owner 2026-11-30).
      peek: (id, { seek = true } = {}) => {
        const items = cuesRef.current.filter((c) => c.id === id || c.scene === id || c.subject === id || baseId(c.id) === id);
        if (!items.length) { logger().warn('content-filter.peek.unknown', { id }); return; }
        bypassRef.current.add(id);
        const start = Math.min(...items.map((c) => c.in));
        logger().info('content-filter.peek', { id, in: +start.toFixed(2), seek });
        if (seek) previewStore.jumpToCue({ in: start });
      },
      unpeek: () => { bypassRef.current.clear(); },
      refresh: () => reloadFilterData(),
      close: closeSurround,
    });
    unbindRef.current = unbind;
    return unbind;
  }, [filterTransport, getMediaEl, reloadFilterData, closeSurround, hold, release]);

  // The host closed the surround on its own (e.g. it was replaced): follow it.
  const hostOpenRef = useRef(surround.isOpen);
  useEffect(() => {
    const was = hostOpenRef.current;
    hostOpenRef.current = surround.isOpen;
    if (was && !surround.isOpen && previewStore.getSnapshot().open) {
      previewStore.publish({ open: false });
      logger().info('content-filter.surround.closed', { ratingKey: ratingKeyRef.current, by: 'host' });
    }
  }, [surround.isOpen]);

  // Player gone: close an open surround and empty the store.
  useEffect(() => () => {
    if (previewStore.getSnapshot().open) closeRef.current?.();
    unbindRef.current?.reset?.(); // only if this player still owns the store
  }, []);

  const filterOverlay = showChrome && (
        <FilterOverlay
          activeOverlays={filterOverlays}
          activeCard={filterCard}
          theme={filterData?.profile?.theme || undefined}
          art={filterCardArt}
          bumper={bumperShown ? { summary: filterSummaryLine } : null}
          badge={{ state: badgeState, active: filterActive, onOpen: surround.available === false || badgeState === 'failed' ? undefined : openSurround }}
        />
      );
  return {
    // The review clip goes under the filter's overlay, so its effects cover the clip as they do the stream.
    overlay: clipStage.node ? <>{clipStage.node}{filterOverlay || null}</> : filterOverlay,
  };
}
