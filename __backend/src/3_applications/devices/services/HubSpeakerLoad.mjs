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
 * behind POST /api/v1/playback-hub/command): one play path to the hub.
 *
 * Success is the colour in the command's `applied`. It does not wait for
 * sound: a speaker that is off can take 12–60 s to page, switch its light on
 * and cache. The Media app follows the speaker's fleet snapshot for that
 * (ops:docs/superpowers/specs/2026-12-01-cast-to-hub-speaker-design.md §3).
 * A colour in `skipped`, or a hub error, is a refusal with the hub's words.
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
 * @module applications/devices/services
 */
import { decodeItemAction } from '#shared-contracts/media/item-action.mjs';

export const HUB_SPEAKER_ID_PREFIX = 'speaker-';
const HUB_SPEAKER_TYPE = 'speaker';

const PLAY_ITEM_KINDS = new Set(['playNow', 'shuffle']);
const QUEUE_OPS = new Set(['add', 'play-next', 'playNext', 'playFirst']);
const NOT_APPLICABLE = ['power', 'verify', 'volume', 'prepare', 'prewarm'];

const SKIP_REASON_TEXT = {
  contention: 'The playback hub is busy with another command for it',
  unreachable: 'The playback hub did not answer',
  'not-found': 'The playback hub has no such speaker',
  'invalid-target': 'The playback hub does not know that speaker',
};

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
 * What to play, from a load query: `{ contentId }` or `{ refusal }`.
 * The Media app sends `play=<id>` with an `itemAction` (playNow / shuffle /
 * playNext / playFirst / add); automations send `play`, `queue` or `plex`.
 */
export function speakerPlayRequest(query = {}) {
  if (query.itemAction != null && query.itemAction !== '') {
    let action;
    try { action = decodeItemAction(query.itemAction); } catch { action = null; }
    if (!action) return { refusal: 'The play request could not be read' };
    if (!PLAY_ITEM_KINDS.has(action.kind)) return { refusal: 'A speaker plays one thing at a time: it has no queue to add to' };
    return { contentId: action.item.contentId, kind: action.kind };
  }
  if (QUEUE_OPS.has(query.op) || query['play-next'] != null) {
    return { refusal: 'A speaker plays one thing at a time: it has no queue to add to' };
  }
  for (const key of ['play', 'queue', 'contentId']) {
    if (typeof query[key] === 'string' && query[key]) return { contentId: query[key], kind: 'play' };
  }
  if (typeof query.plex === 'string' && query.plex) {
    return { contentId: query.plex.includes(':') ? query.plex : `plex:${query.plex}`, kind: 'play' };
  }
  return { refusal: 'Nothing a speaker can play was sent' };
}

/** The hub's own words for a thrown command error. */
function hubErrorText(err) {
  const body = err?.context?.body;
  if (body && typeof body === 'object') {
    if (typeof body.error === 'string' && body.error) return body.error;
    if (typeof body.message === 'string' && body.message) return body.message;
  }
  if (typeof body === 'string' && body.trim()) return body.trim();
  return err?.message || 'The playback hub refused the play';
}

export class HubSpeakerLoad {
  #sendHubCommand; #clock; #logger;

  /**
   * @param {Object} deps
   * @param {{ execute(input: {action: string, target: string, contentId?: string, volume?: number|null}):
   *   Promise<{applied: string[], skipped: Array<{color: string, reason: string}>}> }} deps.sendHubCommand
   * @param {{ now(): number }} deps.clock
   * @param {Object} [deps.logger]
   */
  constructor({ sendHubCommand, clock, logger = console } = {}) {
    if (typeof sendHubCommand?.execute !== 'function') throw new Error('HubSpeakerLoad requires sendHubCommand');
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
    const refuse = (error, extra = {}) => {
      emit('load', 'failed', { error, method: 'playback-hub' });
      result.error = error;
      result.failedStep = 'load';
      result.steps.load = { ok: false, error, ...extra };
      this.#logger.warn?.('wake-and-load.hub-speaker.refused', { deviceId, dispatchId, color, error, ...extra });
      return finish();
    };

    const request = adoptSnapshot
      ? { refusal: 'A speaker cannot take over a session: send it something to play' }
      : speakerPlayRequest(query);
    const volume = parseVolume(query?.volume);
    this.#logger.info?.('wake-and-load.hub-speaker.start', {
      deviceId, dispatchId, color, contentId: request.contentId ?? null, kind: request.kind ?? null, volume,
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
      commandResult = await this.#sendHubCommand.execute({ action: 'play', target: color, contentId: request.contentId, volume });
    } catch (err) {
      return refuse(hubErrorText(err), { code: err?.code ?? null });
    }
    const applied = Array.isArray(commandResult?.applied) ? commandResult.applied : [];
    if (!applied.includes(color)) {
      const skip = (commandResult?.skipped ?? []).find((s) => s?.color === color) ?? null;
      const reason = skip?.reason ?? 'not-applied';
      const why = SKIP_REASON_TEXT[reason] ?? `The playback hub did not take it`;
      return refuse(`${why} (hub: ${reason})`, { reason });
    }

    emit('load', 'done', { method: 'playback-hub' });
    result.steps.load = { ok: true, method: 'playback-hub', contentId: request.contentId };
    result.ok = true;
    result.canProceed = true;
    finish();
    this.#logger.info?.('wake-and-load.hub-speaker.applied', {
      deviceId, dispatchId, color, contentId: request.contentId, totalElapsedMs: result.totalElapsedMs,
    });
    return result;
  }
}

export default HubSpeakerLoad;
