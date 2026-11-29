export class IDeviceTransportGateway {
  buildCommand(_command) { throw new Error('buildCommand must be implemented'); }
  validateCommand(_command) { throw new Error('validateCommand must be implemented'); }
  sendCommand(_deviceId, _command, _options) { throw new Error('sendCommand must be implemented'); }
  waitForStateChange(_deviceId, _predicate, _timeoutMs) { throw new Error('waitForStateChange must be implemented'); }
  subscribeDeviceStates(_listener) { throw new Error('subscribeDeviceStates must be implemented'); }
  publishDeviceState(_state) { throw new Error('publishDeviceState must be implemented'); }
  subscribeHandlerActivity(_listener) { throw new Error('subscribeHandlerActivity must be implemented'); }
  subscribeScreenPresence(_listener) { throw new Error('subscribeScreenPresence must be implemented'); }
  subscribeScreenDisconnections(_listener) { throw new Error('subscribeScreenDisconnections must be implemented'); }
  /** Subscribers on the screen's command topic, or null when they cannot be counted. */
  screenSubscriberCount(_deviceId) { throw new Error('screenSubscriberCount must be implemented'); }
  /** Deliver a command envelope (from buildCommand) to the screen without waiting. */
  publishScreenCommand(_deviceId, _envelope) { throw new Error('publishScreenCommand must be implemented'); }
  /** Promise of the screen's ack for commandId (rejects on timeout), or null when acks cannot be awaited. */
  awaitCommandAck(_deviceId, _commandId, _timeoutMs) { throw new Error('awaitCommandAck must be implemented'); }
  /** Whether subscribeDeviceState can observe anything. */
  canObserveDeviceState() { throw new Error('canObserveDeviceState must be implemented'); }
  /** Listen to one device's state broadcasts; returns the unsubscribe. */
  subscribeDeviceState(_deviceId, _listener) { throw new Error('subscribeDeviceState must be implemented'); }
  deliverQueue(_request) { throw new Error('deliverQueue must be implemented'); }
  publishProgress(_progress) { throw new Error('publishProgress must be implemented'); }
  watchPlayback(_options) { throw new Error('watchPlayback must be implemented'); }
  /** WakeAndLoad `wake-progress` events per device (RQ-HOUSE-04). */
  subscribeWakeProgress(_listener) { throw new Error('subscribeWakeProgress must be implemented'); }
  /** Publish a device start status on `device-start:<deviceId>`. */
  publishStartStatus(_deviceId, _status) { throw new Error('publishStartStatus must be implemented'); }
}

/** The slice of the transport gateway DeviceStartStatusService depends on. */
export function isDeviceStartProgressGateway(value) {
  return value != null
    && typeof value.subscribeWakeProgress === 'function'
    && typeof value.publishStartStatus === 'function';
}

export function isDeviceTransportGateway(value) {
  return value != null
    && typeof value.buildCommand === 'function'
    && typeof value.validateCommand === 'function'
    && typeof value.sendCommand === 'function'
    && typeof value.waitForStateChange === 'function';
}

export default IDeviceTransportGateway;
