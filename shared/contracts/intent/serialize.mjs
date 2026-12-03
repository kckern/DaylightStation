/**
 * Newest-wins serialized sends: the transport half of a remote control under the settle rule
 * (`./settle.mjs`). The web counterpart of the phone's serialized sender (contract:
 * `__docs/reference/android/phone.md`, "Commands go one at a time").
 *
 * One serializer per DEVICE (a tablet, a Bluetooth bridge, a Home Assistant entity): one command
 * is in flight at a time. Each control on the device is a `key` with ONE waiting slot: a press
 * made while a command is in flight replaces the waiting press with the same key (that one is
 * superseded and never sent); presses with different keys wait side by side, in tap order (a
 * replacing press takes its key's place at the back). When the in-flight command finishes
 * (resolved or rejected) the first waiting press goes out, unless it has waited longer than
 * `maxWaitMs` since its key's newest press: then it is dropped, the caller gets TOO_SLOW_WORDS
 * to show the way settle shows contradiction words, and the next waiting press is considered.
 * A command in flight longer than `runTimeoutMs` is given up on: its press resolves `failed`
 * with an error whose message is TOO_SLOW_WORDS (code `timeout`), the next waiting press goes
 * out, and the hung command's own late settle is ignored. A hung request otherwise blocks every
 * later press on the device. The 10 s default sits above the transports' own deadlines (the
 * piano Bluetooth client gives up at 8 s), so those still report their own error first, and well
 * above a normal command (an HA service call, a camera or FKB command answers in about a
 * second); pass `runTimeoutMs: Infinity` to turn it off.
 * The UI keeps showing the newest intent throughout (the caller opens the settle intent on
 * press); only the transport goes through here. Framework-free.
 *
 *   const serializer = createSerializer({ now, maxWaitMs = 5000, runTimeoutMs = 10000, logger,
 *                                        setTimer = setTimeout, clearTimer = clearTimeout });
 *   serializer.send(run, { key, ...meta }) → Promise of one of
 *     { outcome: 'sent', value }       run() resolved
 *     { outcome: 'failed', error }     run() rejected or threw, or ran past runTimeoutMs
 *     { outcome: 'superseded' }        a newer press for the same key replaced it before it was sent
 *     { outcome: 'dropped', words }    it waited longer than maxWaitMs for its turn
 *   The promise never rejects. `run` is called synchronously when nothing is in flight.
 *   `key` defaults to one shared slot. `meta` is plain data copied into the log lines (never secrets).
 *   serializer.busy() → true while a press is in flight or waiting.
 *
 * Logs (injected structured logger): `intent.send.superseded` (info), `intent.send.dropped` (warn),
 * `intent.send.timed_out` (warn).
 */

export const TOO_SLOW_WORDS = 'Too slow to send; try again';

const SILENT = { debug() {}, info() {}, warn() {}, error() {} };

export const DEFAULT_RUN_TIMEOUT_MS = 10_000;

export function createSerializer({
  now = () => Date.now(), maxWaitMs = 5000, runTimeoutMs = DEFAULT_RUN_TIMEOUT_MS, logger = SILENT,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (timer) => clearTimeout(timer),
} = {}) {
  let inFlight = false;
  const waiting = new Map(); // key -> { run, meta, queuedAt, resolve }, in tap order
  const hasDeadline = Number.isFinite(runTimeoutMs) && runTimeoutMs > 0;

  const start = (run, resolve, meta) => {
    inFlight = true;
    let settled = false;
    let timer = null;
    // The next press starts before this one's caller hears back, so busy() is already honest.
    // Only the first of {settle, deadline} counts: a run that settles after its deadline is ignored.
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimer(timer);
      next();
      resolve(result);
    };
    if (hasDeadline) {
      timer = setTimer(() => {
        if (settled) return;
        logger.warn('intent.send.timed_out', { ...meta, runTimeoutMs });
        finish({ outcome: 'failed', error: Object.assign(new Error(TOO_SLOW_WORDS), { code: 'timeout' }) });
      }, runTimeoutMs);
    }
    let promise;
    try { promise = Promise.resolve(run()); } catch (error) { promise = Promise.reject(error); }
    promise.then((value) => finish({ outcome: 'sent', value }), (error) => finish({ outcome: 'failed', error }));
  };

  function next() {
    inFlight = false;
    for (const [key, press] of waiting) {
      waiting.delete(key);
      const waitedMs = now() - press.queuedAt;
      if (waitedMs > maxWaitMs) {
        logger.warn('intent.send.dropped', { ...press.meta, waitedMs, maxWaitMs });
        press.resolve({ outcome: 'dropped', words: TOO_SLOW_WORDS });
        continue;
      }
      start(press.run, press.resolve, press.meta);
      return;
    }
  }

  return {
    send(run, { key = '', ...rest } = {}) {
      const meta = key === '' ? rest : { key, ...rest };
      return new Promise((resolve) => {
        if (!inFlight) { start(run, resolve, meta); return; }
        const replaced = waiting.get(key);
        if (replaced) {
          waiting.delete(key);
          logger.info('intent.send.superseded', { ...replaced.meta });
          replaced.resolve({ outcome: 'superseded' });
        }
        waiting.set(key, { run, meta, queuedAt: now(), resolve });
      });
    },

    busy() { return inFlight || waiting.size > 0; },
  };
}
