/**
 * Newest-wins serialized sends: the transport half of a remote control under the settle rule
 * (`./settle.mjs`). The web counterpart of the phone's serialized sender (contract:
 * `__docs/reference/android/phone.md`, "Intent versus actual").
 *
 * Per device (one serializer per controlled thing, e.g. per entity id), one command is in
 * flight at a time. While it is in flight, only the NEWEST pending press is kept; a press it
 * replaces is superseded and never sent. When the in-flight command finishes (resolved or
 * rejected) the kept press goes out, unless it has waited longer than `maxWaitMs`: then it is
 * dropped and the caller gets TOO_SLOW_WORDS to show the way settle shows contradiction words.
 * The UI keeps showing the newest intent throughout (the caller opens the settle intent on
 * press); only the transport goes through here. Framework-free.
 *
 *   const serializer = createSerializer({ now, maxWaitMs = 5000, logger });
 *   serializer.send(run, meta) → Promise of one of
 *     { outcome: 'sent', value }       run() resolved
 *     { outcome: 'failed', error }     run() rejected or threw
 *     { outcome: 'superseded' }        a newer press replaced this one before it was sent
 *     { outcome: 'dropped', words }    it waited longer than maxWaitMs for its turn
 *   The promise never rejects. `run` is called synchronously when nothing is in flight.
 *   `meta` is plain data copied into the log lines (never secrets).
 *   serializer.busy() → true while a press is in flight or queued.
 *
 * Logs (injected structured logger): `intent.send.superseded` (info), `intent.send.dropped` (warn).
 */

export const TOO_SLOW_WORDS = 'Too slow to send; try again';

const SILENT = { debug() {}, info() {}, warn() {}, error() {} };

export function createSerializer({ now = () => Date.now(), maxWaitMs = 5000, logger = SILENT } = {}) {
  let inFlight = false;
  let queued = null; // { run, meta, queuedAt, resolve }

  const start = (run, resolve) => {
    inFlight = true;
    let promise;
    try { promise = Promise.resolve(run()); } catch (error) { promise = Promise.reject(error); }
    // The next press starts before this one's caller hears back, so busy() is already honest.
    const finish = (result) => { next(); resolve(result); };
    promise.then((value) => finish({ outcome: 'sent', value }), (error) => finish({ outcome: 'failed', error }));
  };

  function next() {
    inFlight = false;
    const press = queued;
    queued = null;
    if (!press) return;
    const waitedMs = now() - press.queuedAt;
    if (waitedMs > maxWaitMs) {
      logger.warn('intent.send.dropped', { ...press.meta, waitedMs, maxWaitMs });
      press.resolve({ outcome: 'dropped', words: TOO_SLOW_WORDS });
      return;
    }
    start(press.run, press.resolve);
  }

  return {
    send(run, meta = {}) {
      return new Promise((resolve) => {
        if (!inFlight) { start(run, resolve); return; }
        if (queued) {
          logger.info('intent.send.superseded', { ...queued.meta });
          queued.resolve({ outcome: 'superseded' });
        }
        queued = { run, meta, queuedAt: now(), resolve };
      });
    },

    busy() { return inFlight || queued != null; },
  };
}
