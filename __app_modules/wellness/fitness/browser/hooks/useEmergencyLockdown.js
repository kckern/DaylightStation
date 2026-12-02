import {publishLocalStop} from '../../../../household/supervision/browser/index.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DaylightAPI } from '@/lib/api.mjs';
import { wsService } from '@/services/WebSocketService.js';
import getLogger from '@/lib/logging/Logger.js';

let _logger;
const logger = () => (_logger ||= getLogger().child({ component: 'emergency' }));

const EMERGENCY_PATH = 'api/v1/fitness/emergency';
const CEREMONY_TOPIC = 'fitness.emergency.ceremony';
const TOPICS = [
  'fitness.emergency.locked',
  'fitness.emergency.released',
  CEREMONY_TOPIC
];

// Phases of the three-stage lockdown state machine.
export const PHASE_NORMAL = 'normal';
export const PHASE_TRIGGERING = 'triggering';
export const PHASE_LOCKED = 'locked';
// A commit was sent but neither it nor the follow-up read answered: the server
// may or may not be locked. Never shown as normal; re-read until something answers.
export const PHASE_UNCONFIRMED = 'unconfirmed';
export const UNCONFIRMED_WORDS = "Couldn't confirm the lock";
const RECONCILE_RETRY_MS = 3000;

/**
 * Read the dev/test seam from the URL: ?emergency=triggering|locked forces the
 * initial phase so the DEFCON overlay can be exercised visually / in e2e tests
 * without a real admin fingerprint. Only the INITIAL phase is forced; live
 * websocket/HTTP transitions proceed normally afterward.
 */
function readUrlSeam() {
  try {
    const param = new URLSearchParams(window.location.search).get('emergency');
    if (param === PHASE_TRIGGERING || param === PHASE_LOCKED) return param;
  } catch { /* SSR / no window */ }
  return null;
}

/**
 * Drives the emergency-lockdown state machine for the Fitness app.
 *
 * Phases:
 *  - normal:     nothing shown.
 *  - triggering: full-screen DEFCON ceremony; powerdown audio + cancel window.
 *  - locked:     lockdown screen until lockedUntil passes or an admin releases.
 *
 * @param {{ audioPath?: string }} [opts]
 * @returns {{
 *   phase: 'normal'|'triggering'|'locked',
 *   lockedUntil: number|null,
 *   lockedBy: string|null,
 *   commit: () => Promise<{locked:boolean}>,
 *   abort: () => Promise<{confirmed:boolean}>,
 *   release: () => Promise<{released:boolean}>,
 *   triggerCeremony: () => void,
 *   dismissCeremony: () => void
 * }}
 */
export function useEmergencyLockdown() {
  // Lazily seed from the URL seam so the overlay renders immediately for tests.
  const [phase, setPhase] = useState(() => readUrlSeam() || PHASE_NORMAL);
  const [lockedUntil, setLockedUntil] = useState(() =>
    readUrlSeam() === PHASE_LOCKED ? Math.floor(Date.now() / 1000) + 1800 : null
  );
  const [lockedBy, setLockedBy] = useState(null);
  const [supervisionEnabled, setSupervisionEnabled] = useState(false);
  const unlockContextRef = useRef(null);

  // Mirror phase into a ref so async callbacks read the latest value without
  // being re-created on every transition.
  // Read ordering: every WS lock/release (and confirmed local action) bumps this
  // counter. A read remembers the value when it was issued and is dropped if the
  // counter moved while it was in flight — the newer event outranks its answer.
  const eventSeqRef = useRef(0);
  const reconcileTimerRef = useRef(null);
  const unmountedRef = useRef(false);
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      if (reconcileTimerRef.current) clearTimeout(reconcileTimerRef.current);
    };
  }, []);
  const stopReconcile = useCallback(() => {
    if (reconcileTimerRef.current) { clearTimeout(reconcileTimerRef.current); reconcileTimerRef.current = null; }
  }, []);
  const markEvent = useCallback((source) => {
    eventSeqRef.current += 1;
    stopReconcile();
    return source;
  }, [stopReconcile]);

  const phaseRef = useRef(phase);
  useEffect(() => { phaseRef.current = phase; }, [phase]);

  const enterLocked = useCallback((until, by) => {
    setPhase(PHASE_LOCKED);
    if (until != null) setLockedUntil(until);
    if (by != null) setLockedBy(by);
    logger().info('emergency.locked', { lockedUntil: until, lockedBy: by });
  }, []);

  const adoptParentalStop = useCallback(({actorId,epoch} = {}) => {
    publishLocalStop({epoch});
    setSupervisionEnabled(true);
    setLockedUntil(null);
    enterLocked(null, actorId);
  }, [enterLocked]);

  const enterNormal = useCallback((reason = 'unspecified') => {
    setPhase(PHASE_NORMAL);
    setLockedUntil(null);
    setLockedBy(null);
    logger().info('emergency.normal', { reason });
  }, []);

  // Imperative entry point for the ceremony. The IdentityProvider calls this in
  // response to an enriched identity event; begin only from a clean state so
  // repeated calls are idempotent (functional setState avoids stale `phase`).
  const triggerCeremony = useCallback(() => {
    setPhase((prev) => {
      if (prev === PHASE_NORMAL) {
        logger().info('emergency.triggering', { source: 'triggerCeremony' });
        return PHASE_TRIGGERING;
      }
      return prev;
    });
  }, []);

  // Fail-safe cancel of a pending ceremony. TRIGGERING is local-only frontend
  // state — nothing is committed server-side until commit() — so backing out is a
  // bare local transition with no HTTP call. This is what the ceremony's idle
  // window-elapse and its Cancel affordance use, so an accidental trigger that is
  // never deliberately confirmed self-heals to normal. Guarded to TRIGGERING so a
  // stray call can't tear down an already-committed lockdown.
  const dismissCeremony = useCallback(() => {
    setPhase((prev) => {
      if (prev === PHASE_TRIGGERING) {
        logger().info('emergency.ceremony_dismissed', {});
        return PHASE_NORMAL;
      }
      return prev;
    });
  }, []);

  // --- Mount: hydrate current lock state from the server ---------------------
  useEffect(() => {
    // If the URL seam forced a phase, don't let the GET stomp it (tests).
    const seam = readUrlSeam();
    if (seam) {
      logger().info('emergency.seam_forced', { phase: seam });
      return;
    }
    let cancelled = false;
    const startSeq = eventSeqRef.current;
    (async () => {
      try {
        const res = await DaylightAPI(EMERGENCY_PATH);
        if (cancelled) return;
        if (eventSeqRef.current !== startSeq) {
          logger().info('emergency.stale_read_dropped', { source: 'mount', locked: !!res?.locked });
          return;
        }
        if (res?.persistent) setSupervisionEnabled(true);
        if (res && res.locked) {
          setPhase(PHASE_LOCKED);
          setLockedUntil(res.lockedUntil ?? null);
          setLockedBy(res.lockedBy ?? null);
          logger().info('emergency.locked', { lockedUntil: res.lockedUntil, lockedBy: res.lockedBy, source: 'mount' });
        } else {
          logger().debug('emergency.status_clear', { source: 'mount' });
        }
      } catch (err) {
        // Stay normal on error — better to under-lock than to brick the app.
        logger().warn('emergency.status_failed', { message: err?.message ?? null });
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // --- Websocket: live broadcasts ------------------------------------------
  useEffect(() => {
    const unsub = wsService.subscribe(TOPICS, (msg) => {
      if (!msg || !msg.topic) return;
      switch (msg.topic) {
        case 'fitness.emergency.locked':
          markEvent('ws-locked');
          enterLocked(msg.lockedUntil ?? null, msg.lockedBy ?? null);
          break;
        case 'fitness.emergency.released':
          markEvent('ws-released');
          logger().info('emergency.released', { by: msg.by ?? null, at: msg.at ?? null });
          enterNormal('ws-released');
          break;
        case CEREMONY_TOPIC:
          logger().info('emergency.ceremony_broadcast', { reason: msg.reason ?? null, count: msg.count ?? null });
          triggerCeremony();
          break;
        default:
          break;
      }
    });
    return () => { try { unsub(); } catch { /* noop */ } };
  }, [enterLocked, enterNormal, triggerCeremony, markEvent]);

  // --- Locked expiry timer --------------------------------------------------
  useEffect(() => {
    if (phase !== PHASE_LOCKED || lockedUntil == null) return;
    // setTimeout uses a 32-bit signed delay; anything past ~24.8 days overflows
    // and fires immediately. Clamp to the max so a far-future window doesn't
    // mis-fire the expiry re-check.
    const MAX_DELAY = 2147483647;
    const ms = Math.min(MAX_DELAY, Math.max(0, lockedUntil * 1000 - Date.now()));
    const t = setTimeout(async () => {
      const startSeq = eventSeqRef.current;
      try {
        const res = await DaylightAPI(EMERGENCY_PATH);
        if (eventSeqRef.current !== startSeq) {
          logger().info('emergency.stale_read_dropped', { source: 'expiry', locked: !!res?.locked });
          return;
        }
        if (!res || !res.locked) {
          logger().info('emergency.expired', { lockedUntil });
          enterNormal('expiry');
        } else {
          // Server still locked (clock skew / extended) — adopt its window.
          logger().info('emergency.lock_extended', { lockedUntil: res.lockedUntil ?? null });
          setLockedUntil(res.lockedUntil ?? null);
          setLockedBy(res.lockedBy ?? null);
        }
      } catch (err) {
        // On error, optimistically release so the kiosk isn't stuck forever.
        logger().warn('emergency.expiry_check_failed', { message: err?.message ?? null });
        // Retain the lock until a canonical status check or authenticated release succeeds.
      }
    }, ms);
    return () => clearTimeout(t);
  }, [phase, lockedUntil, enterNormal]);

  // --- Actions --------------------------------------------------------------
  // Keep re-reading the server until one read answers (or a WS event settles it).
  const reconcileUntilKnown = useCallback(() => {
    stopReconcile();
    const attempt = async () => {
      reconcileTimerRef.current = null;
      if (unmountedRef.current) return;
      const startSeq = eventSeqRef.current;
      try {
        const st = await DaylightAPI(EMERGENCY_PATH);
        if (unmountedRef.current) return;
        if (eventSeqRef.current !== startSeq) {
          logger().info('emergency.stale_read_dropped', { source: 'reconcile', locked: !!st?.locked });
          return; // a WS event arrived and already settled the state
        }
        if (st && st.locked) {
          enterLocked(st.lockedUntil ?? null, st.lockedBy ?? null);
        } else {
          enterNormal('reconciled');
        }
      } catch (err) {
        if (unmountedRef.current || eventSeqRef.current !== startSeq) return; // settled by a broadcast
        logger().warn('emergency.reconcile_retry', { message: err?.message ?? null, retryMs: RECONCILE_RETRY_MS });
        if (!unmountedRef.current) reconcileTimerRef.current = setTimeout(attempt, RECONCILE_RETRY_MS);
      }
    };
    reconcileTimerRef.current = setTimeout(attempt, RECONCILE_RETRY_MS);
  }, [enterLocked, enterNormal, stopReconcile]);

  const commit = useCallback(async () => {
    try {
      const res = await DaylightAPI(`${EMERGENCY_PATH}/commit`, {}, 'POST');
      if (res && res.locked) {
        markEvent('commit');
        enterLocked(res.lockedUntil ?? null, res.lockedBy ?? null);
        logger().info('emergency.committed', { lockedUntil: res.lockedUntil, lockedBy: res.lockedBy });
        return { locked: true };
      }
      logger().warn('emergency.commit_no_lock', { res });
      return { locked: false };
    } catch (err) {
      // Don't blindly drop to normal: the server-side abuse fallback may have
      // already locked. Reconcile against authoritative server state first.
      logger().warn('emergency.commit_failed', { message: err?.message ?? null });
      const startSeq = eventSeqRef.current;
      try {
        const st = await DaylightAPI(EMERGENCY_PATH);
        if (eventSeqRef.current !== startSeq) return { locked: phaseRef.current === PHASE_LOCKED };
        if (st && st.locked) {
          enterLocked(st.lockedUntil ?? null, st.lockedBy ?? null);
          return { locked: true };
        }
      } catch (reconcileErr) {
        logger().warn('emergency.commit_reconcile_failed', { message: reconcileErr?.message ?? null });
        // Unknown: the commit may have landed. Never claim normal; keep reading.
        setPhase(PHASE_UNCONFIRMED);
        logger().warn('emergency.unconfirmed', { words: UNCONFIRMED_WORDS });
        reconcileUntilKnown();
        return { locked: false, unconfirmed: true };
      }
      enterNormal('commit-failed');
      return { locked: false };
    }
  }, [enterLocked, enterNormal, markEvent, reconcileUntilKnown]);

  const abort = useCallback(async () => {
    try {
      const res = await DaylightAPI(`${EMERGENCY_PATH}/abort`, {}, 'POST');
      const confirmed = !!(res && res.confirmed);
      if (confirmed) {
        logger().info('emergency.cancelled', {});
        enterNormal('cancel-confirmed');
      } else {
        logger().info('emergency.cancel_denied', {});
      }
      return { confirmed };
    } catch (err) {
      logger().warn('emergency.abort_failed', { message: err?.message ?? null });
      return { confirmed: false };
    }
  }, [enterNormal]);

  const release = useCallback(async () => {
    logger().info('emergency.release_requested', {});
    try {
      const res = await DaylightAPI(`${EMERGENCY_PATH}/release`, {}, 'POST');
      const released = !!(res && res.released);
      if (released) {
        markEvent('release');
        logger().info('emergency.released', { by: 'local-scan' });
        enterNormal('release-confirmed');
      } else {
        logger().info('emergency.release_denied', {});
      }
      return { released };
    } catch (err) {
      logger().warn('emergency.release_failed', { message: err?.message ?? null });
      return { released: false };
    }
  }, [enterNormal, markEvent]);

  const beginUnlockContext = useCallback(async () => {
    const context = await DaylightAPI('api/v1/supervision/identity-context', {purpose:'unlock'}, 'POST');
    unlockContextRef.current = context.contextId;
    return context;
  }, []);
  const clearUnlockContext = useCallback(async () => {
    const id = unlockContextRef.current;
    unlockContextRef.current = null;
    if (id) await DaylightAPI(`api/v1/supervision/identity-context/${encodeURIComponent(id)}`, {}, 'DELETE');
  }, []);

  return { beginUnlockContext, clearUnlockContext, phase, lockedUntil, lockedBy, supervisionEnabled, adoptParentalStop, commit, abort, release, triggerCeremony, dismissCeremony };
}

export default useEmergencyLockdown;
