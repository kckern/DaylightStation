/**
 * HubFleetBridge - projects playback-hub lane status into Fleet device-state.
 *
 * Long-running service (sibling of HubStatusBroadcaster). Subscribes to the
 * `playback-hub:status` snapshots the broadcaster publishes every ~3s and,
 * for each Bluetooth speaker lane, broadcasts a Fleet-compatible
 * SessionSnapshot on `device-state:<deviceId>` so the /media app's Fleet
 * ("Devices") view shows the speakers with live now-playing state.
 *
 * Device id scheme: `speaker-<laneKey>` where laneKey is the hub lane color
 * (e.g. `speaker-red`, `speaker-white`). Matching entries must exist in
 * devices.yml (with `fleet: true`) for the Fleet roster to render them.
 *
 * State mapping (SlotStatus -> SessionSnapshot.state):
 *   - a track is loaded (now_playing set) or the player runs (`playing`):
 *       paused -> 'paused', else 'playing'. `playing` counts even when
 *       now_playing is null: an older hub reports null until mpv has a title.
 *   - otherwise                     -> 'idle'
 *
 * What a remote needs (the phone's ScreenPlayer and the Media app's remote
 * read these; neither reads a capability list, they derive what to offer):
 *   - position             hub playback seconds (`positionSec`), else 0
 *   - currentItem.duration hub track length (`durationSec`); a remote offers
 *                          seeking only when it is known
 *   - currentItem.contentId `plex:<track id>` when known (the hub's queue
 *                          names each file's Plex id), else the playlist ref
 *   - queue.items          the hub's queue (`GET /api/queue/<slot>`), each
 *                          `{queueItemId: 'hub:<slot>:<index>', contentId,
 *                          title}`; currentIndex = the hub's playlist_pos.
 *                          Read at most every 15 s, and again whenever the
 *                          playlist position changes. A non-empty queue is
 *                          what makes a remote offer next/previous/jump.
 *   - config.volume        the hub volume
 *   - config.playbackRate  left out: a speaker has no speed, and the phone
 *                          offers speed only when a rate is reported.
 *   - config.locked        every lockable control (shuffle, repeat,
 *                          queueEdit, rate, subtitles, input): a speaker
 *                          answers each with 422.
 *
  * Publish discipline:
 *   - Publish ONLY when the mapped snapshot materially changes
 *     (reason 'initial' on first sight of a lane, 'change' after): state,
 *     track, duration, volume or queue. A playhead that moves as expected is
 *     not a change (remotes carry it forward); one more than SEEK_JUMP_SEC from
 *     where it should be (a seek) is. Each heartbeat carries a fresh position.
 *   - Re-publish a `heartbeat` for every lane every ~10s (driven by the incoming 3s status ticks — no
 *     extra timer) so DeviceLivenessService keeps the device online.
 *   - Idle lanes remain visible as idle while the hub reports them. If the
 *     hub itself goes dark, ticks stop and every lane ages out as offline.
 *
 * Defensive: malformed status payloads / lane entries are skipped (debug
 * log), and the subscription handler never throws.
 */

import {
  createEmptyQueueSnapshot,
  LOCKABLE_CONTROLS,
} from '../../../../../../../shared/contracts/media/shapes.mjs';
import { HUB_SPEAKER_ID_PREFIX } from '../../../../../../../shared/contracts/media/hubSpeaker.mjs';

export const SPEAKER_DEVICE_ID_PREFIX = HUB_SPEAKER_ID_PREFIX;

/**
 * Controls a speaker refuses (422 UNSUPPORTED), published as
 * `config.locked` so a remote can hide them: all of them.
 */
export const SPEAKER_LOCKED_CONTROLS = Object.freeze([...LOCKABLE_CONTROLS]);

/** A position this far (seconds) from where playback should have reached is a seek: publish it. */
export const SEEK_JUMP_SEC = 5;

const DEFAULT_HEARTBEAT_MS = 10000;

/** @returns {boolean} */
function isPlainObjectLike(v) {
  return v !== null && typeof v === 'object';
}

const isFiniteAtLeast = (v, min) => typeof v === 'number' && Number.isFinite(v) && v >= min;
const nonEmpty = (v) => typeof v === 'string' && v.length > 0;

/** The queue item id a hub entry is published under; HubSessionControl parses it back. */
export function hubQueueItemId(slot, index) {
  return `hub:${slot}:${index}`;
}

/**
 * Map one hub lane (SlotStatus VO or its JSON shape) to a SessionSnapshot.
 * Returns null when the lane entry is malformed.
 *
 * @param {object} lane
 * @param {string} nowIso
 * @param {{ items: Array<{index:number, plexId:string|null, title:string|null}> }|null} [hubQueue]
 *   the slot's queue as last read from the hub, or null
 * @returns {{ deviceId: string, snapshot: object } | null}
 */
export function mapLaneToSnapshot(lane, nowIso, hubQueue = null) {
  if (!isPlainObjectLike(lane)) return null;
  const color = lane.color;
  if (typeof color !== 'string' || color.length === 0) return null;

  const deviceId = `${SPEAKER_DEVICE_ID_PREFIX}${color}`;

  const np = isPlainObjectLike(lane.now_playing) ? lane.now_playing : null;
  const active = np !== null || lane.playing === true;
  const paused = lane.paused === true;
  const state = active ? (paused ? 'paused' : 'playing') : 'idle';

  // The hub's queue, while something plays. Each entry keeps its index in the
  // hub's playlist, so a jump names exactly the entry a remote picked.
  const slot = Number.isInteger(lane.position) && lane.position > 0 ? lane.position : null;
  const entries = active && slot !== null && Array.isArray(hubQueue?.items) ? hubQueue.items : [];
  const items = entries.map((entry) => {
    const item = {
      queueItemId: hubQueueItemId(slot, entry.index),
      contentId: nonEmpty(entry.plexId) ? `plex:${entry.plexId}` : `playback-hub:${color}:${entry.index}`,
      format: 'audio',
    };
    if (nonEmpty(entry.title)) item.title = entry.title;
    return item;
  });
  const pos = lane.playlist_pos;
  let currentIndex = -1;
  if (Number.isInteger(pos)) currentIndex = items.findIndex((_, i) => entries[i].index === pos);
  if (currentIndex < 0 && Number.isInteger(hubQueue?.current)) {
    currentIndex = items.findIndex((_, i) => entries[i].index === hubQueue.current);
  }
  const queueSnapshot = items.length > 0
    ? { items, currentIndex, upNextCount: 0 }
    : createEmptyQueueSnapshot();
  const currentEntry = currentIndex >= 0 ? entries[currentIndex] : null;

  let currentItem = null;
  if (active) {
    const trackId = nonEmpty(lane.trackId) ? lane.trackId
      : (currentEntry && nonEmpty(currentEntry.plexId) ? currentEntry.plexId : null);
    // Stable content ref: the track when known, else the playlist
    // ("<source>:<id>", e.g. "plex:675465"), else a lane-scoped ref.
    const queue = np && isPlainObjectLike(np.queue) ? np.queue : null;
    const contentId = trackId ? `plex:${trackId}`
      : (queue && nonEmpty(queue.source) && nonEmpty(queue.id))
        ? `${queue.source}:${queue.id}`
        : `playback-hub:${color}`;
    currentItem = { contentId, format: 'audio' };
    const title = [lane.title, np?.title, currentEntry?.title].find(nonEmpty);
    if (title) currentItem.title = title;
    if (np && nonEmpty(np.artist)) currentItem.artist = np.artist;
    const duration = isFiniteAtLeast(lane.durationSec, 0) && lane.durationSec > 0 ? lane.durationSec
      : (np && isFiniteAtLeast(np.duration, 0) ? np.duration : null);
    if (duration !== null) currentItem.duration = duration;
    if (currentIndex >= 0) currentItem.queueItemId = items[currentIndex].queueItemId;
  }

  // Playback seconds: the hub's `position` arrives as `positionSec` (the
  // SlotStatus `position` is the slot number). `time_pos` is the old name.
  const position = !active ? 0
    : isFiniteAtLeast(lane.positionSec, 0) ? lane.positionSec
      : isFiniteAtLeast(lane.time_pos, 0) ? lane.time_pos : 0;

  const rawVolume = lane.volume;
  const volume = (typeof rawVolume === 'number' && Number.isFinite(rawVolume))
    ? Math.min(100, Math.max(0, Math.round(rawVolume)))
    : 50;

  return {
    deviceId,
    snapshot: {
      sessionId: `playback-hub-${color}`,
      state,
      currentItem,
      position,
      queue: queueSnapshot,
      // No playbackRate: a speaker has no speed control to offer.
      config: { shuffle: false, repeat: 'off', shader: null, volume, locked: [...SPEAKER_LOCKED_CONTROLS] },
      meta: { ownerId: deviceId, updatedAt: nowIso },
    },
  };
}

/** How long a read of a slot's queue stands while its playlist position holds. */
export const QUEUE_REFRESH_MS = 15000;

export class HubFleetBridge {
  /** @type {{ observeHubStatus: Function, publishDeviceState: Function }} */ #realtimeGateway;
  /** @type {object} */ #logger;
  /** @type {number} */ #heartbeatMs;
  /** @type {{ now: () => number }} */ #clock;

  /** @type {Function|null} */ #unsubscribe = null;
  #started = false;
  /** @type {{ getQueue: (slot:number) => Promise<object> }|null} */ #queueSource = null;
  /** @type {number} */ #queueRefreshMs;

  /**
   * Per-lane queue read: what the hub last listed, when, at which playlist
   * position, and the lane it was read for (to re-publish when it lands).
   * @type {Map<string, { items: object[], current: number|null, read: boolean, readAt: number, playlistPos: *, inFlight: boolean, lane: object|null }>}
   */
  #queues = new Map();

  /**
   * Per-lane publish bookkeeping.
   * @type {Map<string, { fingerprint: string, state: string, position: number, lastPublishedAt: number }>}
   */
  #lanes = new Map();

  /**
   * @param {{
   *   realtimeGateway: { observeHubStatus: Function, publishDeviceState: Function },
   *   logger?: object,
   *   heartbeatMs?: number,
   *   clock?: { now: () => number }
   * }} deps
   */
  constructor({ realtimeGateway, logger, heartbeatMs = DEFAULT_HEARTBEAT_MS, clock, queueSource = null, queueRefreshMs = QUEUE_REFRESH_MS } = {}) {
    if (!realtimeGateway?.observeHubStatus || !realtimeGateway?.publishDeviceState) {
      throw new Error('HubFleetBridge: realtimeGateway required');
    }
    this.#realtimeGateway = realtimeGateway;
    this.#logger = logger || console;
    this.#heartbeatMs = heartbeatMs;
    this.#clock = clock || Date;
    this.#queueRefreshMs = queueRefreshMs;
    this.attachQueueSource(queueSource);
  }

  /**
   * Where the speakers' queues are read (the hub gateway's `getQueue`). The
   * bridge starts before the playback-hub container exists, so it is attached
   * afterwards; without one, speakers publish an empty queue.
   * @param {{ getQueue: Function }|null} source
   */
  attachQueueSource(source) {
    this.#queueSource = source && typeof source.getQueue === 'function' ? source : null;
  }

  /**
   * Subscribe to hub status snapshots. Idempotent.
   */
  start() {
    if (this.#started) return;
    this.#started = true;
    this.#unsubscribe = this.#realtimeGateway.observeHubStatus((status) => this.#handleStatus(status));
    this.#logger.info?.('playback-hub.fleet-bridge.start', {
      heartbeatMs: this.#heartbeatMs,
    });
  }

  /**
   * Unsubscribe and reset per-lane bookkeeping. Idempotent.
   */
  stop() {
    if (!this.#started) return;
    this.#started = false;
    if (typeof this.#unsubscribe === 'function') {
      try { this.#unsubscribe(); } catch { /* ignore */ }
      this.#unsubscribe = null;
    }
    this.#lanes.clear();
    this.#queues.clear();
    this.#logger.info?.('playback-hub.fleet-bridge.stop');
  }

  // ---------------------------------------------------------------------------
  // Private
  // ---------------------------------------------------------------------------

  /**
   * Handle one `playback-hub:status` publish. Never throws.
   * @param {object} status - `{ devices, fetchedAt }`
   * @private
   */
  #handleStatus(status) {
    try {
      const devices = status?.devices;
      if (!Array.isArray(devices)) {
        this.#logger.debug?.('playback-hub.fleet-bridge.skip_malformed', {
          reason: 'devices not an array',
        });
        return;
      }
      const nowMs = this.#clock.now();
      const nowIso = new Date(nowMs).toISOString();
      for (const lane of devices) {
        this.#handleLane(lane, nowMs, nowIso);
      }
    } catch (err) {
      this.#logger.warn?.('playback-hub.fleet-bridge.handle_error', {
        error: err?.message,
      });
    }
  }

  /**
   * @param {object} lane
   * @param {number} nowMs
   * @param {string} nowIso
   * @private
   */
  #handleLane(lane, nowMs, nowIso) {
    let mapped = null;
    try {
      mapped = mapLaneToSnapshot(lane, nowIso, this.#queueFor(lane, nowMs));
    } catch (err) {
      this.#logger.debug?.('playback-hub.fleet-bridge.lane_map_error', {
        error: err?.message,
      });
      return;
    }
    if (!mapped) {
      this.#logger.debug?.('playback-hub.fleet-bridge.skip_lane', {
        reason: 'malformed lane entry',
      });
      return;
    }

    const { deviceId, snapshot } = mapped;
    // Fingerprint everything except meta.updatedAt and position. Both remotes
    // carry the position forward while playing, so a moving playhead is not a
    // change: it rides the heartbeat. A seek (the position far from where
    // playback should have reached) is.
    const fingerprint = JSON.stringify({
      state: snapshot.state,
      currentItem: snapshot.currentItem,
      queue: snapshot.queue,
      config: snapshot.config,
    });

    const prev = this.#lanes.get(deviceId);
    let reason = null;
    if (!prev) {
      reason = 'initial';
    } else if (prev.fingerprint !== fingerprint) {
      reason = 'change';
    } else if (snapshot.position !== prev.position
      && Math.abs(snapshot.position - this.#expectedPosition(prev, nowMs)) > SEEK_JUMP_SEC) {
      // Moved, and not where playback would have taken it: a seek. (A
      // playhead that stands still — an older hub that reports no seconds, a
      // Bluetooth wait — is left to the heartbeat.)
      reason = 'change';
    } else if (nowMs - prev.lastPublishedAt >= this.#heartbeatMs) {
      // Idle lanes heartbeat too: the hub is always-on ambient hardware and
      // must always report — "Not reporting"/offline in the fleet is reserved
      // for gear that is truly dark. (The hub's own status feed going silent
      // still ages lanes out via DeviceLivenessService, which is correct.)
      reason = 'heartbeat';
    }

    if (!reason) return;

    this.#lanes.set(deviceId, {
      fingerprint,
      state: snapshot.state,
      position: snapshot.position,
      lastPublishedAt: nowMs,
    });

    this.#safePublish({ deviceId, snapshot, reason, ts: nowIso });
  }

  /** Where the last published position should have reached by now. @private */
  #expectedPosition(prev, nowMs) {
    const elapsed = prev.state === 'playing' ? Math.max(0, nowMs - prev.lastPublishedAt) / 1000 : 0;
    return prev.position + elapsed;
  }

  /**
   * The lane's queue as last read, starting a read when one is due: none yet,
   * older than the refresh window, or the playlist position moved. Idle lanes
   * drop theirs. Never throws; the read lands later and re-publishes the lane.
   * @private
   */
  #queueFor(lane, nowMs) {
    if (!isPlainObjectLike(lane) || typeof lane.color !== 'string') return null;
    const key = lane.color;
    const active = isPlainObjectLike(lane.now_playing) || lane.playing === true;
    const slot = Number.isInteger(lane.position) && lane.position > 0 ? lane.position : null;
    if (!active || slot === null || !this.#queueSource) {
      this.#queues.delete(key);
      return null;
    }
    let entry = this.#queues.get(key);
    if (!entry) {
      entry = { items: [], current: null, read: false, readAt: 0, playlistPos: undefined, inFlight: false, lane: null, laneAt: 0 };
      this.#queues.set(key, entry);
    }
    entry.lane = lane;
    entry.laneAt = nowMs;
    const due = !entry.read
      || nowMs - entry.readAt >= this.#queueRefreshMs
      || entry.playlistPos !== lane.playlist_pos;
    if (due && !entry.inFlight) this.#readQueue(key, slot, entry, lane.playlist_pos);
    return entry.read ? entry : null;
  }

  /** @private */
  #readQueue(key, slot, entry, playlistPos) {
    entry.inFlight = true;
    let reading;
    try {
      reading = Promise.resolve(this.#queueSource.getQueue(slot));
    } catch (err) {
      reading = Promise.reject(err);
    }
    reading.then((answer) => {
      if (answer?.ok === true) {
        entry.items = Array.isArray(answer.items) ? answer.items : [];
        entry.current = Number.isInteger(answer.current) ? answer.current : null;
      } else {
        entry.items = [];
        entry.current = null;
      }
    }, (err) => {
      entry.items = [];
      entry.current = null;
      this.#logger.debug?.('playback-hub.fleet-bridge.queue_unreadable', { color: key, error: err?.message });
    }).finally(() => {
      entry.inFlight = false;
      entry.read = true;
      entry.readAt = this.#clock.now();
      entry.playlistPos = playlistPos;
      // Publish the lane again with what was read, if it is still current —
      // at the time that lane was read, so its position is not stamped as
      // newer than it is.
      if (this.#started && this.#queues.get(key) === entry && entry.lane) {
        this.#handleLane(entry.lane, entry.laneAt, new Date(entry.laneAt).toISOString());
      }
    });
  }

  /**
   * Broadcast defensively — bridge must never take down the status loop.
   * The injected gateway preserves the existing internal/external publication
   * behavior while this workflow remains transport-agnostic.
   * @private
   */
  #safePublish(publication) {
    try {
      this.#realtimeGateway.publishDeviceState(publication);
      this.#logger.debug?.('playback-hub.fleet-bridge.publish', {
        deviceId: publication.deviceId,
        reason: publication.reason,
        state: publication.snapshot?.state,
      });
    } catch (err) {
      this.#logger.error?.('playback-hub.fleet-bridge.broadcast_error', {
        deviceId: publication.deviceId,
        error: err?.message,
      });
    }
  }
}

export default HubFleetBridge;
