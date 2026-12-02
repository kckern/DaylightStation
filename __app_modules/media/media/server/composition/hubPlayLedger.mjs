/**
 * playback-hub -> play ledger.
 *
 * The household play ledger (History, Carry on, started-by) is fed by play/log
 * heartbeats, which only a Player sends. The hub is headless, so plays on the
 * speakers were never recorded. It does publish lane status on
 * `playback-hub:status` every ~3 s; this turns those lanes into the same
 * PlayLedgerRecorder calls a screen's play/log makes.
 *
 * Composition, like plexHubSessions: `playback-hub` must not know the ledger
 * exists, and the ledger must not know the hub does. Lanes are read through
 * HubFleetBridge's exported pure `mapLaneToSnapshot`, so the lane -> snapshot
 * mapping is defined once.
 *
 * Starts:
 *   - The ledger opens a row only on a new item per device (its own registry),
 *     so every playing tick is passed on; repeats write nothing.
 *   - Today a lane's content is the cast's container (`plex:<playlist>`): a
 *     cast is one start. When the lane names the current track (`trackId`),
 *     each new track is a start, as phone music is. Starts follow a change of
 *     `currentItem.contentId`, never position ticks.
 *   - A new cast (a different container, or the first play after idle) takes
 *     the hint its load left in LoadOriginHints: the asking device or routine
 *     and the load's play context. Only here: every other report tells the
 *     recorder not to take a hint (`takeHint: false`), so the old cast's next
 *     track cannot use up a new load's hint. A lane active with no queue ref
 *     stays in the cast already playing. Later tracks of the same cast carry that
 *     context with `initiation: 'queue'`, as a screen's queue plays do.
 *   - A context with no surface gets `surface: 'speaker'`.
 *   - A paused lane is never a start: it only keeps an item already open
 *     alive. An idle lane ends the device's session (`playLedger.end`).
 *
 * Advisory: a ledger failure is logged and never reaches the bus or the hub.
 *
 * @module media/server/composition/hubPlayLedger
 */

import { mapLaneToSnapshot, SPEAKER_DEVICE_ID_PREFIX } from "../application/playback-hub/runtime/HubFleetBridge.mjs";

const HUB_STATUS_TOPIC = 'playback-hub:status';
const FLEET_PREFIX = 'fleet:';
const PLEX_CONTENT_PREFIX = 'plex:';
const SPEAKER_SURFACE = 'speaker';

/** @type {{ stop: Function } | null} */
let instance = null;

/** The cast's container ref (`<source>:<id>`) from the raw lane, or null. */
function castRefOf(lane) {
  const queue = lane?.now_playing?.queue;
  if (!queue || typeof queue.source !== 'string' || typeof queue.id !== 'string' || !queue.source || !queue.id) return null;
  return `${queue.source}:${queue.id}`;
}

/**
 * The current track as a content id when the lane names it (`trackId`) and
 * the mapped snapshot still carries the container: mapLaneToSnapshot on main
 * reads only the container, the remote-control mapping reads the track. Either
 * way a named track is what the ledger records.
 */
function trackContentId(lane, castRef) {
  const id = lane?.trackId;
  const track = typeof id === 'string' && id ? id : (Number.isInteger(id) && id > 0 ? String(id) : null);
  if (!track) return null;
  return castRef === null || castRef.startsWith(PLEX_CONTENT_PREFIX) ? `${PLEX_CONTENT_PREFIX}${track}` : null;
}

function speakerContext(context) {
  const ctx = context && typeof context === 'object' && !Array.isArray(context) ? context : {};
  return ctx.surface ? { ...ctx } : { ...ctx, surface: SPEAKER_SURFACE };
}

/**
 * @param {object} config
 * @param {object} config.eventBus
 * @param {object|null} config.playLedger - PlayLedgerRecorder (observe, end); absent → nothing recorded
 * @param {{takeHint: Function}|null} [config.originHints] - LoadOriginHints
 * @param {object} [config.logger]
 * @param {{now: () => number}} [config.clock]
 * @param {(epochMs:number) => string} [config.localTime] - household-local "YYYY-MM-DD HH:mm:ss"
 * @returns {{ hubPlayLedger: { stop: Function } | null }}
 */
export function createHubPlayLedger(config) {
  const { eventBus, playLedger, originHints = null, logger = console, clock = Date, localTime = null } = config || {};

  if (!eventBus?.subscribe) throw new Error('createHubPlayLedger requires eventBus');
  if (typeof playLedger?.observe !== 'function') return { hubPlayLedger: null };

  if (instance) {
    logger.warn?.('media.hub-play-ledger.already_created');
    return { hubPlayLedger: instance };
  }

  /** @type {Map<string, {castRef:string, contentId:string, castContext:Object}>} ledger id → the cast now playing */
  const casts = new Map();
  let inFlight = false;

  const local = (ms) => {
    try {
      if (typeof localTime === 'function') return localTime(ms);
    } catch { /* fall through */ }
    return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  };

  async function recordLane(lane, nowMs, nowIso) {
    let mapped = null;
    try {
      mapped = mapLaneToSnapshot(lane, nowIso);
    } catch {
      return;
    }
    if (!mapped) return;
    const { deviceId: speakerId, snapshot } = mapped;
    const deviceId = `${FLEET_PREFIX}${speakerId}`;

    if (snapshot.state === 'idle') {
      if (casts.delete(deviceId)) logger.debug?.('media.hub-play-ledger.ended', { deviceId });
      await playLedger.end?.({ deviceId, at: nowMs });
      return;
    }

    const laneRef = castRefOf(lane);
    const track = trackContentId(lane, laneRef);
    const contentId = track ?? snapshot.currentItem?.contentId;
    if (typeof contentId !== 'string' || !contentId.startsWith(PLEX_CONTENT_PREFIX)) return;
    const prev = casts.get(deviceId);
    // The cast this play belongs to. A lane can be active with no queue ref
    // (`playing: true`, `now_playing: null` while mpv loads a file): that is
    // still the cast already playing, never a new one.
    const castRef = laneRef ?? prev?.castRef ?? contentId;
    const report = {
      deviceId,
      contentId,
      atEpoch: nowMs,
      startedAt: nowIso,
      localTime: local(nowMs),
      metadata: {
        title: snapshot.currentItem?.title ?? null,
        // A lane that names its track plays songs; else the content is the cast's container.
        type: track ? 'track' : null,
      },
    };

    if (snapshot.state === 'paused') {
      // Never a start: only keeps the item already open from going stale.
      if (prev && prev.contentId === contentId) {
        await playLedger.observe({ ...report, origin: null, context: prev.castContext, takeHint: false });
      }
      return;
    }

    if (!prev || prev.castRef !== castRef) {
      const hint = originHints?.takeHint?.(deviceId, nowMs) ?? null;
      const castContext = speakerContext(hint?.context);
      const result = await playLedger.observe({ ...report, origin: hint?.origin ?? null, context: castContext, takeHint: false });
      casts.set(deviceId, { castRef, contentId, castContext });
      logger.info?.('media.hub-play-ledger.cast', {
        deviceId, contentId, castRef, opened: result?.opened ?? null,
        origin: hint?.origin?.kind ?? null, initiation: castContext.initiation ?? null,
      });
      return;
    }

    if (prev.contentId !== contentId) {
      const result = await playLedger.observe({ ...report, origin: null, context: { ...prev.castContext, initiation: 'queue' }, takeHint: false });
      casts.set(deviceId, { ...prev, contentId });
      logger.debug?.('media.hub-play-ledger.track', { deviceId, contentId, opened: result?.opened ?? null });
      return;
    }

    // The same item still playing: keeps it live (a heartbeat, as play/log is).
    await playLedger.observe({ ...report, origin: null, context: prev.castContext, takeHint: false });
  }

  async function handleStatus(status) {
    const devices = status?.devices;
    if (!Array.isArray(devices) || inFlight) return;
    inFlight = true;
    const nowMs = clock.now();
    const nowIso = new Date(nowMs).toISOString();
    try {
      for (const lane of devices) {
        try {
          await recordLane(lane, nowMs, nowIso);
        } catch (error) {
          // Advisory: a ledger that fails must never stop the music or the
          // hub's status loop, nor the other speakers' records.
          const color = lane && typeof lane === 'object' ? lane.color : null;
          logger.warn?.('media.hub-play-ledger.record_failed', {
            deviceId: typeof color === 'string' ? `${FLEET_PREFIX}${SPEAKER_DEVICE_ID_PREFIX}${color}` : null, error: error?.message,
          });
        }
      }
    } finally {
      inFlight = false;
    }
  }

  // Returned so a caller that awaits its handlers (tests) sees the tick finish.
  const unsubscribe = eventBus.subscribe(HUB_STATUS_TOPIC, (payload) => handleStatus(payload?.data));

  instance = {
    stop() {
      try {
        if (typeof unsubscribe === 'function') unsubscribe();
        else eventBus.unsubscribe?.(HUB_STATUS_TOPIC, handleStatus);
      } catch {
        // shutdown is best-effort
      }
    },
  };

  logger.info?.('media.hub-play-ledger.started');
  return { hubPlayLedger: instance };
}

/** Stop and tear down. Safe during shutdown or test cleanup. */
export function stopHubPlayLedger() {
  if (instance) {
    instance.stop();
    instance = null;
  }
}

export default createHubPlayLedger;
