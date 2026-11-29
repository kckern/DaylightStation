import { buildCommandEnvelope } from '../../shared/contracts/media/envelopes.mjs';

/**
 * A device transport gateway (IDeviceTransportGateway, the WakeAndLoad slice)
 * for a screen nobody is listening on: no subscribers, no acknowledgements to
 * wait for, no device-state to observe. Commands are built with the real
 * envelope contract. Override any member to record or script it.
 */
export function idleScreenGateway(overrides = {}) {
  return {
    buildCommand: (command) => buildCommandEnvelope(command),
    publishScreenCommand: () => {},
    publishProgress: () => {},
    screenSubscriberCount: () => 0,
    awaitCommandAck: () => null,
    canObserveDeviceState: () => false,
    subscribeDeviceState: () => () => {},
    ...overrides,
  };
}
