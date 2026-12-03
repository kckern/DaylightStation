// usePianoScreensaverHooks.js — the screensaver/wake-lock hooks that consume
// PianoWakeLockContext and PianoScreenControlContext, split out of
// usePianoScreensaver.jsx (which keeps the two Providers) so Fast Refresh can
// hot-reload the providers without a full remount.
import { useContext, useCallback, useEffect, useRef } from 'react';
import getLogger from '../../../../../frontend/src/lib/logging/Logger.js';
import { DaylightAPI } from '../../../../../frontend/src/lib/api.mjs';
import { isWithinWindow } from './timeWindow.js';
import { PianoWakeLockContext, PianoScreenControlContext } from './usePianoScreensaver.jsx';

let _logger;
function logger() {
  if (!_logger) _logger = getLogger().child({ component: 'piano-screensaver' });
  return _logger;
}

/**
 * Is `now` within the quiet-hours window? Supports overnight ranges where
 * start > end (e.g. 21:30 → 07:00). Returns false when quietHours is unset or
 * malformed (fail-open: no quiet hours rather than always-quiet).
 *
 * Kept exported here (the screensaver is its original home) but implemented by
 * the shared HH:MM window helper, which curfew uses too.
 *
 * @param {Date} now
 * @param {{start?: string, end?: string}|null} quietHours
 * @param {string} [timeZone] household IANA zone; device-local when absent
 * @returns {boolean}
 */
export function isWithinQuietHours(now, quietHours, timeZone) {
  return isWithinWindow(now, quietHours, timeZone);
}

/**
 * Hold the screen awake for as long as `active` is true under `reason`.
 * No-op outside a PianoWakeLockProvider (so modes used in tests don't blow up).
 *
 * `graceMs` keeps the hold alive for that long AFTER `active` goes false. A
 * media element drops out of "playing" constantly for reasons that are not the
 * viewer walking away — rebuffering, a DASH source swap, a stall-recovery
 * pause. On 2026-08-17 a singing lecture emitted a pause/resume pair every 45s
 * for twelve minutes straight; without a grace window each of those releases the
 * only thing standing between a hands-off viewer and a dark panel, because the
 * screensaver's other activity signals (MIDI notes, touch) are exactly what
 * someone SINGING does not produce. The grace is released immediately on
 * unmount, so leaving the player still lets the screen sleep on schedule.
 */
export function useKeepScreenAwake(reason, active, graceMs = 0) {
  const ctx = useContext(PianoWakeLockContext);
  useEffect(() => {
    if (!ctx) return undefined;
    if (active) {
      ctx.setReason(reason, true);
      return undefined;
    }
    if (!graceMs) {
      ctx.setReason(reason, false);
      return undefined;
    }
    // Inactive: keep holding until the grace elapses, then release.
    const id = setTimeout(() => ctx.setReason(reason, false), graceMs);
    return () => clearTimeout(id);
  }, [ctx, reason, active, graceMs]);

  // Release on unmount regardless of where the grace timer had got to.
  useEffect(() => () => ctx?.setReason(reason, false), [ctx, reason]);
}

/** Current wake-lock state: true when any hold is active. */
export function usePianoWakeLockState() {
  return useContext(PianoWakeLockContext)?.held ?? false;
}

/** Returns a function that arms the manual screen-off MIDI-wake cooldown. */
export function useScreenOffCooldown() {
  return useContext(PianoScreenControlContext)?.beginScreenOffCooldown ?? (() => {});
}

// ── Screensaver controller ───────────────────────────────────────────────────
const POLL_INTERVAL_MS = 15_000;
// A device screen read (a live Fully Kiosk call) that has not answered by then
// counts as failed, so a hung read cannot hold a wake back.
export const SCREEN_READ_TIMEOUT_MS = 1_500;

/**
 * usePianoScreensaver — drives the piano tablet's screen via the backend
 * (`/api/v1/device/:deviceId/screen/{on,off}`):
 *
 *  - A BLE-MIDI note (noteHistory grows) or a touch/keypress wakes the screen.
 *  - After `timeoutMinutes` idle the screen sleeps.
 *
 * Guardrails:
 *  - A held wake lock (e.g. a playing video) keeps the screen awake and resets
 *    the idle timer.
 *  - During quiet hours the screen stays off: notes/touch do NOT wake it, and
 *    an on-screen is slept on the next poll (unless a wake lock is held).
 *
 * Inert (no API calls) when `deviceId` is falsy or `timeoutMinutes` <= 0.
 *
 * @param {Object}   args
 * @param {string}   [args.deviceId]
 * @param {Map}      args.activeNotes      - live notes (any change = activity)
 * @param {Array}    args.noteHistory      - grows on each note-on (= a fresh note)
 * @param {number}   [args.timeoutMinutes]
 * @param {{start?:string,end?:string}|null} [args.quietHours]
 * @param {string|null} [args.timeZone] household IANA zone the quiet hours are
 *   read in (config.timezone) — never the tablet's own, which Settings can change.
 * @param {boolean}  [args.keepAlive]        - while true, hold the screen awake
 *   (a performance is playing). Distinct from activeNotes/noteHistory activity:
 *   Listen-mode playback performs via timestamped sendNoteAt and never churns
 *   the note store, so the global playing flag is the only signal that a
 *   performance is underway. Resets/holds the idle timer like continuous
 *   activity; normal timeout behavior resumes once it goes false.
 */
export function usePianoScreensaver({ deviceId, activeNotes, noteHistory, timeoutMinutes, quietHours, timeZone = null, offCooldownMinutes = 30, keepAlive = false }) {
  const enabled = !!deviceId && timeoutMinutes > 0;
  const held = usePianoWakeLockState();
  const keepAliveRef = useRef(keepAlive);
  keepAliveRef.current = keepAlive;

  const historyLen = noteHistory?.length ?? 0;
  const lastActivityRef = useRef(Date.now());
  const screenOnRef = useRef(true); // believed state; seeded from one device read on mount, then kept by our own commands
  // False once unmounted or disabled: a wake whose device read outlives the
  // hook must not send.
  const liveRef = useRef(false);
  useEffect(() => {
    liveRef.current = enabled;
    return () => { liveRef.current = false; };
  }, [enabled]);
  const inFlightRef = useRef(false);
  const heldRef = useRef(held);
  heldRef.current = held;
  const quietRef = useRef(quietHours);
  quietRef.current = quietHours;
  const tzRef = useRef(timeZone);
  tzRef.current = timeZone;

  // Manual screen-off MIDI-wake suppression. Armed by the Who's-Playing button
  // (via PianoScreenControlContext); cleared by a touch or offCooldownMinutes of
  // no input (the idle poll below).
  const midiSuppressedRef = useRef(false);
  const ctrl = useContext(PianoScreenControlContext);
  const armNonce = ctrl?.armNonce ?? 0;
  const prevArmRef = useRef(armNonce);

  // Server-side manual override (physical piano button / on-screen action). An
  // 'off' window mutes MIDI-wake exactly like the local button-armed cooldown.
  const serverOffRef = useRef(false);
  // An 'on' window holds the screen awake: the physical button press bumps no
  // local activity, so without this the idle clock would sleep the panel
  // mid-window and the press would look like it had been undone.
  const serverOnRef = useRef(false);

  // Local monotonic action sequence (R5). Every override write (the touch
  // release DELETE) and every override read takes a number when it STARTS. A
  // read's answer applies only if no write started after the read did, so a
  // poll issued before a release can never resurrect the hold it released.
  const actionSeqRef = useRef(0);
  const lastOverrideWriteRef = useRef(0);
  // Same idea for the screen itself: a device read that started before the
  // newest on/off command began says nothing about the outcome of that command.
  const lastScreenCmdRef = useRef(0);
  const inFlightTargetRef = useRef(null);
  const pendingRef = useRef(null); // newest queued target while one is in flight
  const failCountRef = useRef(0);
  const backoffUntilRef = useRef(0);

  // One bounded read of the device's real screen state (GET /api/v1/device/:id,
  // content.screenOn). Never rejects: resolves { ok, screenOn }, ok:false on an
  // error, a timeout or an answer without a boolean screenOn.
  const readDeviceScreen = useCallback((source) => {
    let timer;
    // A read that times out is aborted, so a hung GET does not keep running.
    const controller = new AbortController();
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        resolve({ ok: false, screenOn: null, error: 'timeout' });
        controller.abort();
      }, SCREEN_READ_TIMEOUT_MS);
    });
    const read = DaylightAPI(`api/v1/device/${deviceId}`, {}, 'GET', { signal: controller.signal })
      .then((r) => {
        const actual = r?.content?.screenOn;
        return typeof actual === 'boolean'
          ? { ok: true, screenOn: actual }
          : { ok: false, screenOn: null, error: 'no-screen-state' };
      })
      .catch((err) => ({ ok: false, screenOn: null, error: err?.message || 'read-failed' }));
    return Promise.race([read, timeout]).then((res) => {
      clearTimeout(timer);
      logger().info('piano.screen-reconcile', { deviceId, source, screenOn: res.screenOn, ok: res.ok, ...(res.error ? { error: res.error } : {}) });
      return res;
    });
  }, [deviceId]);

  const sendScreen = useCallback((on) => {
    inFlightRef.current = true;
    inFlightTargetRef.current = on;
    const mySeq = ++actionSeqRef.current;
    lastScreenCmdRef.current = mySeq;
    const state = on ? 'on' : 'off';
    const fail = () => {
      failCountRef.current += 1;
      const delay = Math.min(8000, 1000 * 2 ** (failCountRef.current - 1)); // 1, 2, 4, 8, 8 s
      backoffUntilRef.current = Date.now() + delay;
      return delay;
    };
    const send = () => DaylightAPI(`api/v1/device/${deviceId}/screen/${state}`)
      .then((res) => {
        if (res?.ok === false) {
          const backoffMs = fail();
          logger().warn('piano.screen-rejected', { deviceId, state, error: res.error, backoffMs });
          return;
        }
        if (lastScreenCmdRef.current === mySeq) screenOnRef.current = on; // a newer action (manual off) wins
        failCountRef.current = 0;
        backoffUntilRef.current = 0;
        logger().info('piano.screen', { deviceId, state });
      })
      .catch((err) => {
        const backoffMs = fail();
        logger().warn('piano.screen-failed', { deviceId, state, error: err.message, backoffMs });
      });
    // A wake re-reads the device first: the believed state drifts from the
    // panel's real one. Already on skips the wake and corrects the belief; a
    // failed or timed-out read never blocks it. Sleeps are sent unread.
    const run = on
      ? readDeviceScreen('wake').then((read) => {
        if (!liveRef.current) { // unmounted or disabled during the read
          logger().debug('piano.screen-wake-superseded', { deviceId, reason: 'not-live' });
          return undefined;
        }
        if (lastScreenCmdRef.current !== mySeq) { // Turn off screen pressed during the read
          logger().debug('piano.screen-wake-superseded', { deviceId, reason: 'newer-command' });
          return undefined;
        }
        if (midiSuppressedRef.current || serverOffRef.current) { // an off hold appeared during the read
          logger().debug('piano.screen-wake-superseded', { deviceId, reason: 'off-hold' });
          return undefined;
        }
        if (read.ok && read.screenOn === true) {
          screenOnRef.current = true;
          logger().info('piano.screen-wake-skipped', { deviceId, reason: 'already-on' });
          return undefined;
        }
        return send();
      })
      : send();
    run
      .finally(() => {
        inFlightRef.current = false;
        inFlightTargetRef.current = null;
        const queued = pendingRef.current;
        pendingRef.current = null;
        if (queued === null) return;
        if (queued === screenOnRef.current) {
          logger().debug('piano.screen-queued-skipped', { deviceId, state: queued ? 'on' : 'off' });
          return;
        }
        if (Date.now() < backoffUntilRef.current) return; // failed: the next note retries after the backoff
        logger().debug('piano.screen-queued-sent', { deviceId, state: queued ? 'on' : 'off' });
        sendScreen(queued);
      });
  }, [deviceId, readDeviceScreen]);

  // Screen on/off is an intent. While a command is in flight the newest request
  // is queued (one slot, newest wins) and sent when the first settles; a queued
  // target equal to what was just confirmed is skipped. Failures back off.
  const setScreen = useCallback((on) => {
    if (!deviceId) return;
    if (inFlightRef.current) {
      pendingRef.current = on === inFlightTargetRef.current ? null : on;
      return;
    }
    if (screenOnRef.current === on) return;
    if (Date.now() < backoffUntilRef.current) return;
    sendScreen(on);
  }, [deviceId, sendScreen]);

  // Reconcile the believed state with the device: on mount (seed) and when the
  // page comes back to visible. Never on the 15 s poll, which must not hit the
  // tablet. Applies only if no on/off command started after the read did, and
  // never lifts a manual off hold's believed off: the hold is the decision.
  const readActualScreen = useCallback((why) => {
    if (!deviceId) return;
    const seq = ++actionSeqRef.current;
    readDeviceScreen(why).then(({ ok, screenOn: actual }) => {
      if (!ok) return;
      if (lastScreenCmdRef.current > seq || inFlightRef.current) return;
      if (actual && (midiSuppressedRef.current || serverOffRef.current)) {
        logger().debug('piano.screen-reconcile-held', { deviceId, why });
        return;
      }
      if (screenOnRef.current !== actual) {
        logger().info('piano.screen-state-corrected', { deviceId, why, believed: screenOnRef.current, actual });
        screenOnRef.current = actual;
      }
    });
  }, [deviceId, readDeviceScreen]);

  // Seed the believed state from the device rather than assuming "on".
  useEffect(() => {
    if (enabled) readActualScreen('mount');
  }, [enabled, readActualScreen]);

  // Page back to visible (the panel woke, by us or anyone): read once and
  // correct the belief. It sends nothing itself; the state machine acts on the
  // corrected state as usual.
  useEffect(() => {
    if (!enabled) return undefined;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') readActualScreen('visible');
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [enabled, readActualScreen]);

  // Who's-Playing "Turn off screen": the button already turned the backlight
  // off, so just record that + start muting MIDI-wake. Not fired on mount
  // (prevArmRef starts equal to armNonce).
  useEffect(() => {
    if (armNonce === prevArmRef.current) return;
    prevArmRef.current = armNonce;
    if (!enabled) return;
    midiSuppressedRef.current = true;
    screenOnRef.current = false;
    lastScreenCmdRef.current = ++actionSeqRef.current; // outranks any read or command started before the press
    lastActivityRef.current = Date.now();
    logger().info('piano.screen-off-cooldown.armed', { offCooldownMinutes });
  }, [armNonce, enabled, offCooldownMinutes]);

  // Any MIDI activity wakes the screen (unless quiet hours). activeNotes is a
  // fresh Map on every note on/off, and noteHistory grows on play — but it's
  // trimmed on an 8s timer so its length is NOT monotonic, hence we key on the
  // activeNotes identity change too rather than length growth. setScreen dedups
  // against believed state, so repeated notes don't spam the API. Runs once on
  // mount (a no-op wake since the screen is already on).
  useEffect(() => {
    lastActivityRef.current = Date.now();
    // While the manual screen-off cooldown is armed, MIDI must NOT wake the
    // screen — but keep refreshing lastActivity so the "no input" clock (below)
    // only elapses once the player actually stops.
    if (enabled && !midiSuppressedRef.current && !serverOffRef.current && !isWithinQuietHours(new Date(), quietRef.current, tzRef.current)) setScreen(true);
  }, [activeNotes, historyLen, enabled, setScreen]);

  // Touch/keypress: bump activity and wake (unless quiet hours).
  useEffect(() => {
    if (!enabled) return undefined;
    const bump = () => {
      lastActivityRef.current = Date.now();
      // A deliberate touch clears the manual screen-off cooldown (they want it back).
      // The cooldown also lives server-side as an 'off' override that the
      // screen authority enforces every reconcile tick — release that too, or
      // the panel goes dark again within ~45s for the rest of the window
      // (2026-10-02: blacked out five times mid-play after a screen-off).
      if (midiSuppressedRef.current || serverOffRef.current) {
        const via = midiSuppressedRef.current ? 'local' : 'server';
        midiSuppressedRef.current = false;
        serverOffRef.current = false;
        logger().info('piano.screen-off-cooldown.cleared', { via: 'touch', hold: via });
        if (deviceId) {
          lastOverrideWriteRef.current = ++actionSeqRef.current;
          DaylightAPI(`api/v1/device/${deviceId}/screen/override`, {}, 'DELETE')
            .catch((err) => logger().warn('piano.screen-off-cooldown.release-failed', { deviceId, error: err.message }));
        }
      }
      if (!isWithinQuietHours(new Date(), quietRef.current, tzRef.current)) setScreen(true);
    };
    window.addEventListener('pointerdown', bump, true);
    window.addEventListener('keydown', bump, true);
    return () => {
      window.removeEventListener('pointerdown', bump, true);
      window.removeEventListener('keydown', bump, true);
    };
  }, [enabled, setScreen, deviceId]);

  // Idle poll → sleep the screen (or keep awake while a wake lock is held).
  useEffect(() => {
    if (!enabled) return undefined;
    const thresholdMs = timeoutMinutes * 60_000;
    const cooldownMs = offCooldownMinutes * 60_000;
    const id = setInterval(() => {
      // Fold the shared server override into the poll: an 'off' window mutes
      // MIDI-wake, an 'on' window holds the screen awake.
      if (deviceId) {
        const seq = ++actionSeqRef.current;
        DaylightAPI(`api/v1/device/${deviceId}/screen/override`)
          .then((r) => {
            // A write (touch release) that started after this read did makes
            // its answer stale: applying it would re-arm the hold just released.
            if (lastOverrideWriteRef.current > seq) {
              logger().debug('piano.screen-override-read-stale', { deviceId });
              return;
            }
            const state = r?.override?.state;
            serverOffRef.current = state === 'off';
            serverOnRef.current = state === 'on';
          })
          .catch(() => { /* leave prior value; a transient failure shouldn't unmute */ });
      }
      // Lift the manual screen-off cooldown once the player has been idle long
      // enough — MIDI-wake resumes on the next note (see the MIDI effect above).
      if (midiSuppressedRef.current && Date.now() - lastActivityRef.current >= cooldownMs) {
        midiSuppressedRef.current = false;
        logger().info('piano.screen-off-cooldown.cleared', { via: 'idle' });
      }
      if (heldRef.current) { lastActivityRef.current = Date.now(); return; } // video etc.
      // A performance is playing (global playing flag). Listen-mode plays via
      // timestamped sendNoteAt with no activeNotes churn, so this is the only
      // hold that keeps the screen awake mid-performance. Refresh activity so the
      // idle clock only starts elapsing once playback stops.
      if (keepAliveRef.current) { lastActivityRef.current = Date.now(); return; }
      // A live 'on' override is an explicit human "keep this lit" — it outranks
      // the idle clock AND quiet hours. Refresh activity so that when the window
      // lapses the screen gets a full idle timeout, not an instant sleep.
      if (serverOnRef.current) { lastActivityRef.current = Date.now(); return; }
      if (isWithinQuietHours(new Date(), quietRef.current, tzRef.current)) { setScreen(false); return; }
      if (Date.now() - lastActivityRef.current >= thresholdMs) setScreen(false);
    }, POLL_INTERVAL_MS);
    return () => clearInterval(id);
  }, [enabled, timeoutMinutes, offCooldownMinutes, setScreen, deviceId]);
}


export default usePianoScreensaver;
