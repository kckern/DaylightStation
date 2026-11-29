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
 * Private balances must not stay on a shared screen.
 */
export function useIdle({ armed, ms, onIdle }) {
  const [tick, setTick] = useState(0);
  const cb = useRef(onIdle);
  cb.current = onIdle;
  useEffect(() => {
    if (!armed) return undefined;
    const t = setTimeout(() => cb.current?.(), ms);
    return () => clearTimeout(t);
  }, [armed, ms, tick]);
  return useCallback(() => setTick((n) => n + 1), []);
}
