/**
 * HubSpeakerLoad — a content load for a playback-hub speaker.
 *
 * Hub speakers are devices.yml entries `speaker-<lane colour>` with
 * `type: speaker` (HubFleetBridge publishes their fleet state under the same
 * ids). They have no screen, no WebSocket command handler and no power or
 * display to wake: the hub owns their Bluetooth link, their light switch and
 * mpv. Sent through the screen wake-and-load steps they always ended in
 * "Screen not connected" (2026-12-01, a Media-app play of a playlist to the
 * upstairs bulb). So WakeAndLoadService hands a speaker's load to this class,
 * which sends it as the hub's own play command (SendHubCommand, the use case
 * behind POST /api/v1/playback-hub/command): one play path to the hub. It is
 * built even with no hub configured, so a speaker never falls back to the
 * screen path; it then refuses at once ("The playback hub is not set up").
 *
 * Outcomes (`hubAck` on the result):
 *  - `applied`: the colour is in the command's `applied`. Sent; it does not wait
 *    for sound (a speaker that is off takes 12–60 s to page, light and cache).
 *  - `timeout`: the use case reports the colour `unreachable` with
 *    `cause: 'timeout'` (or no cause). An older hub can hold `/api/play` past
 *    the 30 s request timeout for a speaker that is off and play anyway, so it
 *    is answered as sent: the Media app's 60 s rule on the speaker's own state
 *    decides between playing and "Didn't connect"
 *    (ops:docs/superpowers/specs/2026-12-01-cast-to-hub-speaker-design.md §3).
 *  - `unreachable` with `cause: 'network'`: the hub never got the request, so
 *    nothing will play. Refused at once: "Couldn't reach the playback hub".
 *  - any other skip, or an error the use case throws, is a refusal:
 *    `ok:false, failedStep:'load', refusal:<code>, error:<plain words>`. The
 *    skip's own `message` wins over the plain words for its code
 *    (shared/contracts/media/hubSpeaker.mjs). A reason code is never the error.
 * Nothing here retries.
 *
 * The progress stream is the screen one (`wake-progress` steps on
 * `homeline:<deviceId>`), so the Media app's progress line and the
 * device-start status work unchanged; the steps a speaker does not have are
 * published as `skipped` with `reason: 'not-applicable'`.
 *
 * The play context the Media app sends with an item action (surface,
 * initiation, entry, launchedFrom) is not carried: the hub command has no
 * field for it.
 *
 * Shuffle and a start item ride the command as `shuffle: true` and
 * `start: <content id>`: a `shuffle` item action or `shuffle=1` on the load
 * query shuffles; `start=<id>` names the item to begin at. SendHubCommand
 * destructures its input, so it ignores both until the hub path carries them
 * (TODO(BULBCAST B9): optional shuffle/start through PlayCommand and the hub
 * adapter; nothing here changes when that lands).
 *
 * A move onto a speaker (an adopt dispatch with the session's snapshot) is a
 * hub play of that session's queue: the current item's container as the
 * content, the current item as `start`, and `shuffle` when the session was
 * shuffled. It is offered only once the hub honours `start`
 * (`sendHubCommand.supports.start === true`); before that it is refused as
 * `no-handoff`. Only a session that plays one whole Plex container can move
 * (every queue item from the current item's container, more than one item);
 * any other is refused as `handoff-unsupported`, in plain words.
 *
 * @module applications/devices/services
 */
import { decodeItemAction } from '#shared-contracts/media/item-action.mjs';
import {
  HUB_SPEAKER_ID_PREFIX, speakerRefusalCode, speakerRefusalText, hubPlayableContentId,
} from '#shared-contracts/media/hubSpeaker.mjs';

export { HUB_SPEAKER_ID_PREFIX };
const HUB_SPEAKER_TYPE = 'speaker';

const PLAY_ITEM_KINDS = new Set(['playNow', 'shuffle']);
const QUEUE_OPS = new Set(['add', 'play-next', 'playNext', 'playFirst']);
const NOT_APPLICABLE = ['power', 'verify', 'volume', 'prepare', 'prewarm'];

/** The hub lane colour of a speaker device, or null for anything else. */
export function hubSpeakerColor(deviceId, device) {
  if (typeof deviceId !== 'string' || !deviceId.startsWith(HUB_SPEAKER_ID_PREFIX)) return null;
  if (device?.type !== HUB_SPEAKER_TYPE) return null;
  const color = deviceId.slice(HUB_SPEAKER_ID_PREFIX.length);
  return color.length > 0 ? color : null;
}

function parseVolume(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n) : null;
}

/**
 * What to play, from a load query: `{ contentId, kind }` or `{ refusal: <code> }`.
 * The Media app sends `play=<id>` with an `itemAction` (playNow / shuffle /
 * playNext / playFirst / add); automations send `play`, `queue` or `plex`.
 * Only a Plex rating key can play on the hub (hubPlayableContentId).
 */
export function speakerPlayRequest(query = {}) {
  let raw = null; let kind = 'play';
  if (query.itemAction != null && query.itemAction !== '') {
    let action;
    try { action = decodeItemAction(query.itemAction); } catch { action = null; }
    if (!action) return { refusal: 'invalid-request' };
    if (!PLAY_ITEM_KINDS.has(action.kind)) return { refusal: 'no-queue' };
    // Several items played as one queue (History's replay): the hub plays one
    // thing, so playing the first alone would be something other than asked.
    if (Array.isArray(action.collectionItems) && action.collectionItems.length > 1) return { refusal: 'no-queue' };
    raw = action.item.contentId; kind = action.kind;
  } else if (QUEUE_OPS.has(query.op) || query['play-next'] != null) {
    return { refusal: 'no-queue' };
  } else {
    raw = ['play', 'queue', 'contentId', 'plex'].map((key) => query[key]).find((v) => typeof v === 'string' && v) ?? null;
    if (raw === null) return { refusal: 'nothing-to-play' };
  }
  const contentId = hubPlayableContentId(raw);
  if (!contentId) return { refusal: 'unsupported-source' };
  const shuffle = kind === 'shuffle' || query.shuffle === '1' || query.shuffle === 'true' || query.shuffle === true;
  const start = hubPlayableContentId(query.start);
  return { contentId, kind, ...(shuffle ? { shuffle: true } : {}), ...(start ? { start } : {}) };
}

/** The container an item was played from: `containerContentId`, else where it was launched from. */
function itemContainerId(item) {
  // Only `containerContentId`: the Media app's queue expansion stamps it when a
  // whole container was played. `launchedFrom` is not enough: songs added one at
  // a time from an album page all carry that album, and moving them would play
  // the whole album, more than the session held.
  const id = item?.containerContentId ?? null;
  return typeof id === 'string' && id ? id : null;
}

/**
 * The container a session plays whole, or null. Read from the current item
 * only, and only when every queue item carries that same container: a queue
 * built by hand (search picks, a mix of albums) is not one container, and a
 * single song started from an album page is not the album — moving either
 * would play something else.
 */
function wholeContainerId(snapshot) {
  const container = itemContainerId(snapshot?.currentItem);
  if (!container) return null;
  const items = Array.isArray(snapshot?.queue?.items) ? snapshot.queue.items : [];
  if (items.length < 2) return null;
  return items.every((item) => itemContainerId(item) === container) ? container : null;
}

/**
 * A move onto a speaker: `{ contentId, kind, start?, shuffle? }` from the
 * session snapshot, or `{ refusal }` when the session is not one whole Plex
 * container the hub can play.
 */
export function speakerHandoffRequest(snapshot) {
  const contentId = hubPlayableContentId(wholeContainerId(snapshot));
  if (!contentId) return { refusal: 'handoff-unsupported' };
  const start = hubPlayableContentId(snapshot?.currentItem?.contentId);
  const shuffle = snapshot?.config?.shuffle === true;
  return { contentId, kind: 'handoff', ...(start ? { start } : {}), ...(shuffle ? { shuffle: true } : {}) };
}

/** The refusal code for an error the use case threw. */
function thrownRefusalCode(err) {
  if (err?.name === 'EntityNotFoundError') return 'unknown_target';
  if (err?.name === 'ValidationError') return 'invalid-request';
  return 'unreachable';
}

export class HubSpeakerLoad {
  #sendHubCommand; #clock; #logger;

  /**
   * @param {Object} deps
   * @param {{ execute(input: {action: string, target: string, contentId?: string, volume?: number|null, shuffle?: boolean, start?: string}):
   *   Promise<{applied: string[], skipped: Array<{color: string, reason: string, message?: string}>}> }|null} deps.sendHubCommand
   *   null when the household has no playback hub: every speaker load is refused.
   * @param {{ now(): number }} deps.clock
   * @param {Object} [deps.logger]
   */
  constructor({ sendHubCommand = null, clock, logger = console } = {}) {
    if (sendHubCommand !== null && typeof sendHubCommand?.execute !== 'function') {
      throw new Error('HubSpeakerLoad: sendHubCommand must have execute() or be null');
    }
    if (typeof clock?.now !== 'function') throw new Error('HubSpeakerLoad requires clock');
    this.#sendHubCommand = sendHubCommand;
    this.#clock = clock;
    this.#logger = logger;
  }

  /** Whether this device's loads go to the hub. */
  owns(deviceId, device) {
    return hubSpeakerColor(deviceId, device) !== null;
  }

  /**
   * @param {string} deviceId
   * @param {Object} query - the load query (play / queue / itemAction / volume)
   * @param {Object} ctx
   * @param {Object} ctx.device
   * @param {string} ctx.dispatchId
   * @param {number} ctx.startTime
   * @param {(step: string, status: string, extra?: Object) => void} ctx.emit - wake-progress for this dispatch
   * @param {Object|null} [ctx.adoptSnapshot]
   * @param {() => boolean} [ctx.isCancelled]
   * @returns {Promise<Object>} the wake-and-load result shape
   */
  async load(deviceId, query, { device, dispatchId, startTime, emit, adoptSnapshot = null, isCancelled = null }) {
    const color = hubSpeakerColor(deviceId, device);
    const result = { ok: false, deviceId, dispatchId, delivery: 'playback-hub', steps: {}, canProceed: false, allowOverride: false, coldWake: false, cameraAvailable: true };
    const finish = () => { result.totalElapsedMs = this.#clock.now() - startTime; return result; };
    const refuse = (code, { message = null, detail = null } = {}) => {
      const error = (typeof message === 'string' && message.trim()) ? message.trim() : (speakerRefusalText(code) ?? speakerRefusalText('not-applied'));
      emit('load', 'failed', { error, refusal: code, method: 'playback-hub' });
      result.error = error;
      result.refusal = code;
      result.failedStep = 'load';
      result.steps.load = { ok: false, error, refusal: code };
      this.#logger.warn?.('wake-and-load.hub-speaker.refused', { deviceId, dispatchId, color, refusal: code, error, detail });
      return finish();
    };

    // A move plays the session's container from its current item, so it waits
    // until the hub honours `start` (SendHubCommand `supports.start`, BULBCAST
    // B9); before that it would restart the container from track 1.
    const handoffReady = this.#sendHubCommand?.supports?.start === true;
    const request = !adoptSnapshot ? speakerPlayRequest(query)
      : handoffReady ? speakerHandoffRequest(adoptSnapshot) : { refusal: 'no-handoff' };
    const volume = parseVolume(query?.volume);
    this.#logger.info?.('wake-and-load.hub-speaker.start', {
      deviceId, dispatchId, color, contentId: request.contentId ?? null, kind: request.kind ?? null, volume,
      shuffle: request.shuffle === true, start: request.start ?? null,
      hubConfigured: this.#sendHubCommand !== null,
    });

    for (const step of NOT_APPLICABLE) {
      if (step === 'volume' && volume !== null) continue;
      emit(step, 'skipped', { reason: 'not-applicable' });
      result.steps[step] = { ok: true, skipped: 'not-applicable' };
    }
    if (volume !== null) {
      // The volume rides the play command; the hub clamps it to the slot.
      emit('volume', 'done', { level: volume, method: 'playback-hub' });
      result.steps.volume = { ok: true, level: volume };
    }

    emit('load', 'running', { method: 'playback-hub' });
    if (!this.#sendHubCommand) return refuse('not-set-up');
    if (request.refusal) return refuse(request.refusal);
    if (isCancelled?.()) {
      result.error = 'Dispatch cancelled';
      result.cancelled = true;
      result.failedStep = 'load';
      this.#logger.info?.('wake-and-load.cancelled', { deviceId, dispatchId, afterStep: 'prewarm' });
      return finish();
    }

    let commandResult;
    try {
      commandResult = await this.#sendHubCommand.execute({
        action: 'play', target: color, contentId: request.contentId, volume,
        ...(request.shuffle ? { shuffle: true } : {}),
        ...(request.start ? { start: request.start } : {}),
      });
    } catch (err) {
      return refuse(thrownRefusalCode(err), { detail: err?.message ?? String(err) });
    }
    const applied = Array.isArray(commandResult?.applied) ? commandResult.applied : [];
    let hubAck = 'applied';
    if (!applied.includes(color)) {
      const skip = (commandResult?.skipped ?? []).find((s) => s?.color === color) ?? null;
      if (skip?.reason !== 'unreachable' || skip?.cause === 'network') {
        return refuse(speakerRefusalCode(skip?.reason), { message: skip?.message ?? null, detail: skip?.reason ?? null });
      }
      // No answer in time (or no answer at all): the hub may still play it.
      hubAck = 'timeout';
      this.#logger.warn?.('wake-and-load.hub-speaker.unacknowledged', { deviceId, dispatchId, color, contentId: request.contentId });
    }

    emit('load', 'done', { method: 'playback-hub', hubAck });
    result.steps.load = { ok: true, method: 'playback-hub', contentId: request.contentId, hubAck };
    result.ok = true;
    result.canProceed = true;
    result.hubAck = hubAck;
    finish();
    this.#logger.info?.('wake-and-load.hub-speaker.sent', {
      deviceId, dispatchId, color, contentId: request.contentId, hubAck, totalElapsedMs: result.totalElapsedMs,
    });
    return result;
  }
}

export default HubSpeakerLoad;
