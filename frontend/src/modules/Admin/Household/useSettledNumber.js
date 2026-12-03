import { useCallback, useEffect, useRef, useState } from 'react';
import { createSettle } from '@shared-contracts/intent/settle.mjs';
import { createSerializer } from '@shared-contracts/intent/serialize.mjs';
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
 * `apply(send)` runs the command; `send(level)` resolves when the device took it. Sends go
 * through the DEVICE's serializer (`serialize.mjs`, newest wins), passed in as `serializer` and
 * shared by every field of one device, with `field` as the control key: one command in flight
 * for the device; an apply replaces only this field's waiting apply. `apply` resolves to its
 * outcome: 'sent', 'superseded' (a newer apply of this field carries on), 'dropped' (waited over
 * 5 s; "Too slow to send; try again" shows in `words`), or null when there is no number. A
 * refused send throws.
 */
export function useSettledNumber({ field, tolerance = 0, wordsFor, serializer }) {
  const settleRef = useRef(null);
  if (!settleRef.current) settleRef.current = createSettle({});
  // A field used alone still gets one command at a time.
  const ownSerializerRef = useRef(null);
  if (!serializer && !ownSerializerRef.current) ownSerializerRef.current = createSerializer({ logger: logger() });
  const sender = serializer || ownSerializerRef.current;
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
    if (!isNumber(value)) return null;
    const level = Number(value);
    const settle = settleRef.current;
    const token = settle.open(level, {
      matches: (target, actual) => Math.abs(Number(actual) - target) <= tolerance,
      words: (target, actual, reason) => {
        const base = wordsFor(target, actual);
        return reason ? `${base}: ${reason}` : base;
      },
    });
    editedRef.current = false;
    logger().info('settled-number.apply', { field, level });
    sync();
    const result = await sender.send(() => send(level), { key: field, level });
    if (result.outcome === 'sent') {
      settle.accepted(token, Date.now());
      sync();
      return 'sent';
    }
    if (result.outcome === 'superseded') return 'superseded'; // the newer apply carries on
    const reason = result.outcome === 'dropped' ? result.words : result.error?.message;
    settle.rejected(token, reason);
    logger().warn('settled-number.rejected', { field, level, outcome: result.outcome, error: reason });
    sync();
    if (result.outcome === 'failed') throw result.error;
    return 'dropped';
  }, [value, field, tolerance, wordsFor, sync, sender]);

  return { value, words, pending, edit, read, apply };
}

export default useSettledNumber;
