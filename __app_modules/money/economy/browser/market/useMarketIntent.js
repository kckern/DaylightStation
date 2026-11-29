import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import getLogger from '@/lib/logging/Logger.js';
import { marketApi, waitForIntent } from './marketApi.js';

/**
 * Open an intent and wait for the finger(s) at the reader.
 *   const { start, cancel, phase, intent, error, result } = useMarketIntent();
 *   phase: idle | opening | waiting | done | failed | expired | refused
 * `waitingFor` names the person whose finger is needed next.
 */
export function useMarketIntent() {
  const logger = useMemo(() => getLogger().child({ component: 'economy-intent' }), []);
  const [phase, setPhase] = useState('idle');
  const [intent, setIntent] = useState(null);
  const [error, setError] = useState(null);
  const abort = useRef(null);

  useEffect(() => () => abort.current?.abort(), []);

  const start = useCallback(async (request) => {
    abort.current?.abort();
    const ctl = new AbortController(); abort.current = ctl;
    setPhase('opening'); setError(null); setIntent(null);
    const opened = await marketApi.openIntent(request);
    if (!opened.ok) { setPhase('refused'); setError(opened); logger.info('intent.refused', { action: request.action, code: opened.code }); return { state: 'refused', error: opened }; }
    setIntent(opened.value); setPhase('waiting');
    logger.info('intent.opened', { id: opened.value.id, action: request.action });
    const r = await waitForIntent(opened.value.id, { signal: ctl.signal, onUpdate: setIntent });
    setIntent(r.intent);
    setPhase(r.state === 'done' ? 'done' : r.state);
    if (r.state === 'failed') setError({ code: r.intent?.error?.code, message: r.intent?.error?.message });
    logger.info('intent.finished', { id: opened.value.id, state: r.state, code: r.intent?.error?.code || null });
    return r;
  }, [logger]);

  const cancel = useCallback(async () => {
    abort.current?.abort();
    if (intent?.id && intent.state === 'open') await marketApi.cancelIntent(intent.id);
    setPhase('idle'); setIntent(null);
  }, [intent]);

  const waitingFor = intent?.parties?.find((p) => !(intent.confirmed || []).includes(p)) ?? null;
  return { start, cancel, phase, intent, error, result: intent?.result ?? null, waitingFor };
}
