/**
 * HttpPlaybackHubAdapter — IPlaybackHubGateway via HTTP to the playback hub.
 *
 * Wire-format conventions (matches `_extensions/playback-hub/web.py`):
 *
 *   GET /api/status
 *     200 → JSON array of slot status objects
 *
 *   POST /api/play
 *     Request:
 *       {
 *         "action":      "play"|"stop"|"pause"|"next"|"prev"|"volume",
 *         "target":      "red" | "red,yellow",        // comma-joined color list
 *         "content_id":  "670208" | "spotify:track123", // optional; bare plex-ID
 *         "volume":      45,                            // optional
 *         "duration_min": 30,                           // optional
 *         "shuffle":     true,                          // optional (cast's own)
 *         "start":       "plex:582033"                  // optional (cast's own)
 *       }
 *     Responses (current hub, README "Play answers"):
 *       200 / 404 / 409 → `{ok, action, applied:[colors],
 *                          skipped:[{color, reason, message}], ...}`: read,
 *                          never thrown. 200 = something applied, 404 = every
 *                          target unknown, 409 = nothing applied.
 *     Older hubs:
 *       200 → legacy `{ok, applied:N, skipped:N}` (counts; skips become 'failed')
 *       409 without the lists → skipped[{reason:'contention'}]
 *       other 4xx/5xx → throw InfrastructureError (HUB_HTTP_ERROR)
 *     timeout → throw HUB_TIMEOUT; no connection → throw HUB_NETWORK_ERROR
 *
 *   GET /api/features
 *     200 → {features: ["shuffle","start","skip_reasons","fast_play"]}
 *     404 on a hub that predates it → no features.
 *
 * `applied` strings in the response are accepted as-is. A `skipped[].reason`
 * not in CommandResult.REASONS becomes 'failed', keeping the hub's message.
 *
 * Features: `features` is what the hub last said it supports. Read from
 * /api/status when its body carries them (an object `{slots, features}`),
 * otherwise from /api/features, fetched by getStatus() at most every
 * FEATURES_TTL_MS. Empty until seen: the hub and the backend deploy
 * separately, so nothing is assumed.
 */

import { CommandResult } from "../../domain/playback-hub/value-objects/CommandResult.mjs";
import { SlotStatus } from "../../domain/playback-hub/value-objects/SlotStatus.mjs";
import { InfrastructureError } from "#system/utils/errors/InfrastructureError.mjs";
import { HttpClient } from "#system/services/HttpClient.mjs";
import { IPlaybackHubGateway } from "../../application/playback-hub/ports/IPlaybackHubGateway.mjs";

const VALID_REASONS = new Set(CommandResult.REASONS);

export function mapHubStatus(json) {
  if (json === null || typeof json !== 'object' || Array.isArray(json)) {
    throw new InfrastructureError('playback hub status entry must be an object', {
      code: 'HUB_BAD_RESPONSE', body: typeof json
    });
  }
  return new SlotStatus({
    position: json.slot,
    color: json.color,
    bt_connected: json.bt_connected,
    paused: json.paused,
    now_playing: json.now_playing ?? null,
    volume: json.volume ?? null,
    playlist_pos: json.playlist_pos ?? null,
    playlist_count: json.playlist_count ?? null,
    armed_source: json.armed_source ?? null,
    status: typeof json.status === 'string' ? json.status : null,
    status_code: typeof json.status_code === 'string' ? json.status_code : null,
    status_detail: typeof json.status_detail === 'string' ? json.status_detail : null,
    // Remote-control fields. The hub's `position` is playback seconds (its
    // slot number is `slot`); SlotStatus drops any that are unusable.
    playing: json.playing,
    title: json.title,
    label: json.label,
    positionSec: json.position,
    durationSec: json.duration,
    trackId: json.track_id,
  });
}

/** Remote actions `POST /api/playback/<slot>/<action>` accepts. */
export const PLAYBACK_ACTIONS = Object.freeze(['toggle', 'play', 'pause', 'next', 'prev', 'seek', 'jump', 'volume', 'stop']);

const hubMessage = (body) => {
  if (!body || typeof body !== 'object') return null;
  if (typeof body.error === 'string' && body.error) return body.error;
  const skip = Array.isArray(body.skipped) ? body.skipped.find(s => s && typeof s.message === 'string' && s.message) : null;
  return skip ? skip.message : null;
};

/** A Fix waits for audio (~45 s) after a reconnect attempt (~20 s, twice). */
const FIX_TIMEOUT_MS = 120000;

/**
 * Commands wait longer than status reads: a play or stop answers at once on a
 * current hub, but `disconnect` waits up to 25 s for BlueZ, and an older hub
 * answers a play only after its Home Assistant light call (with retries).
 */
export const COMMAND_TIMEOUT_SEC_DEFAULT = 30;

/** How long a /api/features answer (or its absence) stands before asking again. */
export const FEATURES_TTL_MS = 5 * 60 * 1000;

const skipEntry = (color, reason, message) => (message ? { color, reason, message } : { color, reason });

export class HttpPlaybackHubAdapter extends IPlaybackHubGateway {
  /** @type {string} */ #baseUrl;
  /** @type {number} */ #timeoutMs;
  /** @type {number} */ #commandTimeoutMs;
  /** @type {object} */ #logger;
  /** @type {import('../../0_system/services/HttpClient.mjs').HttpClient} */ #httpClient;
  /** @type {string[]} */ #features = [];
  /** @type {number} epoch ms of the last features read (0 = never) */ #featuresAt = 0;
  /** @type {() => number} */ #now;

  /**
   * @param {{
   *   baseUrl: string,
   *   requestTimeoutSec?: number,
   *   logger?: object,
   *   httpClient?: import('../../0_system/services/HttpClient.mjs').HttpClient
   * }} opts
   */
  constructor({ baseUrl, requestTimeoutSec = 2, commandTimeoutSec = COMMAND_TIMEOUT_SEC_DEFAULT, logger, httpClient, now } = {}) {
    super();
    if (typeof baseUrl !== 'string' || baseUrl.length === 0) {
      throw new InfrastructureError('HttpPlaybackHubAdapter requires baseUrl', {
        code: 'MISSING_CONFIG', field: 'baseUrl', value: baseUrl
      });
    }
    if (typeof requestTimeoutSec !== 'number' || !Number.isFinite(requestTimeoutSec) || requestTimeoutSec <= 0) {
      throw new InfrastructureError('HttpPlaybackHubAdapter.requestTimeoutSec must be a positive number', {
        code: 'INVALID_CONFIG', field: 'requestTimeoutSec', value: requestTimeoutSec
      });
    }
    this.#baseUrl = baseUrl.replace(/\/$/, '');
    this.#timeoutMs = Math.max(1, Math.round(requestTimeoutSec * 1000));
    if (typeof commandTimeoutSec !== 'number' || !Number.isFinite(commandTimeoutSec) || commandTimeoutSec <= 0) {
      throw new InfrastructureError('HttpPlaybackHubAdapter.commandTimeoutSec must be a positive number', {
        code: 'INVALID_CONFIG', field: 'commandTimeoutSec', value: commandTimeoutSec
      });
    }
    this.#commandTimeoutMs = Math.max(this.#timeoutMs, Math.round(commandTimeoutSec * 1000));
    this.#logger = logger || console;
    this.#httpClient = httpClient || new HttpClient({ logger: this.#logger });
    this.#now = typeof now === 'function' ? now : () => Date.now();
  }

  /** What the hub last said it supports (copy). Empty until seen. */
  get features() {
    return [...this.#features];
  }

  /**
   * Ask the hub what it supports (GET /api/features), at most once per
   * FEATURES_TTL_MS unless forced. A hub without the route (404) or one that
   * cannot be reached leaves an empty list until the next try. Never throws.
   * @param {{force?: boolean}} [opts]
   * @returns {Promise<string[]>}
   */
  async refreshFeatures({ force = false } = {}) {
    if (!force && this.#featuresAt > 0 && this.#now() - this.#featuresAt < FEATURES_TTL_MS) {
      return this.features;
    }
    this.#featuresAt = this.#now();
    try {
      const response = await this.#request('GET', '/api/features', null);
      const list = response.status === 200 ? response.body?.features : null;
      this.#setFeatures(Array.isArray(list) ? list : []);
    } catch (err) {
      this.#logger.warn?.('playback-hub.features.unreadable', { error: err?.message, code: err?.code });
    }
    return this.features;
  }

  #setFeatures(list) {
    const next = list.filter(f => typeof f === 'string');
    if (next.join(',') !== this.#features.join(',')) {
      this.#logger.info?.('playback-hub.features.seen', { features: next });
    }
    this.#features = next;
  }

  /**
   * @returns {Promise<SlotStatus[]>}
   */
  async getStatus() {
    const response = await this.#request('GET', '/api/status', null);
    if (response.status >= 500 || response.status >= 400) {
      throw new InfrastructureError(
        `playback hub /api/status returned ${response.status}`,
        { code: 'HUB_HTTP_ERROR', status: response.status }
      );
    }
    const body = response.body;
    // Today the hub answers a bare array. A body shaped {slots, features}
    // carries its features inline; otherwise ask /api/features (cached).
    const json = Array.isArray(body) ? body
      : (body && typeof body === 'object' && Array.isArray(body.slots) ? body.slots : null);
    if (!json) {
      throw new InfrastructureError('playback hub /api/status: expected JSON array', {
        code: 'HUB_BAD_RESPONSE', body: typeof body
      });
    }
    if (!Array.isArray(body) && Array.isArray(body.features)) {
      this.#setFeatures(body.features);
      this.#featuresAt = this.#now();
    } else {
      await this.refreshFeatures();
    }
    return json.map(mapHubStatus);
  }

  /**
   * @param {import('../../2_domains/playback-hub/value-objects/PlayCommand.mjs').PlayCommand} playCommand
   * @param {import('../../2_domains/playback-hub/entities/HubDevice.mjs').HubDevice[]} targets
   * @returns {Promise<CommandResult>}
   */
  async sendCommand(playCommand, targets) {
    if (!Array.isArray(targets) || targets.length === 0) {
      throw new InfrastructureError('HttpPlaybackHubAdapter.sendCommand requires non-empty targets', {
        code: 'INVALID_TARGETS', value: targets
      });
    }
    const targetColors = targets.map(d => d.color.value);
    const body = this.#buildPlayBody(playCommand, targetColors);
    const response = await this.#request('POST', '/api/play', body, this.#commandTimeoutMs);

    const listed = response.body && typeof response.body === 'object'
      && Array.isArray(response.body.applied) && Array.isArray(response.body.skipped);
    if ((response.status === 404 || response.status === 409) && listed) {
      // A current hub: nothing applied, and the body says why per target.
      return this.#parseCommandResult(response.body, targetColors);
    }

    if (response.status === 409) {
      // Hub explicitly signalled "another command in flight" / busy state.
      // Map every requested target to skipped[contention] — caller can retry.
      return new CommandResult({
        applied: [],
        skipped: targetColors.map(color => ({ color, reason: 'contention' }))
      });
    }

    if (response.status >= 400) {
      throw new InfrastructureError(
        `playback hub /api/play returned ${response.status}`,
        { code: 'HUB_HTTP_ERROR', status: response.status, body: response.body }
      );
    }

    return this.#parseCommandResult(response.body, targetColors);
  }

  /**
   * GET /api/verify/<color> — sample the BT sink's PipeWire monitor port
   * and return the peak-meter snapshot.
   *
   * @param {string} color
   * @returns {Promise<{
   *   color: string,
   *   sink: string,
   *   peak_dbfs: number|null,
   *   audio_flowing: boolean,
   *   sampled_ms: number,
   *   bt_connected: boolean
   * }>}
   */
  async verifyAudio(color) {
    const path = `/api/verify/${encodeURIComponent(color)}`;
    const response = await this.#request('GET', path, null);
    if (response.status >= 400) {
      throw new InfrastructureError(
        `playback hub ${path} returned ${response.status}`,
        { code: 'HUB_HTTP_ERROR', status: response.status, body: response.body }
      );
    }
    const body = response.body;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new InfrastructureError(`playback hub ${path}: expected JSON object`, {
        code: 'HUB_BAD_RESPONSE', body: typeof body
      });
    }
    return body;
  }

  /**
   * POST /api/fix/<color> — reconnect, restart the slot's player if needed,
   * confirm it plays. The hub answers with one plain line in `result`; a 4xx
   * with that shape (unknown slot) is returned, not thrown.
   *
   * @param {string} color
   * @returns {Promise<{ok:boolean, code:string, result:string, status?:string, status_code?:string, status_detail?:string}>}
   */
  async fixSlot(color) {
    const path = `/api/fix/${encodeURIComponent(color)}`;
    const response = await this.#request('POST', path, {}, FIX_TIMEOUT_MS);
    const body = response.body;
    if (body && typeof body === 'object' && typeof body.result === 'string') {
      return body;
    }
    throw new InfrastructureError(`playback hub ${path} returned ${response.status}`, {
      code: 'HUB_HTTP_ERROR', status: response.status, body
    });
  }

  /**
   * POST /api/playback/<slot>/<action> — one remote-control press.
   *
   * Answers (never thrown):
   *   { ok: true,  body }                               the hub applied it
   *   { ok: false, reason: 'not_playing', message }     409, or a 200 whose
   *                                                     `ok` is false (mpv did
   *                                                     not answer)
   *   { ok: false, reason: 'unknown_slot', message }    404
   *   { ok: false, reason: 'rejected', message }        400 (bad value)
   * Throws InfrastructureError: HUB_TIMEOUT / HUB_NETWORK_ERROR (transport),
   * HUB_HTTP_ERROR (any other status).
   *
   * Uses the command timeout: `stop` ends the session through the daemon.
   *
   * @param {number} slot
   * @param {string} action - one of PLAYBACK_ACTIONS
   * @param {object} [body] - `{seconds}` / `{index}` / `{volume}`
   */
  async playback(slot, action, body = null) {
    if (!Number.isInteger(slot) || slot < 1) {
      throw new InfrastructureError('playback hub playback: slot must be a positive integer', { code: 'INVALID_SLOT', value: slot });
    }
    if (!PLAYBACK_ACTIONS.includes(action)) {
      throw new InfrastructureError(`playback hub playback: unknown action "${action}"`, { code: 'INVALID_ACTION', value: action });
    }
    const path = `/api/playback/${slot}/${action}`;
    const response = await this.#request('POST', path, body ?? {}, this.#commandTimeoutMs);
    return this.#remoteAnswer(path, response);
  }

  /**
   * GET /api/queue/<slot> — what the slot's player has queued.
   *
   * Answers `{ ok: true, current: number|null, items: [{index, plexId, title}] }`
   * or the same `{ ok: false, reason }` shapes as playback(). Short read timeout.
   *
   * @param {number} slot
   */
  async getQueue(slot) {
    if (!Number.isInteger(slot) || slot < 1) {
      throw new InfrastructureError('playback hub getQueue: slot must be a positive integer', { code: 'INVALID_SLOT', value: slot });
    }
    const path = `/api/queue/${slot}`;
    const answer = this.#remoteAnswer(path, await this.#request('GET', path, null));
    if (!answer.ok) return answer;
    const raw = Array.isArray(answer.body?.items) ? answer.body.items : null;
    if (!raw) {
      throw new InfrastructureError(`playback hub ${path}: expected items array`, { code: 'HUB_BAD_RESPONSE' });
    }
    const items = raw
      .filter(it => it && typeof it === 'object' && Number.isInteger(it.index) && it.index >= 0)
      .map(it => ({
        index: it.index,
        plexId: typeof it.plex_id === 'string' && it.plex_id ? it.plex_id
          : (Number.isInteger(it.plex_id) ? String(it.plex_id) : null),
        title: typeof it.title === 'string' && it.title ? it.title : null,
      }));
    const current = Number.isInteger(answer.body.current) ? answer.body.current : null;
    return { ok: true, current, items };
  }

  /** @private Shared reading of a remote-control answer. */
  #remoteAnswer(path, response) {
    const { status, body } = response;
    const message = hubMessage(body);
    if (status === 409) return { ok: false, reason: 'not_playing', message };
    if (status === 404) return { ok: false, reason: 'unknown_slot', message };
    if (status === 400) return { ok: false, reason: 'rejected', message };
    if (status >= 400) {
      throw new InfrastructureError(`playback hub ${path} returned ${status}`, {
        code: 'HUB_HTTP_ERROR', status, body
      });
    }
    // The hub answers a press to a slot whose player is down with 200 and
    // `ok: false` (mpv did not answer).
    if (body && typeof body === 'object' && body.ok === false) {
      return { ok: false, reason: 'not_playing', message };
    }
    return { ok: true, body: body && typeof body === 'object' ? body : {} };
  }

  // -----------------------------------------------------------------------
  // Private — request shape
  // -----------------------------------------------------------------------

  /**
   * Build the POST body for /api/play from a PlayCommand + target colors.
   * Strips `plex:` prefix from content_id (the hub expects bare Plex IDs);
   * preserves other source prefixes (e.g. `spotify:track123` stays intact).
   * @private
   */
  #buildPlayBody(playCommand, targetColors) {
    const body = {
      action: playCommand.action,
      target: targetColors.join(',')
    };
    if (playCommand.queue) {
      const { source, id } = playCommand.queue;
      body.content_id = source === 'plex' ? id : `${source}:${id}`;
    }
    if (playCommand.volume !== null && playCommand.volume !== undefined) {
      body.volume = playCommand.volume;
    }
    if (playCommand.durationMin !== null && playCommand.durationMin !== undefined) {
      body.duration_min = playCommand.durationMin;
    }
    if (typeof playCommand.shuffle === 'boolean') body.shuffle = playCommand.shuffle;
    if (typeof playCommand.start === 'string' && playCommand.start.length > 0) body.start = playCommand.start;
    return body;
  }

  /**
   * Parse a /api/play response body into a CommandResult.
   *
   * Accepts both:
   *   - Modern shape: `{ ok, applied: ['red'], skipped: [{color, reason, message}] }`
   *   - Legacy shape: `{ ok, action, applied: N, skipped: N }` (numeric counts)
   *
   * Legacy counts get mapped onto the requested target list — if applied > 0
   * we treat the request's targets as applied; if skipped > 0 we record them
   * as `failed` (the old hub never said why).
   * @private
   */
  #parseCommandResult(body, targetColors) {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw new InfrastructureError('playback hub /api/play: expected JSON object', {
        code: 'HUB_BAD_RESPONSE', body
      });
    }

    let applied = [];
    let skipped = [];

    if (Array.isArray(body.applied)) {
      applied = body.applied.filter(c => typeof c === 'string');
    } else if (typeof body.applied === 'number' && body.applied > 0) {
      // Legacy: numeric count → all requested targets were applied.
      applied = [...targetColors];
    }

    if (Array.isArray(body.skipped)) {
      skipped = body.skipped
        .filter(s => s && typeof s === 'object' && typeof s.color === 'string')
        .map(s => skipEntry(
          s.color,
          VALID_REASONS.has(s.reason) ? s.reason : 'failed',
          typeof s.message === 'string' ? s.message : null
        ));
    } else if (typeof body.skipped === 'number' && body.skipped > 0) {
      // Legacy: numeric count and no explicit colors. We don't know which
      // target failed — record every target NOT in applied as skipped.
      const appliedSet = new Set(applied);
      skipped = targetColors
        .filter(c => !appliedSet.has(c))
        .map(color => ({ color, reason: 'failed' }));
    }

    return new CommandResult({ applied, skipped });
  }

  // -----------------------------------------------------------------------
  // Private — fetch with timeout, error wrapping
  // -----------------------------------------------------------------------

  /**
   * Single chokepoint for HTTP. Always returns {status, body} on response
   * received; throws InfrastructureError on network / timeout failure.
   * @private
   */
  async #request(method, path, body, timeoutMs = this.#timeoutMs) {
    const url = `${this.#baseUrl}${path}`;

    let response;
    try {
      response = await this.#httpClient.requestRaw(method, url, {
        body: body === undefined ? null : body,
        headers: { 'Accept': 'application/json' },
        responseType: 'text',
        timeout: timeoutMs
      });
    } catch (err) {
      // HttpClient surfaces network/timeout as HttpError; map to hub errors.
      // AbortError (timeout) is coded 'TIMEOUT' by HttpError.fromNetworkError.
      if (err && (err.code === 'TIMEOUT' || err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
        throw new InfrastructureError(
          `playback hub request timeout after ${timeoutMs}ms: ${method} ${path}`,
          { code: 'HUB_TIMEOUT', timeoutMs, method, path }
        );
      }
      throw new InfrastructureError(
        `playback hub network error: ${method} ${path}: ${err.message}`,
        { code: 'HUB_NETWORK_ERROR', method, path, cause: err.message }
      );
    }

    // Parse body — defensively. Empty body for some error responses is fine.
    const text = typeof response.data === 'string' ? response.data : '';
    let parsed = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        // Non-JSON body — leave parsed as null; status decides next step.
      }
    }
    return { status: response.status, body: parsed };
  }
}

export default HttpPlaybackHubAdapter;
