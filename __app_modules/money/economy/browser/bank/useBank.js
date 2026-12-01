import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import getLogger from '@/lib/logging/Logger.js';
import { marketApi } from '../market/marketApi.js';

/** One child's bank read model: { bank, loading, error, refresh }. */
export function useBank(person) {
  const logger = useMemo(() => getLogger().child({ component: 'economy-bank-data' }), []);
  const [bank, setBank] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    if (!person) return;
    const mine = ++seq.current;
    setLoading(true);
    const r = await marketApi.bank(person);
    if (mine !== seq.current) return;
    setLoading(false);
    if (r.ok) { setBank(r.value); setError(null); logger.debug('bank.loaded', { person, mode: r.value?.mode }); }
    else { setError(r); logger.warn('bank.load-failed', { person, code: r.code }); }
  }, [person, logger]);

  useEffect(() => {
    seq.current++;
    setBank(null); setError(null);
    if (person) refresh();
  }, [person, refresh]);

  return { bank, loading, error, refresh };
}

/**
 * Call `onIdle` after `ms` with no touch while `armed`. `bump` restarts the clock.
 * Private balances must not stay on a shared screen, but the bank never closes
 * on a child without warning: for the last `warnMs` it counts down (`left`,
 * whole seconds) and any touch cancels it.
 */
export function useIdle({ armed, ms, onIdle, warnMs = 10000 }) {
  const [tick, setTick] = useState(0);
  const [left, setLeft] = useState(null);
  const cb = useRef(onIdle);
  cb.current = onIdle;
  useEffect(() => {
    setLeft(null);
    if (!armed) return undefined;
    const warn = Math.max(0, ms - warnMs);
    let iv = null;
    const end = Date.now() + ms;
    const w = setTimeout(() => {
      const show = () => setLeft(Math.max(1, Math.ceil((end - Date.now()) / 1000)));
      show(); iv = setInterval(show, 250);
    }, warn);
    const t = setTimeout(() => { clearInterval(iv); setLeft(null); cb.current?.(); }, ms);
    return () => { clearTimeout(w); clearTimeout(t); clearInterval(iv); };
  }, [armed, ms, warnMs, tick]);
  const bump = useCallback(() => setTick((n) => n + 1), []);
  return { bump, left };
}
