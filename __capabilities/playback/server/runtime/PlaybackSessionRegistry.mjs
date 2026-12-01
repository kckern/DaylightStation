/**
 * PlaybackSessionRegistry — the open sessions, one per surface.
 *
 * Playback reaches the backend as a stream of progress pings with no "started"
 * and no "stopped" marker (four scattered `play/log` call sites, none of which
 * opens anything). The lifecycle therefore has to be DERIVED, and this is where
 * the derivation keeps its state.
 *
 * ONE SESSION PER SURFACE (per player session, when the report names one: two
 * players on one phone each have their own). A ping for different content
 * supersedes: the previous session is handed back to
 * the caller to be closed. Without that, a child switching stories would leave
 * the first session open until the reaper caught it — two things "playing" on
 * one screen.
 *
 * In memory on purpose. A session is live state, meaningless after a restart:
 * if the process dies mid-play the remote's own timeout is the backstop, and
 * persisting would only resurrect sessions for content nobody is watching.
 */

import { PlaybackSession } from "../domain/entities/PlaybackSession.mjs";

// A player session id is kept apart from the surface id by a character no id holds.
const SEP = '\u0000';
const keyOf = (surfaceId, sessionId) => (sessionId ? `${surfaceId}${SEP}${sessionId}` : surfaceId);

export class PlaybackSessionRegistry {
  /** @type {Map<string, {session: PlaybackSession, surfaceId: string, sessionId: string|null}>} */
  #byKey = new Map();

  /**
   * Record a progress report, deriving the lifecycle.
   *
   * `sessionId` (optional) names the player on the surface that reported. With
   * one, the session is that player's: two players on one surface (two native
   * playbacks on a phone) each keep their own and neither supersedes the other.
   * Without one, the surface has one session, as always.
   *
   * @param {{surfaceId: string, sessionId?: string|null, contentId: string, positionMs?: number, durationMs?: number, at: number}} report
   * @returns {{session: PlaybackSession, opened: boolean, superseded: PlaybackSession|null}}
   */
  record({ surfaceId, sessionId = null, contentId, positionMs = 0, durationMs = 0, at }) {
    const key = keyOf(surfaceId, sessionId);
    const existing = this.#byKey.get(key)?.session;

    if (existing && existing.contentId === contentId && !existing.isStopped) {
      existing.advance({ positionMs, durationMs, at });
      return { session: existing, opened: false, superseded: null };
    }

    // Different content (or the old one already stopped) — supersede it.
    const superseded = existing && !existing.isStopped ? existing.stop({ at }) : null;
    const session = PlaybackSession.start({ surfaceId, contentId, positionMs, durationMs, at });
    // Re-inserted so the map's order stays the order sessions started in.
    this.#byKey.delete(key);
    this.#byKey.set(key, { session, surfaceId, sessionId: sessionId || null });
    return { session, opened: true, superseded };
  }

  /** The open session on a surface (for that player session, when named), if any. */
  get(surfaceId, sessionId = null) {
    const session = this.#byKey.get(keyOf(surfaceId, sessionId))?.session;
    return session && !session.isStopped ? session : null;
  }

  /** Every open session on a surface, whichever player reported it. */
  onSurface(surfaceId) {
    return [...this.#byKey.values()]
      .filter((e) => e.surfaceId === surfaceId && !e.session.isStopped)
      .map((e) => ({ session: e.session, sessionId: e.sessionId }));
  }

  /**
   * Move a live session to another player session id on the same surface (a
   * player that came back under a new id, still on the same item). False when
   * there is nothing to move or the target is taken.
   */
  rekey({ surfaceId, fromSessionId = null, toSessionId = null }) {
    const from = keyOf(surfaceId, fromSessionId);
    const to = keyOf(surfaceId, toSessionId);
    const entry = this.#byKey.get(from);
    if (!entry || entry.session.isStopped || from === to || this.#byKey.has(to)) return false;
    this.#byKey.delete(from);
    this.#byKey.set(to, { ...entry, sessionId: toSessionId || null });
    return true;
  }

  /**
   * Close and forget a session: that player's when `sessionId` is given, else
   * every session on the surface. Returns the (newest) closed session, or null.
   */
  close({ surfaceId, sessionId = null, at }) {
    const keys = sessionId
      ? [keyOf(surfaceId, sessionId)]
      : [...this.#byKey.entries()].filter(([, e]) => e.surfaceId === surfaceId).map(([k]) => k);
    let closed = null;
    for (const key of keys) {
      const session = this.#byKey.get(key)?.session;
      this.#byKey.delete(key);
      if (!session || session.isStopped) continue;
      session.stop({ at });
      closed = session;
    }
    return closed;
  }

  /** Every session still alive — what a keepalive timer iterates. */
  live() {
    return this.liveEntries().map((e) => e.session);
  }

  /** Every live session with the player session id it was recorded under, oldest start first. */
  liveEntries() {
    return [...this.#byKey.values()]
      .filter((e) => !e.session.isStopped)
      .map((e) => ({ session: e.session, sessionId: e.sessionId }));
  }

  /**
   * Sessions that have gone quiet. Removed from the registry and returned so the
   * caller can tell the remote they ended — a surface that crashes mid-play
   * never sends a stop, and the remote would otherwise show it playing forever.
   */
  reapStale({ now, ttlMs }) {
    const reaped = [];
    for (const [key, { session }] of this.#byKey.entries()) {
      if (session.isStopped) { this.#byKey.delete(key); continue; }
      if (session.isStale({ now, ttlMs })) {
        session.stop({ at: now });
        this.#byKey.delete(key);
        reaped.push(session);
      }
    }
    return reaped;
  }

  get size() { return this.#byKey.size; }
}

export default PlaybackSessionRegistry;
