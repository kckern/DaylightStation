/**
 * EmulatorAccessPolicy — who may fetch a ROM, drive a household effect, and
 * read or write a player's saves. The server decides; nothing the page sends
 * names the player on its own authority.
 *
 * A caller is what the auth pipeline already established for the request:
 *
 *   userId    a signed-in person (tokenResolver: Bearer token or the session cookie)
 *   screenId  a declared fleet screen (screenIdentityResolver: `X-Daylight-Device:
 *             fleet:<id>` naming a devices.yml entry, over the house network)
 *
 * Neither is anonymous. The rules, in one place:
 *
 *   admitted    signed in, or a declared screen. Gets ROM tickets in the library,
 *               may fetch ROMs and list who has saves.
 *   effects     a declared screen named in effects.yml `screens:` only. A signed-in
 *               phone never reaches the garage lights.
 *   saves       a signed-in person reads and writes their OWN saves. A screen in
 *               settings `identityScreens` reads and writes the saves of a player
 *               whose fingerprint was matched recently (the house reader, relayed as
 *               fitness.identity.detected); each accepted save keeps that player's
 *               window open while they play. Anonymous play writes nothing.
 *
 * See __docs/reference/gaming/emulator-progress.md ("Who may save").
 */

export const SCAN_WINDOW_MS = 10 * 60 * 1000;
export const PLAY_WINDOW_MS = 2 * 60 * 60 * 1000;

const norm = (id) => String(id ?? '').trim().toLowerCase();

/**
 * Players whose identity the house reader confirmed, and for how long.
 * A scan opens a short window to START (load or claim a save); a save the
 * policy accepts keeps it open for a play session.
 */
export function createPlayerVerification({
  now = () => Date.now(), scanWindowMs = SCAN_WINDOW_MS, playWindowMs = PLAY_WINDOW_MS,
  store = null, logger = null, persistEveryMs = 60_000,
} = {}) {
  const seen = new Map(); // user -> { at, kind: 'scan' | 'play' }
  const savedAt = new Map(); // user -> when its play entry was last written
  // Kept across a restart (store): a deploy mid-game must not refuse the next save.
  try {
    for (const [id, entry] of Object.entries(store?.read?.() ?? {})) {
      if (id && Number.isFinite(entry?.at) && (entry.kind === 'scan' || entry.kind === 'play')) seen.set(norm(id), { at: entry.at, kind: entry.kind });
    }
  } catch (err) {
    logger?.warn?.('emulator.access.players_unreadable', { error: err?.message });
  }
  const live = (entry, at) => at - entry.at <= (entry.kind === 'scan' ? scanWindowMs : playWindowMs);
  function persist(at) {
    if (!store?.write) return;
    try {
      store.write(Object.fromEntries([...seen].filter(([, e]) => live(e, at))));
    } catch (err) {
      logger?.warn?.('emulator.access.players_write_failed', { error: err?.message });
    }
  }
  return {
    recordScan(userId, at = now()) {
      const id = norm(userId);
      if (!id) return;
      seen.set(id, { at, kind: 'scan' });
      persist(at);
    },
    isVerified(userId, at = now()) {
      const entry = seen.get(norm(userId));
      if (!entry) return false;
      if (live(entry, at)) return true;
      seen.delete(norm(userId));
      return false;
    },
    recordPlay(userId, at = now()) {
      const id = norm(userId);
      if (!id) return;
      seen.set(id, { at, kind: 'play' });
      // A save every 15 s would rewrite the file every 15 s; once a minute is plenty.
      if (at - (savedAt.get(id) ?? -Infinity) >= persistEveryMs) {
        savedAt.set(id, at);
        persist(at);
      }
    },
  };
}

export class EmulatorAccessPolicy {
  #verification;
  #effectScreens;
  #identityScreens;
  #logger;

  /**
   * @param {object} deps
   * @param {object} deps.verification      createPlayerVerification()
   * @param {() => string[]} deps.effectScreens    effects.yml `screens`
   * @param {() => string[]} deps.identityScreens  settings `identityScreens`
   * @param {object} [deps.logger]
   */
  constructor({ verification, effectScreens = () => [], identityScreens = () => [], logger = null }) {
    if (!verification?.isVerified) throw new Error('EmulatorAccessPolicy requires verification');
    this.#verification = verification;
    this.#effectScreens = effectScreens;
    this.#identityScreens = identityScreens;
    this.#logger = logger;
  }

  /** The caller the auth pipeline established. */
  callerOf(req) {
    const userId = typeof req?.user?.sub === 'string' && req.user.sub ? req.user.sub : null;
    const screenId = !userId && typeof req?.screen?.id === 'string' && req.screen.id ? req.screen.id : null;
    return { userId, screenId };
  }

  isAdmitted(caller) {
    return !!(caller?.userId || caller?.screenId);
  }

  /** @returns {{ ok: true } | { ok: false, status: number, code: string }} */
  effects(caller) {
    if (!caller?.screenId) return { ok: false, status: caller?.userId ? 403 : 401, code: 'effects_not_granted' };
    const screens = safeList(this.#effectScreens, this.#logger, 'effects');
    if (!screens.map(norm).includes(norm(caller.screenId))) return { ok: false, status: 403, code: 'effects_not_granted' };
    return { ok: true };
  }

  /**
   * Whose saves this request may touch. `requested` is the `?user=` the page
   * named; it is checked, never trusted.
   * @returns {{ ok: true, user: string } | { ok: false, status: number, code: string }}
   */
  saveUser(caller, requested) {
    const asked = norm(requested);
    if (caller?.userId) {
      const self = norm(caller.userId);
      if (asked && asked !== self) return { ok: false, status: 403, code: 'save_identity_mismatch' };
      return { ok: true, user: asked || self };
    }
    if (caller?.screenId) {
      if (!asked) return { ok: false, status: 400, code: 'player_required' };
      const screens = safeList(this.#identityScreens, this.#logger, 'identity').map(norm);
      if (!screens.includes(norm(caller.screenId))) return { ok: false, status: 403, code: 'identity_not_verified' };
      if (!this.#verification.isVerified(asked)) return { ok: false, status: 403, code: 'identity_not_verified' };
      return { ok: true, user: asked };
    }
    return { ok: false, status: 401, code: 'identity_required' };
  }

  /** A save the policy accepted: keep a screen-verified player's window open. */
  notePlay(caller, user) {
    if (caller?.screenId && user) this.#verification.recordPlay(user);
  }

  /** What the library tells the page about itself. */
  viewer(caller) {
    return { userId: caller?.userId ?? null, screen: caller?.screenId ?? null, admitted: this.isAdmitted(caller) };
  }
}

function safeList(read, logger, which) {
  try {
    const list = read();
    return Array.isArray(list) ? list.filter((s) => typeof s === 'string') : [];
  } catch (err) {
    logger?.warn?.('emulator.access.config_unreadable', { which, error: err?.message });
    return [];
  }
}

export default EmulatorAccessPolicy;
