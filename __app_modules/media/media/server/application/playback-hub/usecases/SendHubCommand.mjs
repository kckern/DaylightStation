/**
 * SendHubCommand use case.
 *
 * Translates a user-level command intent into one or more gateway calls.
 *
 * Pipeline:
 *   1. Load HubConfig from the repository.
 *   2. Expand `target` (color | comma-list | group keyword) into HubDevice[].
 *      - 'all' / 'all-private' / 'all-public' resolve from device classes.
 *      - 'red,blue' → both devices.
 *      - 'red' → single device.
 *      - Unknown color anywhere → EntityNotFoundError.
 *   3. Construct a PlayCommand VO (validates action/queue/volume invariants).
 *   4. For each target device:
 *      a. Build a per-device PlayCommand with `volume` clamped to that device's
 *         explicit-play ceiling (VolumeBounds `explicit_max`, else `max`), so a
 *         hub-wide volume request never exceeds an individual headset's
 *         safety ceiling.
 *      b. Call `gateway.sendCommand(clamped, [device])`.
 *      c. On a transport `InfrastructureError` (HUB_TIMEOUT / HUB_NETWORK_ERROR)
 *         record `skipped[{reason:'unreachable', cause:'timeout'|'network'}]`;
 *         on any other InfrastructureError (the hub answered, but with an
 *         error) record `skipped[{reason:'failed', message}]`. Do NOT abort
 *         the loop: other targets still get a chance to respond.
 *      d. Merge applied + skipped across all per-device results. A hub skip
 *         keeps its `reason` and `message` (playback hub README, "Play answers").
 *
 * Returns one merged CommandResult ({applied, skipped}); the API layer renders
 * 200/502 from it. `supports` says which per-cast fields (`shuffle`, `start`)
 * the hub has said it understands; both false until the gateway has seen the
 * hub's features, since the hub deploys separately.
 */

import { PlayCommand } from "../../../domain/playback-hub/value-objects/PlayCommand.mjs";
import { QueueRef } from "../../../domain/playback-hub/value-objects/QueueRef.mjs";
import { CommandResult } from "../../../domain/playback-hub/value-objects/CommandResult.mjs";

const GROUP_TARGETS = new Set(['all', 'all-private', 'all-public']);
/** The name a person knows a speaker by: its configured label or name, else its color. */
function speakerLabel(device) {
  const extras = device?.extras && typeof device.extras === 'object' ? device.extras : {};
  for (const key of ['label', 'name']) {
    if (typeof extras[key] === 'string' && extras[key].trim()) return extras[key].trim();
  }
  return device?.color?.value ?? 'The speaker';
}

const TRANSPORT_CAUSE = Object.freeze({ HUB_TIMEOUT: 'timeout', HUB_NETWORK_ERROR: 'network' });

export class SendHubCommand {
  /** @type {import('../ports/IPlaybackHubGateway.mjs').IPlaybackHubGateway} */ #gateway;
  /** @type {import('../ports/IHubConfigRepository.mjs').IHubConfigRepository} */ #repo;
  /** @type {object} */ #logger;

  /**
   * @param {{
   *   headsetHubGateway: import('../ports/IPlaybackHubGateway.mjs').IPlaybackHubGateway,
   *   hubConfigRepository: import('../ports/IHubConfigRepository.mjs').IHubConfigRepository,
   *   logger?: object
   * }} deps
   */
  constructor({ headsetHubGateway, hubConfigRepository, logger } = {}) {
    if (!headsetHubGateway) throw new Error('SendHubCommand: headsetHubGateway required');
    if (!hubConfigRepository) throw new Error('SendHubCommand: hubConfigRepository required');
    this.#gateway = headsetHubGateway;
    this.#repo = hubConfigRepository;
    this.#logger = logger || console;
  }

  /**
   * Which per-cast fields the hub understands, from the features the gateway
   * last saw. Both false until seen.
   * @returns {{shuffle: boolean, start: boolean}}
   */
  get supports() {
    let features = [];
    try {
      features = Array.isArray(this.#gateway.features) ? this.#gateway.features : [];
    } catch {
      features = [];
    }
    return { shuffle: features.includes('shuffle'), start: features.includes('start') };
  }

  /**
   * @param {{
   *   action: string,
   *   target: string,
   *   contentId?: string,
   *   volume?: number|null,
   *   durationMin?: number|null,
   *   resumePrevious?: boolean,
   *   shuffle?: boolean|null,
   *   start?: string|null
   * }} input
   * @returns {Promise<CommandResult>}
   */
  async execute({
    action, target, contentId = null, volume = null, durationMin = null, resumePrevious = false,
    shuffle = null, start = null
  } = {}) {
    const config = await this.#repo.getConfig();
    const targets = this.#expandTargets(target, config);

    // Build the canonical PlayCommand once — domain invariants enforced here
    // (action/queue/volume/shuffle/start validation).
    const queue = contentId != null && contentId !== '' ? QueueRef.parse(contentId) : null;
    const baseCommand = new PlayCommand({ action, queue, volume, durationMin, shuffle, start });

    const applied = [];
    const skipped = [];
    const t0 = Date.now();

    for (const device of targets) {
      const perDeviceCommand = this.#clampForDevice(baseCommand, device);
      const color = device.color.value;
      try {
        const result = await this.#gateway.sendCommand(perDeviceCommand, [device]);
        for (const c of result.applied) applied.push(c);
        for (const entry of result.skipped) {
          const out = { color: entry.color, reason: entry.reason };
          if (entry.message) out.message = entry.message;
          if (entry.cause) out.cause = entry.cause;
          skipped.push(out);
        }
      } catch (err) {
        if (err?.name !== 'InfrastructureError') throw err;
        const cause = TRANSPORT_CAUSE[err.code];
        if (cause) {
          this.#logger.warn?.('playback-hub.command.gateway_unreachable', {
            color, action, cause, code: err.code, error: err.message
          });
          skipped.push({ color, reason: 'unreachable', cause });
        } else {
          // The hub answered, with an error (an older hub answers 500 on a
          // skip). The person reads a sentence; the detail stays in the log.
          this.#logger.warn?.('playback-hub.command.hub_error', {
            color, action, code: err.code, status: err.context?.status ?? err.status, error: err.message
          });
          skipped.push({
            color,
            reason: 'failed',
            message: `${speakerLabel(device)}: the hub couldn't run that command (it may need an update).`
          });
        }
      }
    }

    this.#logger.info?.('playback-hub.command.result', {
      action,
      target,
      targets: targets.map(d => d.color.value),
      applied,
      skipped: skipped.map(s => (s.cause ? `${s.color}:${s.reason}:${s.cause}` : `${s.color}:${s.reason}`)),
      shuffle: baseCommand.shuffle,
      start: baseCommand.start,
      ms: Date.now() - t0
    });

    return new CommandResult({ applied, skipped });
  }

  /**
   * Resolve the `target` string into a HubDevice[].
   * Unknown colors anywhere in a single/list target → EntityNotFoundError (via
   * HubConfig.findDevice).
   */
  #expandTargets(target, config) {
    if (typeof target !== 'string' || target.length === 0) {
      // Reuse the PlayCommand validation path indirectly — but we want a clean
      // EntityNotFoundError-ish message. Throw a generic Error which will surface
      // as a 400/500 via the API layer's mapping; SendHubCommand's contract is
      // to validate non-empty target.
      const err = new Error('SendHubCommand.target must be a non-empty string');
      err.code = 'INVALID_TARGET';
      throw err;
    }
    if (GROUP_TARGETS.has(target)) {
      const all = config.devices;
      if (target === 'all') return [...all];
      if (target === 'all-private') return all.filter(d => d.class.isPrivate);
      if (target === 'all-public') return all.filter(d => d.class.isPublic);
    }
    const colors = target.split(',').map(s => s.trim()).filter(Boolean);
    if (colors.length === 0) {
      const err = new Error('SendHubCommand.target resolved to an empty color list');
      err.code = 'INVALID_TARGET';
      throw err;
    }
    return colors.map(color => config.findDevice(color));
  }

  /**
   * Return a PlayCommand with `volume` clamped to the device's explicit-play ceiling (VolumeBounds.ceiling({ explicit: true })).
   * For commands with no volume set, returns the original instance.
   */
  #clampForDevice(baseCommand, device) {
    if (baseCommand.volume === null) return baseCommand;
    // A command that names a volume is explicit intent (a phone dial, a level
    // set in the Media app), so it may reach the device's explicit_max. The
    // hub applies the same ceiling to the session it starts.
    const clamped = device.volumeBounds.clamp(baseCommand.volume, { explicit: true });
    if (clamped === baseCommand.volume) return baseCommand;
    return new PlayCommand({
      action: baseCommand.action,
      queue: baseCommand.queue,
      volume: clamped,
      durationMin: baseCommand.durationMin,
      shuffle: baseCommand.shuffle,
      start: baseCommand.start
    });
  }
}

export default SendHubCommand;
