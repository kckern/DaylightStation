import { createContext, createElement, useContext, useMemo } from 'react';

/**
 * PlaybackSurfaceContext — how the person in front of this Player can act.
 *
 * The Player cannot tell a garage touch screen from a living-room D-pad from
 * an office keypad, and its held card used to offer the same buttons on all of
 * them. The host says which it is:
 *
 *   'touch'   tap targets (fitness, portal, piano tablet)
 *   'pointer' mouse/touch web app with its own transport (MediaApp, admin) — the default
 *   'remote'  D-pad + OK (living room)
 *   'numpad'  dedicated function keys, no OK or arrows (office keypad)
 *   'none'    nobody can press anything here — the Player acts on its own
 *
 * Screens declare it in their config (`input.type`); apps provide it.
 */
export const PLAYBACK_INPUTS = ['touch', 'pointer', 'remote', 'numpad', 'none'];
const DEFAULT_SURFACE = Object.freeze({ input: 'pointer', leveling: false });

const PlaybackSurfaceContext = createContext(DEFAULT_SURFACE);

/** A screen config's `input.type` as a playback input. An undeclared screen has no input. */
export function inputFromScreenType(type) {
  const t = typeof type === 'string' ? type.trim().toLowerCase() : '';
  if (t === 'touch') return 'touch';
  if (t === 'remote' || t === 'gamepad' || t === 'keyboard') return 'remote';
  if (t === 'numpad') return 'numpad';
  return 'none';
}

/** A screen config's loudness leveling (`audio.leveling: true`); anything else is off. */
export function levelingFromScreenConfig(config) {
  return config?.audio?.leveling === true;
}

/**
 * The labels a keypad's own key map gives the keys the Player names
 * (playback toggle, next, back), so on-screen text matches the hardware.
 * @param {Record<string, {label?:string, function?:string, params?:string}>|null} keymap
 * @returns {{toggle?:string, next?:string, back?:string}|null}
 */
export function keyLabelsFromKeymap(keymap) {
  if (!keymap || typeof keymap !== 'object') return null;
  const find = (fn, params) => Object.values(keymap).find((k) => k && k.function === fn
    && (params === undefined || k.params === params) && typeof k.label === 'string' && k.label.trim())?.label.trim();
  const keys = {};
  const toggle = find('playback', 'toggle'); if (toggle) keys.toggle = toggle;
  const next = find('playback', 'next'); if (next) keys.next = next;
  const back = find('escape'); if (back) keys.back = back;
  return Object.keys(keys).length ? keys : null;
}

/**
 * `leveling`: the screen levels loudness (screen config `audio.leveling: true`,
 * lib/audioLeveling.js). Off by default and for every app.
 */
export function PlaybackSurfaceProvider({ input, keys = null, leveling = false, children }) {
  const value = useMemo(
    () => ({ input: PLAYBACK_INPUTS.includes(input) ? input : DEFAULT_SURFACE.input, leveling: leveling === true, ...(keys ? { keys } : {}) }),
    [input, keys, leveling],
  );
  return createElement(PlaybackSurfaceContext.Provider, { value }, children);
}

export function usePlaybackSurface() {
  return useContext(PlaybackSurfaceContext);
}
