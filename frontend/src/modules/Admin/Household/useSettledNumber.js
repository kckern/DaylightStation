import { useCallback, useEffect, useRef, useState } from 'react';
import { createSettle } from '@shared-contracts/intent/settle.mjs';
import getLogger from '../../../lib/logging/Logger.js';

let _logger;
function logger() {
  if (!_logger) _logger = getLogger().child({ component: 'settled-number' });
  return _logger;
}

const isNumber = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

/**
 * One numeric admin field (brightness, music volume) under the settle rule
 * (`shared/contracts/intent/settle.mjs`).
 *
 * - A status read never overwrites an unsaved edit (typed, not applied).
 * - After apply, the field holds the applied value until a fresh read within `tolerance`
 *   closes it; past the window or on a fresh contradicting read it shows the actual with
 *   plain words for a few seconds.
 * - `value` is '' until the device reports one or the person types.
 *
 * `read(actual, startedAt)` takes a status read stamped with the time its request STARTED.
 * `apply(send)` runs the command; `send(level)` resolves when the device took it.
 */
export function useSettledNumber({ field, tolerance = 0, wordsFor }) {
  const settleRef = useRef(null);
  if (!settleRef.current) settleRef.current = createSettle({});
  const editedRef = useRef(false);
  const actualRef = useRef(null);
  const adoptedTokenRef = useRef(null);
  const [value, setValue] = useState('');
  const [words, setWords] = useState('');
  const [active, setActive] = useState(false);
  const [pending, setPending] = useState(false);

  const sync = useCallback(() => {
    const view = settleRef.current.view();
    if (view.phase === 'contradicted') {
      setWords(view.words || '');
      // Adopt the actual once per contradiction, and never over an edit typed meanwhile.
      if (adoptedTokenRef.current !== view.token) {
        adoptedTokenRef.current = view.token;
        logger().info('settled-number.contradicted', { field, target: view.target, actual: view.actual, reason: view.reason });
        if (!editedRef.current && isNumber(view.actual)) setValue(Number(view.actual));
      }
    } else {
      setWords('');
      if (view.phase === 'idle' && !editedRef.current && isNumber(actualRef.current)) setValue(Number(actualRef.current));
    }
    setActive(view.phase !== 'idle');
    setPending(view.phase === 'pending');
  }, [field]);

  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(sync, 500);
    return () => clearInterval(timer);
  }, [active, sync]);

  const read = useCallback((actual, startedAt) => {
    if (!isNumber(actual)) return;
    actualRef.current = Number(actual);
    const outcome = settleRef.current.reading({ value: Number(actual), startedAt });
    if (outcome === 'closed' || outcome === 'contradicted') logger().info('settled-number.read', { field, outcome });
    sync();
  }, [field, sync]);

  const edit = useCallback((next) => {
    editedRef.current = true;
    setValue(next);
  }, []);

  const apply = useCallback(async (send) => {
    if (!isNumber(value)) return false;
    const level = Number(value);
    const settle = settleRef.current;
    const token = settle.open(level, {
      matches: (target, actual) => Math.abs(Number(actual) - target) <= tolerance,
      words: (target, actual) => wordsFor(target, actual),
    });
    editedRef.current = false;
    logger().info('settled-number.apply', { field, level });
    try {
      await send(level);
      settle.accepted(token, Date.now());
      sync();
      return true;
    } catch (error) {
      settle.rejected(token, error?.message);
      logger().warn('settled-number.rejected', { field, level, error: error?.message });
      sync();
      throw error;
    }
  }, [value, field, tolerance, wordsFor, sync]);

  return { value, words, pending, edit, read, apply };
}

export default useSettledNumber;
