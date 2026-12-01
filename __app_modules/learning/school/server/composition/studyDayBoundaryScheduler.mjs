import { studyDayForInstant, studyDayWindowForDate } from '../domain/studyDay.mjs';
import { addDays } from '../domain/termVerdict.mjs';

const DEFAULT_RUN_TIMEOUT_MS = 10 * 60_000;
const TIMED_OUT = Symbol('timed-out');

/**
 * Run `run(studyDay)` at every study-day boundary (04:00 local) plus `offsetMs`
 * (negative fires before it). `run` always receives the study day that STARTS
 * at the boundary being fired, including for a negative offset. The next firing
 * is armed only after `run` settles, from the clock at that moment; a boundary
 * whose fire time is not in the future is skipped for the following day, so a
 * fire at exactly 04:00:00 cannot select itself again.
 *
 * A run that has not settled after `runTimeoutMs` (default 10 min) is logged
 * as `school.rollover.run-timeout` and the next boundary is armed anyway: one
 * hung run must not stop every later 04:00. The hung run is not cancelled and
 * may still finish in the background.
 */
export function scheduleAtStudyDayBoundary({
  timezone, clock = () => Date.now(), offsetMs = 0, run,
  setTimer = setTimeout, clearTimer = clearTimeout, logger,
  runTimeoutMs = DEFAULT_RUN_TIMEOUT_MS,
}) {
  let cancelled = false;
  let timer = null;
  let lastFiredAt = -Infinity;

  const next = () => {
    const now = clock();
    let day = addDays(studyDayForInstant(now, { timezone }), 1);
    let fireAt = studyDayWindowForDate(day, { timezone }).startAtMs + offsetMs;
    // Never in the past, and never a boundary already fired (a timer that
    // fires a millisecond early would otherwise select it again).
    while (fireAt <= now || fireAt <= lastFiredAt) {
      day = addDays(day, 1);
      fireAt = studyDayWindowForDate(day, { timezone }).startAtMs + offsetMs;
    }
    return { day, fireAt, delay: fireAt - now };
  };

  const arm = () => {
    if (cancelled) return;
    const { day, fireAt, delay } = next();
    timer = setTimer(async () => {
      timer = null;
      lastFiredAt = fireAt;
      let timeout = null;
      try {
        const outcome = await Promise.race([
          Promise.resolve().then(() => run(day)),
          new Promise((resolve) => {
            timeout = setTimer(() => resolve(TIMED_OUT), runTimeoutMs);
            timeout?.unref?.();
          }),
        ]);
        if (outcome === TIMED_OUT) {
          logger?.warn?.('school.rollover.run-timeout', { studyDay: day, timeoutMs: runTimeoutMs });
        }
      } catch (err) {
        logger?.warn?.('school.rollover.run-failed', { studyDay: day, error: err?.message });
      } finally {
        if (timeout != null) clearTimer(timeout);
      }
      arm();
    }, delay);
    timer?.unref?.();
  };

  arm();
  return {
    cancel() {
      cancelled = true;
      if (timer != null) clearTimer(timer);
      timer = null;
    },
  };
}
