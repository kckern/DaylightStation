/**
 * HubSessionControl — the device session API for playback-hub speakers.
 *
 * A `speaker-<color>` device has no screen and never acks a WebSocket
 * command, so the screen session control (SessionControlService) answers every
 * remote press to it with a 502. This class answers the same calls
 * DeviceSessionApiService makes (transport, queue, config, input, session,
 * claim, handoff, sendCommand, getSnapshot) by driving the hub's own remote
 * routes through the gateway (`POST /api/playback/<slot>/<action>`):
 *
 *   transport play / pause        → play / pause
 *   transport skipNext / skipPrev → next / prev
 *   transport seekAbs v           → seek {seconds: v}
 *   transport seekRel v           → seek to the last known position + v
 *                                   (carried forward while playing), ≥ 0
 *   transport stop                → stop (ends the cast; the hub restores the light)
 *   queue jump {queueItemId}      → jump {index} (`hub:<slot>:<index>`, as
 *                                   HubFleetBridge publishes the queue)
 *   config volume v               → volume {volume: v}; answers the volume set
 *
 * Everything else answers `{ok:false, code:'UNSUPPORTED', error}` in plain
 * words (HTTP 422). Outcomes:
 *   - hub unreachable, or the speaker's fleet state is offline → DEVICE_OFFLINE (409)
 *   - nothing playing on the speaker → PLAYBACK_OWNER_UNAVAILABLE, the code a
 *     screen answers when it has no player ("<speaker> isn't playing anything.")
 *   - a value the hub refuses (a jump past the end) → INVALID_ENVELOPE (400)
 *   - unknown speaker → DEVICE_NOT_FOUND (404); any other hub error → DEVICE_REFUSED (502)
 *
 * Idempotency matches SessionControlService: the same commandId with the same
 * request within 60 s replays the first answer (and shares one in flight);
 * with a different request it is IDEMPOTENCY_CONFLICT.
 *
 * After a press lands, `refresh()` (the status broadcaster's refreshNow) reads
 * the hub at once, so the remote sees the new state without waiting for the
 * next 3 s status tick.
 *
 * @module media/playback-hub/application/HubSessionControl
 */

import { HUB_SPEAKER_ID_PREFIX as SPEAKER_PREFIX } from '../../../../../../shared/contracts/media/hubSpeaker.mjs';
const DEFAULT_IDEMPOTENCY_TTL_MS = 60000;

const TRANSPORT_TO_HUB = Object.freeze({
  play: 'play', pause: 'pause', skipNext: 'next', skipPrev: 'prev', stop: 'stop',
});

const TRANSPORT_WORDS = Object.freeze({
  goLive: 'A speaker has no live edge to return to.',
  retry: 'A speaker has nothing to retry; play it again instead.',
  rate: "A speaker's playback speed can't change.",
});

const CONFIG_WORDS = Object.freeze({
  shuffle: "Shuffle can't change on a speaker while it plays; start the playlist again shuffled.",
  repeat: "Repeat can't change on a speaker.",
  shader: 'A speaker has no picture to shade.',
  playbackRate: "A speaker's playback speed can't change.",
});

const QUEUE_WORDS = "A speaker's queue can't be changed from here; you can jump to a track in it.";

const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/** The name a person knows a speaker by: its configured label or name, else its color. */
function speakerLabel(device, color) {
  const extras = device?.extras && typeof device.extras === 'object' ? device.extras : {};
  for (const key of ['label', 'name']) {
    if (typeof extras[key] === 'string' && extras[key].trim()) return extras[key].trim();
  }
  return `The ${color} speaker`;
}

export class HubSessionControl {
  #gateway;
  #configRepository;
  #liveness;
  #refresh;
  #logger;
  #clock;
  #idempotencyTtlMs;
  /** @type {Map<string, {recordedAt: number, fingerprint: string, result: Promise<object>}>} */
  #idempotency = new Map();

  /**
   * @param {{
   *   gateway: { playback: Function },
   *   configRepository: { getConfig: () => Promise<{ findDevice: (color:string) => object }> },
   *   livenessService?: { getLastSnapshot?: (deviceId:string) => object|null },
   *   refresh?: () => unknown,
   *   logger?: object,
   *   clock?: { now: () => number },
   *   idempotencyTtlMs?: number,
   * }} deps
   */
  constructor({ gateway, configRepository, livenessService = null, refresh = null, logger, clock, idempotencyTtlMs } = {}) {
    if (!gateway || typeof gateway.playback !== 'function') throw new TypeError('HubSessionControl requires a gateway with playback()');
    if (!configRepository || typeof configRepository.getConfig !== 'function') throw new TypeError('HubSessionControl requires configRepository');
    this.#gateway = gateway;
    this.#configRepository = configRepository;
    this.#liveness = livenessService;
    this.#refresh = typeof refresh === 'function' ? refresh : null;
    this.#logger = logger || console;
    this.#clock = clock || Date;
    this.#idempotencyTtlMs = isFiniteNumber(idempotencyTtlMs) && idempotencyTtlMs > 0 ? idempotencyTtlMs : DEFAULT_IDEMPOTENCY_TTL_MS;
  }

  /** Last known fleet state of the speaker (HubFleetBridge publishes it). */
  getSnapshot(deviceId) {
    return typeof this.#liveness?.getLastSnapshot === 'function' ? this.#liveness.getLastSnapshot(deviceId) : null;
  }

  transport(deviceId, { action, value, commandId } = {}) {
    return this.#run(deviceId, 'transport', action, commandId, { action, value }, (ctx) => {
      if (TRANSPORT_TO_HUB[action]) return this.#press(ctx, TRANSPORT_TO_HUB[action]);
      if (action === 'seekAbs') {
        if (!isFiniteNumber(value)) return ctx.invalid('A seek needs a number of seconds.');
        return this.#press(ctx, 'seek', { seconds: Math.max(0, value) });
      }
      if (action === 'seekRel') {
        if (!isFiniteNumber(value)) return ctx.invalid('A seek needs a number of seconds.');
        return this.#press(ctx, 'seek', { seconds: this.#relativeTarget(deviceId, value) });
      }
      return ctx.unsupported(TRANSPORT_WORDS[action] || `${ctx.label} can't do "${action}".`);
    });
  }

  queue(deviceId, commandId, params = {}) {
    const op = params?.op;
    return this.#run(deviceId, 'queue', op, commandId, params, (ctx) => {
      if (op !== 'jump') return ctx.unsupported(QUEUE_WORDS);
      const match = /^hub:(\d+):(\d+)$/.exec(String(params.queueItemId ?? ''));
      if (!match) return ctx.invalid("That isn't a track in this speaker's queue.");
      if (Number(match[1]) !== ctx.slot) return ctx.invalid(`That track is in another speaker's queue, not ${ctx.label}'s.`);
      return this.#press(ctx, 'jump', { index: Number(match[2]) });
    });
  }

  config(deviceId, { setting, value, commandId } = {}) {
    return this.#run(deviceId, 'config', setting, commandId, { setting, value }, async (ctx) => {
      if (setting !== 'volume') return ctx.unsupported(CONFIG_WORDS[setting] || `${ctx.label} has no "${setting}" setting.`);
      if (!isFiniteNumber(value)) return ctx.invalid('Volume needs a number from 0 to 100.');
      const result = await this.#press(ctx, 'volume', { volume: Math.min(100, Math.max(0, value)) });
      if (result.ok && isFiniteNumber(result.hubBody?.volume)) result.volume = result.hubBody.volume;
      return result;
    });
  }

  input(deviceId, { action, commandId } = {}) {
    return this.#refuse(deviceId, 'input', action, commandId, 'A speaker has no screen to move around on.');
  }

  session(deviceId, { action, commandId } = {}) {
    return this.#refuse(deviceId, 'session', action, commandId, "A speaker's session controls aren't available yet.");
  }

  claim(deviceId, { commandId } = {}) {
    return this.#refuse(deviceId, 'claim', 'claim', commandId, "Playback on a speaker can't be taken over; play something new on it instead.");
  }

  handoff(deviceId, { commandId } = {}) {
    return this.#refuse(deviceId, 'handoff', 'handoff', commandId, "Playback on a speaker can't move to another screen yet.");
  }

  adoptSnapshot(deviceId, commandId) {
    return this.#refuse(deviceId, 'adopt-snapshot', 'adopt', commandId, 'Use play on the speaker to start something there.');
  }

  /** A raw command envelope (callers without the per-kind methods). */
  sendCommand(envelope = {}) {
    const { targetDevice, command, commandId, params = {} } = envelope;
    switch (command) {
      case 'transport': return this.transport(targetDevice, { action: params.action, value: params.value, commandId });
      case 'queue': return this.queue(targetDevice, commandId, params);
      case 'config': return this.config(targetDevice, { setting: params.setting, value: params.value, commandId });
      default: return this.#refuse(targetDevice, command, params?.action ?? null, commandId, "A speaker can't do that.");
    }
  }

  /** A speaker's events arrive on the same device-state topic as a screen's. */
  waitForStateChange() {
    return Promise.reject(new Error('HubSessionControl.waitForStateChange: use the screen session control'));
  }

  // ---------------------------------------------------------------------------

  /**
   * Where a relative seek lands: the published position is a sample taken at
   * `meta.updatedAt` (the bridge stamps each position with the time its status
   * was read, and publishes only on change or every ~10 s), so while playing it
   * is carried forward from that moment.
   */
  #relativeTarget(deviceId, delta) {
    const entry = this.getSnapshot(deviceId);
    const snap = entry?.snapshot ?? null;
    let at = isFiniteNumber(snap?.position) ? snap.position : 0;
    if (snap?.state === 'playing') {
      const sampledAt = Date.parse(snap?.meta?.updatedAt ?? '');
      if (Number.isFinite(sampledAt)) at += Math.max(0, (this.#clock.now() - sampledAt) / 1000);
    }
    let target = Math.max(0, at + delta);
    const duration = snap?.currentItem?.duration;
    if (isFiniteNumber(duration) && duration > 1) target = Math.min(target, duration - 1);
    return Math.round(target * 10) / 10;
  }

  async #refuse(deviceId, kind, action, commandId, error) {
    const result = { ok: false, code: 'UNSUPPORTED', error, ...(commandId ? { commandId } : {}) };
    this.#log(deviceId, kind, action, result, 0);
    return result;
  }

  /**
   * Shared envelope: idempotency, speaker resolution, offline gate, logging.
   * `work(ctx)` returns a result; ctx carries slot/label and result builders.
   */
  #run(deviceId, kind, action, commandId, request, work) {
    if (typeof commandId !== 'string' || commandId.length === 0) {
      return Promise.resolve({ ok: false, code: 'INVALID_ENVELOPE', error: 'commandId required (non-empty string)' });
    }
    const fingerprint = JSON.stringify({ deviceId, kind, request });
    this.#evict();
    const seen = this.#idempotency.get(commandId);
    if (seen) {
      if (seen.fingerprint !== fingerprint) {
        this.#logger.warn?.('playback-hub.session.idempotency_conflict', { deviceId, commandId });
        return Promise.resolve({ ok: false, commandId, code: 'IDEMPOTENCY_CONFLICT', error: 'Same commandId with different payload' });
      }
      this.#logger.info?.('playback-hub.session.idempotent_replay', { deviceId, commandId });
      return seen.result;
    }
    const result = this.#execute(deviceId, kind, action, commandId, work);
    this.#idempotency.set(commandId, { recordedAt: this.#clock.now(), fingerprint, result });
    return result;
  }

  async #execute(deviceId, kind, action, commandId, work) {
    const started = this.#clock.now();
    let result;
    try {
      result = await this.#resolveAndWork(deviceId, commandId, work);
    } catch (err) {
      result = { ok: false, code: 'DEVICE_REFUSED', error: 'The playback hub could not do that.', cause: err?.message };
    }
    result.commandId = commandId;
    if (result.ok) result.appliedAt = new Date(this.#clock.now()).toISOString();
    this.#log(deviceId, kind, action, result, this.#clock.now() - started);
    const { hubBody, cause, ...answer } = result;
    if (answer.ok && this.#refresh) {
      try {
        Promise.resolve(this.#refresh()).catch(() => {});
      } catch { /* a refresh never fails a press */ }
    }
    return answer;
  }

  async #resolveAndWork(deviceId, commandId, work) {
    const color = typeof deviceId === 'string' && deviceId.startsWith(SPEAKER_PREFIX) ? deviceId.slice(SPEAKER_PREFIX.length) : '';
    if (!color) return { ok: false, code: 'DEVICE_NOT_FOUND', error: `${deviceId} is not a playback-hub speaker.` };
    let device;
    try {
      device = (await this.#configRepository.getConfig()).findDevice(color);
    } catch (err) {
      if (err?.name === 'EntityNotFoundError') return { ok: false, code: 'DEVICE_NOT_FOUND', error: `The playback hub has no ${color} speaker.` };
      throw err;
    }
    const slot = device?.position?.value;
    const label = speakerLabel(device, color);
    if (!Number.isInteger(slot)) return { ok: false, code: 'DEVICE_NOT_FOUND', error: `The playback hub has no slot for ${label}.` };

    const cached = this.getSnapshot(deviceId);
    if (cached && cached.online === false) {
      return { ok: false, code: 'DEVICE_OFFLINE', error: `${label} isn't reachable right now.`, lastKnown: cached.snapshot };
    }

    const ctx = {
      slot, label, commandId,
      unsupported: (error) => ({ ok: false, code: 'UNSUPPORTED', error }),
      invalid: (error) => ({ ok: false, code: 'INVALID_ENVELOPE', error }),
    };
    return work(ctx);
  }

  /** One hub press, its answer mapped to the session API's result envelope. */
  async #press(ctx, action, body) {
    let answer;
    try {
      answer = await this.#gateway.playback(ctx.slot, action, body);
    } catch (err) {
      if (err?.code === 'HUB_TIMEOUT' || err?.code === 'HUB_NETWORK_ERROR') {
        return { ok: false, code: 'DEVICE_OFFLINE', error: "Couldn't reach the playback hub.", cause: err.message };
      }
      return { ok: false, code: 'DEVICE_REFUSED', error: `The playback hub couldn't ${action} ${ctx.label}.`, cause: err?.message };
    }
    if (answer?.ok === true) return { ok: true, hubBody: answer.body ?? {} };
    const cause = answer?.message ?? null;
    switch (answer?.reason) {
      case 'not_playing':
        return { ok: false, code: 'PLAYBACK_OWNER_UNAVAILABLE', error: `${ctx.label} isn't playing anything.`, cause };
      case 'unknown_slot':
        return { ok: false, code: 'DEVICE_NOT_FOUND', error: `The playback hub has no slot for ${ctx.label}.`, cause };
      case 'rejected':
        return { ok: false, code: 'INVALID_ENVELOPE', error: cause || `The playback hub refused that for ${ctx.label}.`, cause };
      default:
        return { ok: false, code: 'DEVICE_REFUSED', error: `The playback hub couldn't ${action} ${ctx.label}.`, cause };
    }
  }

  #log(deviceId, kind, action, result, ms) {
    const data = { deviceId, kind, action: action ?? null, ok: result.ok === true, code: result.code ?? null, ms: Math.max(0, Math.round(ms)) };
    if (result.ok) {
      this.#logger.info?.('playback-hub.session.command', data);
    } else {
      this.#logger.warn?.('playback-hub.session.command', { ...data, error: result.error, cause: result.cause ?? null });
    }
  }

  #evict() {
    const now = this.#clock.now();
    for (const [id, entry] of this.#idempotency) {
      if (now - entry.recordedAt > this.#idempotencyTtlMs) this.#idempotency.delete(id);
    }
  }
}

export default HubSessionControl;
