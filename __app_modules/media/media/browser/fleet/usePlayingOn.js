// fleet/usePlayingOn.js
// Addendum item 5 (2026-11-26): already playing is shown. An item that is on
// a screen right now reads "On <screen>" wherever it appears — search rows,
// tiles, the info view — and offers Pause / Open instead of a fresh ▶. PLAY
// there is the explicit "Start over on <screen>", nothing else.
//
// Read from the fleet's live device state (the same entries the picker and
// the handle read); the commands go to that screen's SessionController (the
// one PeekPanel uses). Pause / Resume and Stop are intents in PeekProvider's
// store (peek/intent.js): `paused` is the asked state until the screen
// reports it, and `cue` carries the words of the gap ("Pausing Office…",
// "Office is still playing", "Office didn't stop"). A screen being stopped
// from here is not "on" while that stop is open. Safe outside the providers:
// no fleet, no answer.
import { useCallback, useContext, useEffect, useReducer } from 'react';
import { FleetContext } from "./FleetProvider.jsx";
import { PeekContext } from "../peek/PeekContext.js";
import { NavContext } from "../shell/navContext.js";
import { deviceName } from "./deviceDisplay.js";
import { playStateOf } from "../peek/intentControls.js";
import { intentCue, intentWords } from "../peek/intent.js";
import mediaLog from "../logging/mediaLog.js";

const ON_STATES = new Set(['playing', 'paused', 'buffering', 'stalled']);

/**
 * Pure: the screen (not this device) currently playing or paused on `contentId`.
 * `intentFor(deviceId, control)` (the intent store's view) overlays what was
 * asked: the play/pause intent sets `paused`, an open stop hides the screen.
 * @returns {{ deviceId: string, name: string, state: string, paused: boolean,
 *   cue: string|null, intent: string }|null}
 */
export function playingOnScreen({ contentId, devices = [], entryFor, localId = null, intentFor = null }) {
  if (!contentId || typeof entryFor !== 'function') return null;
  for (const device of devices) {
    if (!device?.id || device.isLocal === true || device.id === localId) continue;
    const entry = entryFor(device.id);
    const snap = entry && !entry.offline && !entry.isStale ? entry.snapshot : null;
    if (!snap || !ON_STATES.has(snap.state) || snap.currentItem?.contentId !== contentId) continue;
    const stop = intentFor?.(device.id, 'stop') ?? null;
    if (stop?.showIntent) continue;
    const play = intentFor?.(device.id, 'playState') ?? null;
    const shown = play?.showIntent ? play.value : playStateOf(snap.state);
    const words = stop?.state === 'contradicted' ? intentWords(stop) : (intentWords(play) ?? intentCue(play));
    return {
      deviceId: device.id, name: deviceName(device, device.id), state: snap.state,
      paused: shown === 'paused', cue: words ?? null, intent: play?.state ?? 'idle',
    };
  }
  return null;
}

export function usePlayingOn() {
  const fleet = useContext(FleetContext);
  const peek = useContext(PeekContext);
  const nav = useContext(NavContext);
  const store = fleet?.store ?? null;
  const devices = fleet?.devices ?? [];
  const localId = fleet?.identity?.deviceId ?? null;
  const intents = peek?.intents ?? null;
  const [, force] = useReducer((n) => n + 1, 0);
  useEffect(() => (store?.subscribeAll ? store.subscribeAll(force) : undefined), [store]);
  // Re-render as any screen's intent moves (pending → closed / words).
  const deviceKey = devices.map((d) => d?.id).filter(Boolean).join('|');
  useEffect(() => {
    if (!intents?.subscribe || !deviceKey) return undefined;
    const unsubs = deviceKey.split('|').map((id) => intents.subscribe(id, force));
    return () => unsubs.forEach((unsub) => unsub?.());
  }, [intents, deviceKey]);

  const playingOnFor = useCallback((contentId) => playingOnScreen({
    contentId, devices, localId, entryFor: (id) => store?.getEntry?.(id) ?? null,
    intentFor: intents ? (id, control) => intents.view(id, control) : null,
  }), [devices, localId, store, intents]);

  const command = useCallback((on, action, contentId = null) => {
    const transport = peek?.getController?.(on.deviceId)?.transport;
    mediaLog.playingOnCommand({ deviceId: on.deviceId, action, contentId });
    const invoke = action === 'startOver' ? transport?.restartCurrent : transport?.[action];
    if (typeof invoke !== 'function') {
      mediaLog.playingOnFailed({ deviceId: on.deviceId, action, error: 'unsupported' });
      return Promise.resolve({ ok: false, code: 'UNSUPPORTED' });
    }
    const failed = (error) => {
      mediaLog.playingOnFailed({ deviceId: on.deviceId, action, error: error?.message ?? String(error) });
      return { ok: false, error: error?.message };
    };
    try { return Promise.resolve(invoke()).catch(failed); } catch (error) { return Promise.resolve(failed(error)); }
  }, [peek]);

  /** Pause, or resume when that screen is paused — from the open intent, not
   *  the `on` the caller holds, so two quick taps send pause then play. */
  const toggle = useCallback((on, contentId) => {
    const transport = peek?.getController?.(on.deviceId)?.transport;
    if (typeof transport?.toggle === 'function') return command(on, 'toggle', contentId);
    return command(on, on.paused ? 'play' : 'pause', contentId);
  }, [command, peek]);
  /** Stop that screen (`opts` rides the command, e.g. `{ keepMusic }`). */
  const stop = useCallback((on, contentId, opts) => {
    const transport = peek?.getController?.(on.deviceId)?.transport;
    mediaLog.playingOnCommand({ deviceId: on.deviceId, action: 'stop', contentId });
    if (typeof transport?.stop !== 'function') {
      mediaLog.playingOnFailed({ deviceId: on.deviceId, action: 'stop', error: 'unsupported' });
      return Promise.resolve({ ok: false, code: 'UNSUPPORTED' });
    }
    try {
      return Promise.resolve(transport.stop(opts)).catch((error) => {
        mediaLog.playingOnFailed({ deviceId: on.deviceId, action: 'stop', error: error?.message ?? String(error) });
        return { ok: false, error: error?.message };
      });
    } catch (error) {
      mediaLog.playingOnFailed({ deviceId: on.deviceId, action: 'stop', error: error?.message ?? String(error) });
      return Promise.resolve({ ok: false, error: error?.message });
    }
  }, [peek]);
  /** The explicit Start over on that screen: the item from 0, there. */
  const startOver = useCallback((on, contentId) => command(on, 'startOver', contentId), [command]);
  /** That screen's full controls. */
  const open = useCallback((on) => {
    mediaLog.playingOnCommand({ deviceId: on.deviceId, action: 'open' });
    nav?.push?.('peek', { deviceId: on.deviceId });
  }, [nav]);

  return { playingOnFor, toggle, stop, startOver, open };
}

export default usePlayingOn;
