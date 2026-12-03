// frontend/src/modules/Media/peek/PeekProvider.jsx
// Owns the ack router (ONE device-ack:* subscription) and a cache of remote
// session controllers. Multiple peeks may be active at once (C5.5); the
// local session is never touched by anything here (C5.6).
import React, { useContext, useEffect, useMemo, useRef, useCallback, useState } from 'react';
import { PeekContext } from "./PeekContext.js";
import { createAckRouter } from "./ackRouter.js";
import { createRemoteSessionController } from "./RemoteSessionController.js";
import { logIntentEvent } from "./intentLog.js";
import { createIntentStore } from "./intent.js";
import { elsewhereNotes, selfOriginIds } from "./intentControls.js";
import { deviceName } from "../fleet/deviceDisplay.js";
import { createBrowserSessionController } from "./BrowserSessionController.js";
import { createClientControlCorrelator } from "../externalControl/clientControlCorrelator.js";
import { subscribeTopicKind } from "../net/ws.js";
import { wsService } from "../../../../../frontend/src/services/WebSocketService.js";
import { FleetContext } from "../fleet/FleetProvider.jsx";
import { ClientIdentityContext } from "../identity/ClientIdentityProvider.jsx";
import mediaLog from "../logging/mediaLog.js";

export function PeekProvider({ children }) {
  const fleet = useContext(FleetContext);
  if (!fleet) throw new Error('PeekProvider must be inside FleetProvider');
  const { store: fleetStore } = fleet;
  // Every command names this device, so the screen can say who changed it
  // ("Paused by Dad's phone", RQ-STEER-21). Read at send time: a rename or a
  // late identity applies to controllers created before it.
  const identity = useContext(ClientIdentityContext);
  const originRef = useRef(null);
  originRef.current = {
    id: fleet.identity?.deviceId ?? (identity?.clientId ? `browser:${identity.clientId}` : null),
    name: typeof identity?.displayName === "string" ? identity.displayName.slice(0, 80) : null,
  };
  const commandOrigin = useMemo(() => ({
    kind: 'device',
    get id() { return originRef.current.id ?? undefined; },
    get name() { return originRef.current.name ?? undefined; },
  }), [originRef]);
  const clientId = fleet.identity?.clientId;
  const [registration, setRegistration] = useState(null);

  const ackRouterRef = useRef(null);
  if (!ackRouterRef.current) ackRouterRef.current = createAckRouter();
  const ackRouter = ackRouterRef.current;

  // One intent store for every device (peek/intent.js): Peek, the screen
  // handle, the fleet and the Home rows all read the same intent for a screen.
  const devicesRef = useRef(fleet.devices ?? []);
  devicesRef.current = fleet.devices ?? [];
  const intentStoreRef = useRef(null);
  if (!intentStoreRef.current) {
    intentStoreRef.current = createIntentStore({
      fleetStore,
      nameOf: (id) => deviceName(devicesRef.current.find((d) => d?.id === id), id),
      log: logIntentEvent,
      // Changed elsewhere: the screen's notes say who, except this device's own.
      elsewhere: elsewhereNotes,
      selfIds: () => selfOriginIds(originRef.current?.id),
    });
  }
  const intentStore = intentStoreRef.current;
  useEffect(() => () => intentStore.destroy(), [intentStore]);

  const controllersRef = useRef(new Map()); // deviceId -> controller
  useEffect(() => {
    if (!clientId) {
      setRegistration(null);
      return;
    }
    const correlator = createClientControlCorrelator({ controlClientId: clientId, service: wsService });
    setRegistration({ clientId, correlator });
    return () => {
      for (const [deviceId, controller] of controllersRef.current) {
        if (deviceId.startsWith('browser:')) {
          controller.destroy?.();
          controllersRef.current.delete(deviceId);
        }
      }
      correlator.dispose();
    };
  }, [clientId]);

  const [steeringByDevice, setSteeringByDevice] = useState(() => new Map());
  // STEER.1a/AC4: the screen most recently sent to or steered, for the handle.
  const [lastSteeredId, setLastSteeredId] = useState(null);

  // RemoteSessionController calls this only after a command is acknowledged
  // against fresh, currently playing playback. Merely opening a Remote never
  // reaches this callback. CastTargetProvider re-checks this identity against
  // the latest fleet snapshot before it uses the record as an idle exemption.
  const recordSteeringActivity = useCallback(({ deviceId, playback, ownerId = null }) => {
    if (typeof deviceId !== 'string' || !deviceId
      || typeof playback?.sessionId !== 'string' || !playback.sessionId
      || typeof playback?.contentId !== 'string' || !playback.contentId) return;
    setSteeringByDevice((previous) => {
      const next = new Map(previous);
      next.set(deviceId, { playback, ownerId });
      return next;
    });
    setLastSteeredId(deviceId);
  }, []);

  // DispatchProvider has already correlated this backend playback confirmation
  // to an attempt created by this browser. This records provenance only; the
  // CastTargetProvider remains the sole gate and requires fresh matching
  // receiver state before it grants any inactivity exemption.
  const recordConfirmedDispatch = useCallback((receipt) => {
    if (receipt?.ownerId !== receipt?.deviceId) return;
    recordSteeringActivity(receipt);
  }, [recordSteeringActivity]);

  useEffect(() => {
    return subscribeTopicKind('device-ack', (msg) => {
      if (typeof msg.commandId !== 'string') return;
      ackRouter.resolve({
        deviceId: msg.deviceId, commandId: msg.commandId, ok: msg.ok,
        error: msg.error, code: msg.code, appliedAt: msg.appliedAt, handoff: msg.handoff,
      });
    });
  }, [ackRouter]);

  useEffect(() => () => {
    for (const ctl of controllersRef.current.values()) ctl.destroy?.();
    controllersRef.current.clear();
  }, []);

  const getController = useCallback((deviceId) => {
    if (typeof deviceId !== 'string' || !deviceId) return null;
    if (deviceId.startsWith('browser:') && (!clientId || registration?.clientId !== clientId)) return null;
    let ctl = controllersRef.current.get(deviceId);
    if (!ctl) {
      ctl = deviceId.startsWith('browser:')
        ? createBrowserSessionController({
          deviceId, callerDeviceId: fleet.identity?.deviceId,
          fleetStore, correlator: registration.correlator, intentStore,
        })
        : createRemoteSessionController({
          deviceId, fleetStore, ackRouter, onSteeringActivity: recordSteeringActivity, intentStore,
          origin: originRef.current.id ? commandOrigin : null,
        });
      controllersRef.current.set(deviceId, ctl);
    }
    return ctl;
  }, [fleetStore, ackRouter, recordSteeringActivity, fleet.identity?.deviceId, commandOrigin, clientId, registration, intentStore]);

  const enterPeek = useCallback((deviceId) => {
    mediaLog.peekEntered({ deviceId });
    getController(deviceId);
  }, [getController]);

  const exitPeek = useCallback((deviceId) => {
    mediaLog.peekExited({ deviceId });
  }, []);

  const getSteeringActivity = useCallback(
    (deviceId) => steeringByDevice.get(deviceId) ?? null,
    [steeringByDevice]
  );

  const value = useMemo(
    () => ({ getController, enterPeek, exitPeek, getSteeringActivity, recordConfirmedDispatch, lastSteeredId, intents: intentStore }),
    [getController, enterPeek, exitPeek, getSteeringActivity, recordConfirmedDispatch, lastSteeredId, intentStore]
  );

  return <PeekContext.Provider value={value}>{children}</PeekContext.Provider>;
}

export default PeekProvider;
