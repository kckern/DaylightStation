/**
 * RoutingSessionControl — one session control for the device session API that
 * sends each device's commands to the control that can carry them.
 *
 * Screens answer over the event bus (SessionControlService). Playback-hub
 * speakers (`speaker-<color>`) have no screen to ack a command, so their
 * commands go to the hub's session control (HubSessionControl). Snapshots and
 * state waits always go to `screens`: the liveness cache and the device-state
 * topic hold speakers too. Without a speaker control (no playback hub
 * configured) every device goes to `screens`, as before.
 *
 * @module applications/devices/services
 */

import { HUB_SPEAKER_ID_PREFIX } from '#shared-contracts/media/hubSpeaker.mjs';

const ROUTED = Object.freeze([
  'transport', 'queue', 'config', 'session', 'input', 'claim', 'handoff', 'adoptSnapshot',
]);

export const isSpeakerDevice = (deviceId) => typeof deviceId === 'string' && deviceId.startsWith(HUB_SPEAKER_ID_PREFIX);

export class RoutingSessionControl {
  #screens; #speakers; #isSpeaker;

  /**
   * @param {{ screens: object, speakers?: object|null, isSpeaker?: (deviceId: string) => boolean }} deps
   */
  constructor({ screens, speakers = null, isSpeaker = isSpeakerDevice } = {}) {
    if (!screens) throw new TypeError('RoutingSessionControl requires screens');
    this.#screens = screens;
    this.#speakers = speakers;
    this.#isSpeaker = isSpeaker;
    // Offer exactly the per-kind methods the screen control offers, so
    // DeviceSessionApiService's "has a transport()?" checks see no change.
    for (const name of ROUTED) {
      if (typeof screens[name] !== 'function') continue;
      this[name] = (deviceId, ...args) => this.#for(deviceId, name)[name](deviceId, ...args);
    }
  }

  #for(deviceId, method) {
    const speakers = this.#speakers;
    return speakers && this.#isSpeaker(deviceId) && typeof speakers[method] === 'function' ? speakers : this.#screens;
  }

  sendCommand(envelope) {
    return this.#for(envelope?.targetDevice, 'sendCommand').sendCommand(envelope);
  }

  getSnapshot(deviceId) {
    return this.#screens.getSnapshot(deviceId);
  }

  waitForStateChange(deviceId, predicate, timeoutMs) {
    return this.#screens.waitForStateChange(deviceId, predicate, timeoutMs);
  }
}

export default RoutingSessionControl;
