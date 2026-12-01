import { studyDayForInstant, studyDayWindowForDate } from '../domain/studyDay.mjs';
import { addDays } from '../domain/termVerdict.mjs';

/**
 * Run `run(studyDay)` at every study-day boundary (04:00 local) plus `offsetMs`
 * (negative fires before it). `run` always receives the study day that STARTS
 * at the boundary being fired, including for a negative offset. The next firing
 * is armed only after `run` settles, from the clock at that moment; a boundary
 * whose fire time is not in the future is skipped for the following day, so a
 * fire at exactly 04:00:00 cannot select itself again.
 */
export function scheduleAtStudyDayBoundary({
  timezone, clock = () => Date.now(), offsetMs = 0, run,
  setTimer = setTimeout, clearTimer = clearTimeout, logger,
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
      try {
        await run(day);
      } catch (err) {
        logger?.warn?.('school.rollover.run-failed', { studyDay: day, error: err?.message });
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
