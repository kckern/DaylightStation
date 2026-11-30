import { ValidationError, EntityNotFoundError } from '#domains/core/errors/index.mjs';
import { checkSchedule } from "./scheduleCheck.mjs";

/**
 * Orchestrates content launch on target devices.
 * Resolves content -> validates device -> executes launch.
 */
export class LaunchService {
  #contentCatalog;
  #deviceLauncher;
  #loadSchedule;
  #findDeviceByConstraint;
  #prepareLaunch;
  #logger;
  #supervision;
  #launchGate;

  /**
   * @param {Object} config
   * @param {Object} config.contentCatalog
   * @param {Object} config.deviceLauncher
   * @param {Function} [config.loadSchedule]
   * @param {Function} [config.findDeviceByConstraint]
   * @param {Function} [config.prepareLaunch] - async (item) => void; best-effort device
   *   prep before a launch or intent hand-off (e.g. RetroArch per-game overrides).
   *   Must not throw; errors are logged and the launch proceeds.
   * @param {Function} [config.launchGate] - async ({contentId, deviceId, item}) →
   *   {allowed, reasons} | null: may play start there? (the arcade's eligibility,
   *   which includes paid game time on an enforced device). A refusal throws
   *   403 PLAY_TIME_NEEDED (no paid time) or NOT_ELIGIBLE, before anything is
   *   prepared or launched. null / allowed: launch proceeds.
   * @param {Object} [config.logger]
  */
  constructor(config) {
    if (typeof config?.contentCatalog?.resolve !== 'function'
      || typeof config?.contentCatalog?.getItem !== 'function') {
      throw new TypeError('LaunchService requires contentCatalog with resolve() and getItem()');
    }
    if (typeof config?.deviceLauncher?.canLaunch !== 'function'
      || typeof config?.deviceLauncher?.launch !== 'function') {
      throw new TypeError('LaunchService requires deviceLauncher with canLaunch() and launch()');
    }
    this.#supervision = config.supervision ?? null;
    this.#contentCatalog = config.contentCatalog;
    this.#deviceLauncher = config.deviceLauncher;
    this.#loadSchedule = config.loadSchedule || (() => null);
    this.#findDeviceByConstraint = config.findDeviceByConstraint || (() => null);
    this.#prepareLaunch = typeof config.prepareLaunch === 'function' ? config.prepareLaunch : null;
    this.#launchGate = typeof config.launchGate === 'function' ? config.launchGate : null;
    this.#logger = config.logger || console;
  }

  /**
   * Launch content on a target device
   * @param {Object} input
   * @param {string} input.contentId - Compound ID (e.g. 'retroarch:n64/mario-kart-64')
   * @param {string} input.targetDeviceId - Device to launch on
   * @returns {Promise<{ success: boolean, contentId: string, targetDeviceId: string, title: string }>}
   */
  async launch({ contentId, targetDeviceId, accessContext }) {
    if (this.#supervision && !accessContext) await this.#supervision.authorize(accessContext);
    this.#logger.info?.('launch.service.requested', { contentId, targetDeviceId });

    // 1. Resolve content
    const resolved = this.#contentCatalog.resolve(contentId);
    if (!resolved) {
      throw new EntityNotFoundError('ContentSource', contentId);
    }

    const item = await this.#contentCatalog.getItem(resolved);
    if (!item) {
      throw new EntityNotFoundError('Content', contentId);
    }

    if (!item.launchIntent) {
      throw new ValidationError('Content is not launchable', {
        code: 'NOT_LAUNCHABLE',
        field: 'launchIntent',
        value: contentId
      });
    }

    this.#logger.debug?.('launch.service.contentResolved', { contentId, title: item.title });

    // 1.5. Check content schedule
    this.#checkContentSchedule(contentId);

    // 2. Resolve target device
    let resolvedDeviceId = targetDeviceId;
    if (!resolvedDeviceId && item.deviceConstraint) {
      resolvedDeviceId = this.#findDeviceByConstraint(item.deviceConstraint);
      if (!resolvedDeviceId) {
        throw new ValidationError('No device matches constraint', {
          code: 'NO_MATCHING_DEVICE',
          field: 'deviceConstraint',
          value: item.deviceConstraint
        });
      }
      this.#logger.info?.('launch.service.deviceAutoResolved', { constraint: item.deviceConstraint, deviceId: resolvedDeviceId });
    }

    if (!resolvedDeviceId) {
      throw new ValidationError('No target device specified and content has no device constraint', {
        code: 'NO_TARGET_DEVICE'
      });
    }

    if(this.#supervision && accessContext.deviceId!==resolvedDeviceId)throw Object.assign(new Error('KIOSK_TARGET_NOT_AUTHORIZED'),{code:'KIOSK_TARGET_NOT_AUTHORIZED',status:403});

    // 3. Validate device
    const canLaunch = await this.#deviceLauncher.canLaunch(resolvedDeviceId);
    if (!canLaunch) {
      throw new ValidationError('Target device does not support launch', {
        code: 'DEVICE_NOT_CAPABLE',
        field: 'targetDeviceId',
        value: resolvedDeviceId
      });
    }

    // 4. May play start there?
    await this.#gate({ contentId, deviceId: resolvedDeviceId, item });

    // 5. Execute
    if (this.#supervision) await this.#supervision.authorize({...accessContext, deviceId:resolvedDeviceId, activityId:contentId});
    await this.#prepare(item, contentId);
    const context = {...accessContext, deviceId:resolvedDeviceId, activityId:contentId};
    if (this.#supervision) await this.#supervision.runAuthorized(context, () => this.#deviceLauncher.launch(resolvedDeviceId, item.launchIntent));
    else await this.#deviceLauncher.launch(resolvedDeviceId, item.launchIntent);

    this.#logger.info?.('launch.service.success', { contentId, targetDeviceId: resolvedDeviceId, title: item.title });

    return { success: true, contentId, targetDeviceId: resolvedDeviceId, title: item.title };
  }

  /**
   * Resolve launch intent params for a content ID without executing.
   * Used by FKB clients to launch via fully.startIntent() instead of ADB.
   *
   * @param {string} contentId - Compound content ID
   * @param {Object} [accessContext]
   * @param {Object} [options]
   * @param {string} [options.deviceId] - the device that will start the intent
   *   (the calling kiosk); falls back to the content's device constraint.
   * @returns {Promise<{ target: string, params: Object } | null>}
   */
  async resolveIntent(contentId, accessContext, { deviceId = null } = {}) {
    if (this.#supervision && !accessContext) await this.#supervision.authorize(accessContext);
    const resolved = this.#contentCatalog.resolve(contentId);
    if (!resolved) return null;

    const item = await this.#contentCatalog.getItem(resolved);
    if (!item?.launchIntent) return null;

    if (this.#supervision) await this.#supervision.authorize({...accessContext, activityId:contentId});
    // The kiosk starts this intent itself, so the gate runs here: without paid
    // time the intent is never handed over.
    const gateDevice = accessContext?.deviceId || deviceId || (item.deviceConstraint ? this.#findDeviceByConstraint(item.deviceConstraint) : null);
    await this.#gate({ contentId, deviceId: gateDevice, item });
    await this.#prepare(item, contentId);
    if (this.#supervision) await this.#supervision.authorize({...accessContext, activityId:contentId});
    return item.launchIntent;
  }

  async #gate({ contentId, deviceId, item }) {
    if (!this.#launchGate || !deviceId) return;
    const verdict = await this.#launchGate({ contentId, deviceId, item });
    if (!verdict || verdict.allowed !== false) return;
    const reasons = verdict.reasons || [];
    const code = reasons.includes('no_play_time') ? 'PLAY_TIME_NEEDED' : 'NOT_ELIGIBLE';
    this.#logger.info?.('launch.service.refused', { contentId, deviceId, code, reasons });
    const message = code === 'PLAY_TIME_NEEDED' ? 'No game time on this screen yet' : 'Games are not allowed right now';
    throw Object.assign(new ValidationError(message, { code, details: { reasons, deviceId } }), { status: 403 });
  }

  async #prepare(item, contentId) {
    if (!this.#prepareLaunch) return;
    try {
      await this.#prepareLaunch(item);
    } catch (error) {
      this.#logger.warn?.('launch.service.prepareFailed', { contentId, error: error?.message });
    }
  }

  #checkContentSchedule(contentId) {
    const { available, nextWindow } = checkSchedule(this.#loadSchedule());

    if (!available) {
      throw new ValidationError('Games are not available right now', {
        code: 'OUTSIDE_SCHEDULE',
        details: { nextWindow }
      });
    }
  }

}

export default LaunchService;
