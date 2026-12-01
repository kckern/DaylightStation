/**
 * PlayLedgerRecorder — turns the play/log heartbeat stream into one ledger
 * row per playback START per screen.
 *
 * Starts are derived the same way the media-server session reporter derives
 * them: PlaybackSessionRegistry.record() returning `opened` (new screen, or a
 * different item on that screen). This recorder owns its OWN registry, so the
 * ledger does not depend on a media server being configured, and it adds one
 * rule the reporter gets from its sweep timer instead: a screen that has been
 * quiet on an item for longer than `resumeGapMs` (default 15 min) and then
 * reports it again has started it again — "we came back to the film after
 * dinner" is a play.
 *
 * Advisory: a ledger failure is logged and never reaches play/log's caller.
 */
import { PlaybackSessionRegistry } from "../../../../../__capabilities/playback/server/public.mjs";
import { isEphemeralContentId } from "../../../../../__capabilities/playback/server/ephemeral-content.mjs";
import { buildPlayLedgerRow, selectPlays, PLAY_LEDGER_RETENTION_DAYS } from "../domain/playLedger.mjs";

const DEFAULT_RESUME_GAP_MS = 15 * 60 * 1000;
// A screen counts as "playing now" when it reported within this window
// (play/log heartbeats arrive every few seconds, at worst ~20 s apart).
const NOW_PLAYING_WINDOW_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export class PlayLedgerRecorder {
  #store;
  #registry;
  #resumeGapMs;
  #originHints;
  #logger;

  /**
   * @param {Object} deps
   * @param {import('./ports/IPlayLedgerDatastore.mjs').IPlayLedgerDatastore} deps.store
   * @param {number} [deps.resumeGapMs]
   * @param {{take: Function}|null} [deps.originHints] - LoadOriginHints: the
   *   origin a routine / remote load noted for the screen, used when the start
   *   itself reports none
   */
  constructor({ store, resumeGapMs = DEFAULT_RESUME_GAP_MS, registry = new PlaybackSessionRegistry(), originHints = null, logger = console }) {
    if (!store) throw new TypeError('PlayLedgerRecorder requires store');
    this.#store = store;
    this.#registry = registry;
    this.#resumeGapMs = resumeGapMs;
    this.#originHints = originHints;
    this.#logger = logger;
  }

  /**
   * A progress report from a screen.
   * Clients send `context` (how the play started, see ../domain/playContext.mjs) on
   * every report; the one on the report that opens a row is kept. A row opened by
   * the same item resuming after the gap stores `initiation: 'resumed'`.
   *
   * `sessionId` names the player on the device that reported (the phone sends
   * one per app run). With one, each player keeps its own session, so two
   * playbacks on one phone open one row each instead of one per report; without
   * one (every browser and kiosk today) the device has one session, as before.
   * A player that comes back under a new id on an item already live on the
   * device continues that session rather than starting the item again.
   * @param {{deviceId:string, sessionId?:string|null, contentId:string, atEpoch:number, startedAt:string, localTime:string, metadata?:Object, origin?:string|null, context?:Object|null}} report
   * @returns {Promise<{opened:boolean, written:boolean}>}
   */
  async observe({ deviceId, sessionId = null, contentId, atEpoch, startedAt, localTime, metadata = null, origin = null, context = null }) {
    if (!deviceId || !contentId) return { opened: false, written: false };
    sessionId = typeof sessionId === 'string' && sessionId ? sessionId : null;
    // A shared video is played once and kept nowhere: never a start in the ledger. But
    // the player IS now playing it, not what it played before, so that earlier
    // session closes (no row is written; "now playing" must not keep reporting X).
    if (isEphemeralContentId(contentId) || metadata?.ephemeral === true) {
      this.#registry.close({ surfaceId: deviceId, sessionId, at: atEpoch });
      return { opened: false, written: false };
    }
    // A player back under a new id (an app restart) on an item still live on this
    // device: carry that session over, so the restart is not a new start.
    if (sessionId && !this.#registry.get(deviceId, sessionId)) {
      const carried = this.#registry.onSurface(deviceId).find((e) => e.session.contentId === contentId);
      if (carried && !carried.session.isStale({ now: atEpoch, ttlMs: this.#resumeGapMs })) {
        this.#registry.rekey({ surfaceId: deviceId, fromSessionId: carried.sessionId, toSessionId: sessionId });
      }
    }
    // The same item coming back on this player after the resume gap is a resume,
    // whatever the client called it. Checked before the reap below, which would
    // forget the quiet session. After a backend restart the registry is empty, so
    // such a resume cannot be told from a fresh start and keeps the client's word.
    const prior = this.#registry.get(deviceId, sessionId);
    const resumed = Boolean(prior && prior.contentId === contentId
      && prior.isStale({ now: atEpoch, ttlMs: this.#resumeGapMs }));
    if (resumed) this.#registry.close({ surfaceId: deviceId, sessionId, at: atEpoch });
    // Keep the registry bounded: sessions quiet past the resume gap are gone
    // (and the next report for them is a new start anyway).
    this.#registry.reapStale({ now: atEpoch, ttlMs: this.#resumeGapMs });
    const { opened } = this.#registry.record({ surfaceId: deviceId, sessionId, contentId, at: atEpoch });
    if (!opened) return { opened: false, written: false };
    if (resumed && context && typeof context === 'object' && !Array.isArray(context)) {
      context = { ...context, initiation: 'resumed' };
    }
    if (!origin && this.#originHints) origin = this.#originHints.take(deviceId, atEpoch);
    try {
      await this.#store.append(buildPlayLedgerRow({ deviceId, contentId, startedAt, localTime, metadata, origin, context }));
      this.#logger.info?.('media.play-ledger.started', { deviceId, sessionId, contentId, origin: origin ?? null, surface: context?.surface ?? null });
      return { opened: true, written: true };
    } catch (error) {
      this.#logger.warn?.('media.play-ledger.write_failed', { deviceId, contentId, error: error.message });
      return { opened: true, written: false };
    }
  }

  /**
   * A player stopped or finished: end its session (never a start). With a
   * `sessionId` only that player's session ends; without one, every session on
   * the device does.
   * @param {{deviceId:string, sessionId?:string|null, at:number}} input
   */
  end({ deviceId, sessionId = null, at }) {
    if (!deviceId) return;
    this.#registry.close({ surfaceId: deviceId, sessionId: typeof sessionId === 'string' && sessionId ? sessionId : null, at });
  }

  /**
   * What each play/log-reporting screen is playing now — the only live view
   * of browsers and kiosks, which publish no device-state. One entry per live
   * session, so a device with two player sessions has two; on one device the
   * most recently started comes first (readers that want one item take it).
   * @param {{nowEpoch:number, withinMs?:number}} input
   * @returns {Array<{deviceId:string, screenId:string|null, contentId:string, state:'playing', position:null, sessionId:string|null}>}
   */
  nowPlaying({ nowEpoch, withinMs = NOW_PLAYING_WINDOW_MS }) {
    const live = this.#registry.liveEntries()
      .filter(({ session }) => !session.isStale({ now: nowEpoch, ttlMs: withinMs }));
    const devices = [...new Set(live.map(({ session }) => session.surfaceId))];
    return devices.flatMap((deviceId) => live.filter(({ session }) => session.surfaceId === deviceId).reverse())
      .map(({ session, sessionId }) => ({
        deviceId: session.surfaceId,
        screenId: session.surfaceId.startsWith('fleet:') ? session.surfaceId.slice(6) : null,
        contentId: session.contentId,
        state: 'playing',
        position: null,
        sessionId,
      }));
  }

  /** Open sessions held (for tests and diagnostics). */
  get liveCount() { return this.#registry.size; }

  /**
   * Query the ledger: by device and/or ISO time window, newest first.
   * Defaults to the whole retention window.
   * @param {{deviceId?:string, from?:string, to?:string, limit?:number, nowEpoch?:number}} q
   */
  async plays({ deviceId = null, from = null, to = null, limit = 100, nowEpoch = Date.now() } = {}) {
    const fromIso = from || new Date(nowEpoch - PLAY_LEDGER_RETENTION_DAYS * DAY_MS).toISOString();
    // Day buckets are local; widen by a day each side so a UTC bound never
    // drops a file whose local day straddles it.
    const dayOf = (iso, deltaDays) => {
      const t = Date.parse(iso);
      return Number.isFinite(t) ? new Date(t + deltaDays * DAY_MS).toISOString().slice(0, 10) : null;
    };
    const rows = await this.#store.list({ fromDay: dayOf(fromIso, -1), toDay: to ? dayOf(to, 1) : null });
    // Rows written before shares were kept out of the ledger are dropped on the way out.
    return selectPlays(rows.filter((r) => !isEphemeralContentId(r?.contentId)), { deviceId, from: fromIso, to, limit });
  }
}

export default PlayLedgerRecorder;
