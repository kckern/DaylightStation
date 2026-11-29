/**
 * effectClient — asks the backend to run a household effect from the registry.
 *
 * The browser only names the effect and the phase; what the effect does (Home
 * Assistant scenes, lights, scripts) is read from media/emulation/effects.yml on
 * the server, so a page can never make an arbitrary Home Assistant call.
 *
 * `keepalive` lets the exit request outlive the page when the game is closed by
 * navigating away. Never throws: a failed effect must not disturb gameplay.
 *
 * A request the server could not take (network error or 5xx: the backend is
 * restarting for a deploy) is sent again on a short ladder covering a restart,
 * as long as it is still the newest request for that effect. Without this, an
 * exit lost to a restart left the garage strips in the game's colours.
 */

const BASE = '/api/v1/emulator/effects';
const ID = /^[a-zA-Z0-9_-]{1,64}$/;
/** About 70 s in all: longer than a container restart. */
export const RETRY_DELAYS_MS = Object.freeze([2000, 5000, 10000, 20000, 30000]);

/**
 * @param {object} [opts]
 * @param {function} [opts.fetchImpl]
 * @param {object} [opts.logger]
 * @param {(fn:function, ms:number)=>any} [opts.setTimer]
 * @param {number[]} [opts.retryDelaysMs]
 * @returns {(effectId:string, phase:'enter'|'exit', context?:object) => Promise<object|null>}
 */
export function createEffectClient({
  fetchImpl = (...a) => globalThis.fetch(...a),
  logger,
  setTimer = (fn, ms) => globalThis.setTimeout(fn, ms),
  retryDelaysMs = RETRY_DELAYS_MS,
} = {}) {
  /** effect id → generation of its newest request; an older retry stands down. */
  const latest = new Map();

  async function send(effectId, phase, body, generation, attempt) {
    let retryable = false;
    try {
      const res = await fetchImpl(`${BASE}/${encodeURIComponent(effectId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        keepalive: true,
      });
      const json = await res.json().catch(() => null);
      if (res.ok) {
        logger?.debug?.('emulator.effect.request-ok', { effectId, phase, result: json?.status, attempt });
        return json;
      }
      retryable = res.status >= 500;
      if (attempt === 0) logger?.warn?.('emulator.effect.request-failed', { effectId, phase, status: res.status, error: json?.error });
    } catch (err) {
      retryable = true;
      if (attempt === 0) logger?.warn?.('emulator.effect.request-error', { effectId, phase, error: err?.message });
    }
    const delay = retryDelaysMs[attempt];
    if (retryable && delay != null) {
      setTimer(() => {
        if (latest.get(effectId) !== generation) {
          logger?.debug?.('emulator.effect.retry-superseded', { effectId, phase, attempt: attempt + 1 });
          return;
        }
        logger?.info?.('emulator.effect.request-retry', { effectId, phase, attempt: attempt + 1 });
        send(effectId, phase, body, generation, attempt + 1);
      }, delay);
    } else if (retryable) {
      logger?.warn?.('emulator.effect.request-gave-up', { effectId, phase, attempts: attempt + 1 });
    }
    return null;
  }

  return async function runEffect(effectId, phase, context = {}) {
    if (!ID.test(String(effectId)) || (phase !== 'enter' && phase !== 'exit')) {
      logger?.warn?.('emulator.effect.request-invalid', { effectId, phase });
      return null;
    }
    const generation = (latest.get(effectId) ?? 0) + 1;
    latest.set(effectId, generation);
    const body = { phase, game: context.game ?? null, reason: context.reason ?? null };
    return send(effectId, phase, body, generation, 0);
  };
}

export default createEffectClient;
