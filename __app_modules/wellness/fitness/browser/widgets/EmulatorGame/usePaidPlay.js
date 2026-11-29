import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import getLogger from '@/lib/logging/Logger.js';
import { marketApi, waitForIntent, createGrantMeter } from '../../../../../money/economy/browser/public.mjs';

/**
 * Paid play for the browser arcade (economy market, spec §7): before a game,
 * whoever touches the reader is identified (an "identify anyone" intent the
 * backend confirms from the same scan), a self-metered grant is opened for
 * their prepaid game time, and play is reported to the market, which answers
 * with warnings and the stop. A parent's finger plays without a ceiling.
 *
 *   const paid = usePaidPlay({ enabled, deviceId, onStop });
 *   await paid.begin()  → { ok: true, person, parent } | { ok: false, message }
 *   paid.attach(isPlaying)   start metering once the game is up
 *   paid.sample()            on every play/pause change (exact time)
 *   paid.end(reason)         close the grant (exit, unmount)
 *   paid.state: { phase: idle|waiting|opening|playing|refused, person, remainingMs, warning, message }
 */
export function usePaidPlay({ enabled, deviceId, product = 'game-time', onStop, onWarn, reportEveryMs = 15000 }) {
  const logger = useMemo(() => getLogger().child({ component: 'fitness-emulator-paid-play' }), []);
  const [state, setState] = useState({ phase: 'idle', person: null, remainingMs: null, warning: null, message: null });
  const grantRef = useRef(null);
  const meterRef = useRef(null);
  const abortRef = useRef(null);
  const stopRef = useRef(onStop); stopRef.current = onStop;
  // A 1 s local clock between market reports, so the badge ticks smoothly.
  const clockRef = useRef({ baseMs: null, playedAtBase: 0 });
  const [displayMs, setDisplayMs] = useState(null);
  useEffect(() => {
    if (state.phase !== 'playing') { setDisplayMs(null); return undefined; }
    const id = setInterval(() => {
      const c = clockRef.current; const m = meterRef.current;
      if (c.baseMs == null) return;
      setDisplayMs(Math.max(0, c.baseMs - ((m?.playedMs ?? 0) - c.playedAtBase)));
      m?.sample();
    }, 1000);
    return () => clearInterval(id);
  }, [state.phase]);
  const warnRef = useRef(onWarn); warnRef.current = onWarn;

  const end = useCallback(async (reason = 'ended') => {
    abortRef.current?.abort();
    const meter = meterRef.current; meterRef.current = null;
    const grant = grantRef.current; grantRef.current = null;
    if (meter) await meter.close(reason);
    else if (grant) await marketApi.closeGrant(grant.id, { reason });
    if (grant) logger.info('paid-play.ended', { grant: grant.id, reason });
    setState({ phase: 'idle', person: null, remainingMs: null, warning: null, message: null });
  }, [logger]);

  useEffect(() => () => { end('unmounted'); }, [end]);

  const begin = useCallback(async () => {
    if (!enabled) return { ok: true, person: null, parent: false, unpaid: true };
    abortRef.current?.abort();
    const ctl = new AbortController(); abortRef.current = ctl;
    setState({ phase: 'waiting', person: null, remainingMs: null, warning: null, message: 'Touch the reader to play' });
    const opened = await marketApi.openIntent({ owner: '*', action: 'identify', details: { device: deviceId } });
    if (!opened.ok) { setState((s) => ({ ...s, phase: 'refused', message: opened.message })); return { ok: false, message: opened.message }; }
    const done = await waitForIntent(opened.value.id, { signal: ctl.signal });
    if (done.state !== 'done') {
      if (done.state !== 'cancelled') marketApi.cancelIntent(opened.value.id);
      setState({ phase: 'idle', person: null, remainingMs: null, warning: null, message: null });
      logger.info('paid-play.identify.ended', { state: done.state });
      return { ok: false, cancelled: true };
    }
    const person = done.intent.owner;
    setState((s) => ({ ...s, phase: 'opening', person, message: null }));
    const g = await marketApi.openGrant({ intentId: opened.value.id, product, device: deviceId, consumer: 'arcade', meter: 'self' });
    if (!g.ok) {
      const message = g.code === 'NO_TIME' ? 'No game time left. Buy some at the Bank.' : g.message;
      setState({ phase: 'refused', person, remainingMs: null, warning: null, message });
      logger.info('paid-play.refused', { person, code: g.code });
      return { ok: false, person, message, code: g.code };
    }
    grantRef.current = g.value;
    clockRef.current = { baseMs: g.value.remainingMs ?? null, playedAtBase: 0 };
    setState({ phase: 'playing', person, remainingMs: g.value.remainingMs ?? null, warning: null, message: null });
    logger.info('paid-play.granted', { person, grant: g.value.id, remainingMs: g.value.remainingMs, unlimited: !!g.value.unlimited });
    return { ok: true, person, grantId: g.value.id, unlimited: !!g.value.unlimited };
  }, [enabled, deviceId, product, logger]);

  const attach = useCallback((isPlaying) => {
    const grant = grantRef.current;
    if (!grant || meterRef.current) return;
    const meter = createGrantMeter({
      grantId: grant.id, isPlaying, everyMs: reportEveryMs,
      onStatus: (s) => {
        if (s.remainingMs != null) clockRef.current = { baseMs: s.remainingMs, playedAtBase: meterRef.current?.playedMs ?? 0 };
        setState((prev) => ({ ...prev, remainingMs: s.remainingMs ?? prev.remainingMs, warning: s.action === 'warn' ? s.say : prev.warning }));
        if (s.action === 'warn' && s.say) warnRef.current?.(s.say);
        if (s.action === 'stop' || s.action === 'closed') stopRef.current?.('expired');
      },
    });
    meterRef.current = meter;
    meter.start();
  }, [reportEveryMs]);

  const sample = useCallback(() => { meterRef.current?.sample(); }, []);
  const cancel = useCallback(() => { abortRef.current?.abort(); setState({ phase: 'idle', person: null, remainingMs: null, warning: null, message: null }); }, []);

  return { state, displayMs, begin, attach, sample, end, cancel, active: !!grantRef.current };
}
