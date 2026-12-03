// frontend/src/modules/Surround/SurroundHost.jsx
//
// SurroundHost — the seam wrapper. It is mounted around the legacy `Player` at
// the two places playback actually starts (`ScreenPlayer` for WS/URL-triggered
// playback, `MenuStack` for menu-selected playback) and decides, per item,
// whether that player gets a programme frame around it.
//
// THE ONE RULE
// ------------
// The surround can never be the reason something will not play. Every path that
// is not "this item is enriched AND the screen allows it AND the frame rendered
// without throwing" renders `children` inside a shell that generates NO BOX —
// `display: contents`, no class, no attributes — so an un-enriched page lays out
// exactly as a bare player does. That is asserted in the spec, not assumed.
//
// WHY A NO-BOX SHELL AND NOT "NO WRAPPER AT ALL"
// ---------------------------------------------
// The host learns an item is enriched from a poll, i.e. AFTER the player is
// already mounted. The original design rendered `children` bare and then moved
// them inside the frame — a different depth in the React tree, which is a
// remount, which reloads the <video>: one audible restart about a second into
// every enriched item. `children` now sit at ONE fixed depth for the whole
// session (SurroundStage → SurroundFrame → shell → media box), so engaging or
// dropping the frame is a style change, never a re-parenting.
//
// WHY POLLING
// -----------
// `Player` publishes nothing; it exposes an imperative handle. The established
// way to read it is a poll — `publishers/usePlayerSessionBinding.js` +
// `playerSessionBridge.js` do exactly this at 1 Hz for fleet-view session state.
// This host copies that cadence. A queue advance is therefore visible within a
// second, which is well inside the gap between two segments of anything.
//
// WHERE THE CLOCK LIVES
// ---------------------
// In `SurroundStage`, which is now mounted for every item (constant depth) but
// runs its clock only while the frame is on: when inactive it is handed a
// media-element getter that returns null, so nothing is attached, no rVFC loop
// runs and no 10 Hz React sampling happens. An un-enriched item costs the 1 Hz
// poll and the clock's idle supervisor, and nothing else.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import getLogger from "../../../../frontend/src/lib/logging/Logger.js";
import { useMediaClockState } from "../player-support/useMediaClock.js";
import SurroundFrame from "./SurroundFrame.jsx";
import { resolveContentId, railContentId } from "./segments.js";
import { useSurroundSetting, SURROUND_OFF } from "./SurroundSettingContext.js";
import { definitionModules } from "./surroundHostModules.js";
import { SurroundOverrideContext } from "./surroundOverride.js";
import { clipContext, clipKey } from "./clipContext.js";
// Side-effect import: registers segment-map / cue-ticker / composer-card, so
// neither seam needs a registration call of its own.


/** Matches the session bridge's 1 Hz cadence. */
const DEFAULT_POLL_MS = 250;
/**
 * How often the clip context is re-read under an unchanged item. The poll above
 * is fast so an item change (Next) is seen within a quarter second and the
 * frame's curtain can cover it; the clip context is NOT re-read at that rate,
 * because it reads the Player's queue snapshot, a deep copy of every queue item.
 * It is read on every item change, and otherwise this often (an Up Next edit).
 */
const CLIP_REFRESH_MS = 2000;

/** Handed to the clock while the frame is off: attaches to nothing, ticks nothing. */
const NO_MEDIA = () => null;

/** The backend omits the key entirely when there is no sidecar — test truthiness. */
function resolveSurround(item) {
  const s = item && typeof item === 'object' ? item.surround : null;
  return (s && typeof s === 'object' && !Array.isArray(s)) ? s : null;
}

/**
 * The picture's OWN shape, read off the media element, for a work whose corpus
 * declares none. Snapped to 4 / 3 or 16 / 9 when within 3% (encoders round
 * 960x720 to 960x714), else the exact ratio. null until the element knows its
 * size. Polled rather than subscribed: the Player swaps the element under the
 * host (a new item, a remount), and a poll needs no re-binding to follow it.
 */
export function pictureAspectOf(width, height) {
  if (!(width > 0) || !(height > 0)) return null;
  const r = width / height;
  if (Math.abs(r - 4 / 3) / (4 / 3) < 0.03) return '4 / 3';
  if (Math.abs(r - 16 / 9) / (16 / 9) < 0.03) return '16 / 9';
  return `${Math.round(width)} / ${Math.round(height)}`;
}

function usePictureAspect(getMediaEl, active, logger, contentId) {
  const [aspect, setAspect] = useState(null);
  const getRef = useRef(getMediaEl);
  getRef.current = getMediaEl;
  useEffect(() => {
    if (!active) { setAspect(null); return undefined; }
    const read = () => {
      let el = null;
      try { el = getRef.current?.() ?? null; } catch (_) { el = null; }
      const next = pictureAspectOf(Number(el?.videoWidth) || 0, Number(el?.videoHeight) || 0);
      if (next == null) return;
      setAspect((prev) => {
        if (prev !== next) logger.debug('surround.picture-aspect', { contentId, aspect: next, from: prev });
        return next;
      });
    };
    read();
    const timer = setInterval(read, 500);
    return () => clearInterval(timer);
  }, [active, contentId, logger]);
  return aspect;
}

/**
 * Clock owner and per-item lifecycle. Mounted for EVERY item — enriched or not —
 * because it sits on the path down to `children` and that path must never change
 * shape. `active` is what turns the frame and the clock on; the per-item logs are
 * keyed on `contentId` by effect dependency rather than by a React `key`, because
 * a `key` here would remount the player on every queue advance.
 */
function SurroundStage({ contentId, surround, active, mode, logger, getMediaEl, getPlayerHandle, children }) {
  const { position, duration, playing, seeking } = useMediaClockState({
    getMediaEl: active ? getMediaEl : NO_MEDIA,
    contentId,
    logger,
  });

  const pictureAspect = usePictureAspect(getMediaEl, active, logger, contentId);

  useEffect(() => {
    if (!active) return undefined;
    const startedAt = Date.now();
    logger.info('surround.mount', {
      contentId,
      surroundId: surround?.id ?? null,
      mode,
      modules: definitionModules(surround?.definition),
    });
    return () => {
      logger.info('surround.unmount', {
        contentId,
        surroundId: surround?.id ?? null,
        // Wall-clock seconds the frame was on screen — not playhead progress, so
        // a paused-and-abandoned item reads as the long session it really was.
        watchedSec: Math.round((Date.now() - startedAt) / 1000),
      });
    };
    // One pair per (item, active) span. `surround` is stable for the life of an
    // item, so it is deliberately not a dependency.
  }, [active, contentId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!active) return undefined;
    const handler = (e) => {
      const t = e?.detail?.seconds;
      if (!Number.isFinite(t)) return;
      const targetId = e?.detail?.contentId;
      if (targetId && contentId && String(targetId) !== String(contentId)) {
        const handle = getPlayerHandle?.();
        if (handle?.seekToItem) {
          handle.seekToItem(targetId, t);
          return;
        }
      }
      const el = getMediaEl?.();
      if (el) el.currentTime = t;
    };
    document.addEventListener('surround-seek', handler);
    return () => document.removeEventListener('surround-seek', handler);
  }, [active, getMediaEl, getPlayerHandle, contentId, logger]);

  // A module asks for a queue move (the clip band's Up next, tapped or
  // clicked). `step` is how many entries ahead: more than one when a break sits
  // between this clip and the one the band names. The handle's advance goes
  // through the change curtain like any other queue move.
  useEffect(() => {
    if (!active) return undefined;
    const handler = (e) => {
      const step = Number(e?.detail?.step);
      if (!Number.isInteger(step) || step < 1) return;
      const handle = getPlayerHandle?.();
      if (typeof handle?.advance !== 'function') {
        logger.warn('surround.advance.no-handle', { contentId, step });
        return;
      }
      logger.info('surround.advance', { contentId, step, source: e?.detail?.source ?? null });
      handle.advance(step);
    };
    document.addEventListener('surround-advance', handler);
    return () => document.removeEventListener('surround-advance', handler);
  }, [active, getPlayerHandle, contentId, logger]);

  // Every queue move goes through the frame's curtain first (curtain.js): it
  // shuts, THEN the Player advances, so nothing changes in view. Stable
  // identity; with no frame installed it is a straight pass-through.
  const advanceGateRef = useRef(null);
  const advanceGate = useCallback((go) => {
    if (advanceGateRef.current) advanceGateRef.current(go);
    else go();
  }, []);

  const onModuleError = (error) => {
    logger.error('surround.render.error', {
      contentId,
      surroundId: surround?.id ?? null,
      error: String(error?.message ?? error),
    });
  };

  // THE FRAME OWNS THE CHROME: while the surround is active for this item, the
  // Player it wraps always renders the focused/minimal shader — no dispatch
  // parameter required, and no exception for whatever shader the launch path
  // asked for. `cloneElement` preserves `children`'s type and key, so this is a
  // prop update on the existing element, never a remount (constant depth, see
  // module header). Inactive/un-enriched items pass `children` through
  // untouched, so nothing about today's shader behaviour changes for them.
  //
  // MEMOIZED, because this stage re-renders at the clock's rate (~10 Hz) for
  // the modules, and a fresh clone per render is a new element, which React
  // re-renders. The Player is large and not memoized: cloning per tick made it
  // re-render ten times a second for the whole piece, which on the
  // living-room Shield took render fps from ~51 to ~30 (2026-12-02).
  //
  // NO UPSCALE EFFECTS IN THE FRAME. The Player's upscale effects put a CSS
  // blur (or a CRT canvas) on a small source drawn larger; either one takes
  // every frame off the Shield's cheap video path, and the framed picture is
  // drawn smaller than full screen anyway (videoPath.js).
  const framedChildren = useMemo(() => (active && React.isValidElement(children)
    ? React.cloneElement(children, { forceShader: 'focused', forceUpscaleEffects: 'none', advanceGate })
    : children), [active, children, advanceGate]);

  return (
    <SurroundFrame
      active={active}
      data={surround}
      contentId={contentId}
      position={position}
      duration={duration}
      playing={playing}
      seeking={seeking}
      pictureAspect={pictureAspect}
      logger={logger}
      onModuleError={onModuleError}
      advanceGateRef={advanceGateRef}
    >
      {framedChildren}
    </SurroundFrame>
  );
}

SurroundStage.propTypes = {
  contentId: PropTypes.string,
  surround: PropTypes.object,
  active: PropTypes.bool,
  mode: PropTypes.string,
  logger: PropTypes.object.isRequired,
  getMediaEl: PropTypes.func.isRequired,
  getPlayerHandle: PropTypes.func,
  children: PropTypes.node,
};

/**
 * @param {object} props
 * @param {() => (object|null)} props.getPlayerHandle — returns the Player's
 *   imperative handle (or null). Called on every poll, so an inline arrow over a
 *   ref is fine and expected.
 * @param {string|object} [props.contentId] — what the SEAM was asked to play
 *   (`play` / `queue`). Used only to correlate logs before the first poll lands;
 *   the poll remains the source of truth for what is actually on screen.
 * @param {object} [props.logger] — override for the host logger. Tests inject a
 *   spy; production leaves it undefined and gets the durable session child.
 * @param {number} [props.pollMs]
 * @param {React.ReactNode} props.children — the player.
 */
export default function SurroundHost({
  getPlayerHandle,
  contentId = null,
  logger = null,
  pollMs = DEFAULT_POLL_MS,
  children,
}) {
  const mode = useSurroundSetting();

  // Created once. `sessionLog: true` lives HERE and nowhere below: the frame and
  // every module re-child from this logger and inherit it, and re-declaring it
  // would double-open the backend session file.
  const hostLogger = useMemo(
    () => logger ?? getLogger().child({ app: 'surround', component: 'surround-host', sessionLog: true }),
    [logger],
  );

  // Latest-ref so a fresh inline closure never restarts the poll.
  const getHandleRef = useRef(getPlayerHandle);
  getHandleRef.current = getPlayerHandle;

  const readHandle = () => {
    try {
      return getHandleRef.current?.() ?? null;
    } catch (_) {
      return null;
    }
  };

  const disabled = mode === SURROUND_OFF;

  const [current, setCurrent] = useState({ contentId: null, surround: null, clip: null });

  useEffect(() => {
    if (disabled) {
      // The most valuable line in the feature is the one explaining why NOTHING
      // happened: "configured off" and "no sidecar" look identical from outside.
      hostLogger.debug('surround.disabled', { contentId: null, mode });
      return undefined;
    }

    // Tracked outside React state so the poll can compare without re-subscribing.
    let seen = { contentId: null, surroundId: null, clip: '' };
    let clipReadAt = 0;
    // The ITEM's own identity. Not `contentId`: every clip of one concert
    // shares the concert's rail id, so two clips of the same concert are the
    // same contentId and only this tells them apart.
    let seenItem = null;

    const read = () => {
      const handle = readHandle();
      let item = null;
      try {
        item = handle?.getNowPlaying?.()?.item ?? null;
      } catch (_) {
        item = null;
      }
      const surround = resolveSurround(item);
      // Not `resolveContentId` alone: on a container the item's own id may be
      // the container's, and the rail matches segments on the PART's.
      // `railContentId` prefers the queue's own pairing and falls back to the id.
      const nextId = railContentId(item, surround);
      const surroundId = surround?.id ?? null;
      // A clip (an item playing only its `segment` window) also carries where
      // it sits in the queue and what plays next, which can change under the
      // same item (an Up Next edit), so it is part of what "changed" means.
      const same = nextId === seen.contentId && surroundId === seen.surroundId;
      const itemId = item?.id ?? item?.contentId ?? null;
      const itemChanged = itemId !== seenItem;
      seenItem = itemId;
      const now = Date.now();
      if (same && !itemChanged && now - clipReadAt < CLIP_REFRESH_MS) return;
      clipReadAt = now;
      const clip = surround ? clipContext(item, handle) : null;
      const clipSeen = clipKey(clip);
      if (same) {
        if (clipSeen === seen.clip) return;
        seen = { ...seen, clip: clipSeen };
        setCurrent((prev) => ({ ...prev, clip }));
        return;
      }

      hostLogger.debug('surround.item-change', {
        contentId: nextId,
        from: seen.contentId,
        to: nextId,
        enriched: !!surround,
        surroundId,
      });
      seen = { contentId: nextId, surroundId, clip: clipSeen };
      // New object only on a real change — the surround reference is therefore
      // stable for the life of the item, which is what keeps the frame's payload
      // memo from rebuilding on every 10 Hz tick.
      setCurrent({ contentId: nextId, surround, clip });
    };

    read();
    const timer = setInterval(read, pollMs > 0 ? pollMs : DEFAULT_POLL_MS);
    return () => clearInterval(timer);
    // `readHandle` reads through a ref, so it is deliberately not a dependency.
  }, [disabled, pollMs, hostLogger, mode]);  

  // The frame is on for exactly one reason: the backend attached a payload to
  // the item, and the screen did not say 'off'.
  // An open override (caller-supplied data, e.g. the content-filter shield)
  // wins over the item's own surround while open.
  const [override, setOverride] = useState(null);
  // A clip rides on the payload as `data.clip`, beside everything else a
  // module reads, so no module needs a prop the contract does not have. The
  // frame draws the definition's `clip:` regions while it is set.
  const itemData = useMemo(
    () => (current.surround && current.clip ? { ...current.surround, clip: current.clip } : current.surround),
    [current.surround, current.clip],
  );
  const frameData = override ?? itemData;
  const active = !disabled && !!frameData;

  const overrideApi = useMemo(() => ({
    open: (data) => {
      if (!data || typeof data !== 'object') return false;
      if (disabled) {
        hostLogger.debug('surround.override.refused', { surroundId: data.id ?? null, mode });
        return false;
      }
      hostLogger.info('surround.override.open', { surroundId: data.id ?? null });
      setOverride(data);
      return true;
    },
    close: () => {
      setOverride((prev) => {
        if (prev) hostLogger.info('surround.override.close', { surroundId: prev.id ?? null });
        return null;
      });
    },
    isOpen: !!override,
    available: !disabled,
  }), [hostLogger, override, disabled, mode]);

  // A new item (seam id or polled id) ends any on-demand surround.
  const idKey = `${contentId == null ? '' : JSON.stringify(contentId)}|${current.contentId ?? ''}`;
  const lastIdKey = useRef(idKey);
  useEffect(() => {
    if (lastIdKey.current === idKey) return;
    const [prevSeam, prevPolled] = lastIdKey.current.split('|');
    const [nextSeam] = idKey.split('|');
    lastIdKey.current = idKey;
    // The first poll resolving null -> id is not an item change.
    if (prevPolled === '' && prevSeam === nextSeam) return;
    setOverride(null);
  }, [idKey]);

  // The seam's id is a hint for log correlation only, and only until the poll
  // resolves the real one.
  const seamId = useMemo(() => resolveContentId(contentId), [contentId]);

  return (
    <SurroundOverrideContext.Provider value={overrideApi}>
    <SurroundStage
      contentId={current.contentId ?? seamId}
      surround={frameData}
      active={active}
      mode={mode}
      logger={hostLogger}
      getMediaEl={() => readHandle()?.getMediaElement?.() ?? null}
      getPlayerHandle={readHandle}
    >
      {children}
    </SurroundStage>
    </SurroundOverrideContext.Provider>
  );
}

SurroundHost.propTypes = {
  getPlayerHandle: PropTypes.func,
  contentId: PropTypes.oneOfType([PropTypes.string, PropTypes.number, PropTypes.object]),
  logger: PropTypes.object,
  pollMs: PropTypes.number,
  children: PropTypes.node,
};
