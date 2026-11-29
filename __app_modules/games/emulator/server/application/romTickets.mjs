/**
 * romTickets — signed, expiring permission to fetch one ROM.
 *
 * EmulatorJS fetches the ROM itself from a URL; that request cannot carry the
 * page's device header or Bearer token. So the library, which already decided
 * the caller is admitted, hands out ROM URLs with a ticket (`?t=`) the ROM
 * route verifies. A ticket names one game and an expiry; it carries no user.
 *
 * The expiry is rounded up to a whole day so the same ROM URL repeats for a
 * day and the browser's immutable cache keeps working.
 */

export const TICKET_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_S = 24 * 60 * 60;

/** Constant-time string compare (both are our own base64url output). */
function sameText(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * @param {object} opts
 * @param {(text: string) => string} opts.sign  keyed MAC as 43-char base64url (HMAC-SHA256),
 *   from a secret stable across restarts (a kiosk keeps its library for days)
 * @param {() => number} [opts.now]
 * @param {number} [opts.ttlMs]
 */
export function createRomTickets({ sign: mac, now = () => Date.now(), ttlMs = TICKET_TTL_MS } = {}) {
  if (typeof mac !== 'function') throw new Error('createRomTickets: sign required');
  const sign = (system, gameId, exp) => mac(`emulator-rom:${system}/${gameId}:${exp}`);

  return {
    issue(system, gameId) {
      const exp = Math.ceil((now() + ttlMs) / 1000 / DAY_S) * DAY_S;
      return `${exp}.${sign(system, gameId, exp)}`;
    },
    verify(system, gameId, ticket) {
      if (typeof ticket !== 'string') return false;
      const m = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(ticket);
      if (!m) return false;
      const exp = Number(m[1]);
      if (exp * 1000 < now()) return false;
      return sameText(sign(system, gameId, exp), m[2]);
    },
  };
}

export default createRomTickets;
