// fitnessGameHost.js — the GameHost the Fitness app grants a game.
//
// GamePlayer (games/emulator/browser/player/) does the generic work; this hook
// supplies what playing inside Fitness adds: the household fingerprint
// (useIdentity + UnlockPrompt), names from the fitness roster, the admin
// fingerprint that opens the arcade, the coin economy gate, the Bluetooth
// screen and remote buttons, and household effects (garage lights). See
// games/emulator/browser/player/gameHost.js for the contract.

import React, { useCallback, useMemo } from 'react';
import { DaylightMediaPath } from "../../../../../../frontend/src/lib/api.mjs";
import getLogger from "../../../../../../frontend/src/lib/logging/Logger.js";
import { isKioskEnv } from '@/lib/kioskEnv.js';
import { createEffectClient } from "../../../../../games/emulator/browser/core/effectClient.js";
import { fleetRequestDevice } from "../../../../../games/emulator/browser/player/gameHost.js";
import { buildFitnessGameGate } from "./fitnessGameGate.js";
import { useIdentity } from "../../identity/useIdentity.js";
import UnlockPrompt from "../../player/overlays/UnlockPrompt.jsx";
import { fullscreenClass } from "./emulatorGameWidgetLayout.js";
import { useBluetoothScreenBluetooth } from "../../lib/remoteButtons/remoteButtonsContext.js";

export const FITNESS_LOG_NAMESPACE = 'fitness-emulator';

/** The fingerprint reader lives on the garage kiosk only. */
const canVerifyOnKiosk = () => isKioskEnv();
/** Fitness plays anonymous until someone scans; nobody is "already signed in". */
const nobodyCurrent = () => null;
const fitnessFullscreenClass = () => fullscreenClass(isKioskEnv());

/**
 * @param {object} opts
 * @param {object} [opts.fitnessContext]  roster, active player, btInventory
 * @param {string|null} [opts.deviceId]   the Fitness app's ?device= binding
 * @param {object} [opts.config]          widget config (economy, meterDeviceId)
 * @param {Function} [opts.onClose]       leave the arcade
 * @returns {object} a GameHost
 */
export function useFitnessGameHost({ fitnessContext, deviceId = null, config, onClose } = {}) {
  const logger = useMemo(() => getLogger().child({ component: FITNESS_LOG_NAMESPACE }), []);
  const { registerIdentify, registerAdmin, clearUnlock, unlockState, unlockedUser } = useIdentity();

  const getActivePlayerId = useMemo(
    () => fitnessContext?.getActivePlayerId
      || (() => fitnessContext?.fitnessSessionInstance?.roster?.[0]?.userId ?? null),
    [fitnessContext?.getActivePlayerId, fitnessContext?.fitnessSessionInstance],
  );

  // Resolve a person card (name + avatar) for a userId from the fitness roster.
  const resolvePerson = useCallback((userId) => {
    if (!userId) return null;
    const roster = fitnessContext?.userCollections?.all || [];
    const match = roster.find((u) => [u?.id, u?.slug, u?.name].filter(Boolean)
      .map((s) => String(s).toLowerCase()).includes(String(userId).toLowerCase()));
    return {
      userId,
      name: match?.displayName || match?.name || match?.title || userId,
      avatarSrc: DaylightMediaPath(`/static/img/users/${userId}`),
    };
  }, [fitnessContext]);

  const identity = useMemo(() => ({
    current: nobodyCurrent,
    canVerify: canVerifyOnKiosk,
    verify: (label) => registerIdentify(label),
    cancel: () => clearUnlock(),
    resolvePerson,
  }), [registerIdentify, clearUnlock, resolvePerson]);

  const admission = useMemo(() => ({ admit: () => registerAdmin('emulator') }), [registerAdmin]);

  // Economy: coin-metered spend is OFF by default. When config.economy.enabled
  // is on, the spender is whoever the identity surface unlocked (the
  // spend-authorization scan) else the active fitness player. buildFitnessGameGate
  // falls back to the free-play open gate when economy is off or no spender resolves.
  const createGate = useCallback(() => {
    const economyEnabled = config?.economy?.enabled === true;
    const spenderId = unlockedUser?.userId
      || (typeof getActivePlayerId === 'function' ? getActivePlayerId() : null);
    return buildFitnessGameGate({
      economyEnabled,
      getActivePlayerId: () => spenderId,
      action: config?.economy?.action || 'arcade-play',
      api: config?.economy?.api,
      settleIntervalSec: config?.economy?.settleIntervalSec,
    });
  }, [config, unlockedUser, getActivePlayerId]);

  const renderPrompt = useCallback(({ view, pendingGame, launch, onCancel }) => React.createElement(UnlockPrompt, {
    open: view === 'admin' || view === 'identify',
    state: unlockState,
    lockLabel: pendingGame
      ? (view === 'admin'
        ? `Admin unlock — ${pendingGame.title || pendingGame.id}`
        : pendingGame.saveOwner && !launch
          ? `${pendingGame.title || pendingGame.id} — ${resolvePerson(pendingGame.saveOwner)?.name || pendingGame.saveOwner}'s game`
          : `Verify — ${pendingGame.title || pendingGame.id}`)
      : null,
    unlockedUser,
    onCancel,
  }), [unlockState, unlockedUser, resolvePerson]);

  const chrome = useMemo(() => ({ fullscreenClass: fitnessFullscreenClass, onExit: onClose }), [onClose]);

  // Device identity comes from the Fitness app's persisted ?device= binding.
  // Keep the old config key as a compatibility fallback for embedded callers.
  const meterDeviceId = deviceId ?? config?.meterDeviceId ?? null;
  const btInventory = fitnessContext?.btInventory;
  // The player's own requests speak as that device (`fleet:garage-tv`): the
  // server admits a declared screen, runs effects only for one effects.yml
  // names, and writes saves only for a player its fingerprint reader verified.
  const requestDevice = fleetRequestDevice(meterDeviceId);

  return useMemo(() => ({
    surface: 'browser-emulator',
    deviceId: meterDeviceId,
    requestDevice,
    logger,
    logNamespace: FITNESS_LOG_NAMESPACE,
    identity,
    admission,
    createGate,
    useBluetooth: useBluetoothScreenBluetooth,
    btInventory,
    overlayData: undefined,
    // No device binding, no effects: the server would refuse them anyway.
    createEffects: requestDevice ? createEffectClient : null,
    renderPrompt,
    chrome,
  }), [meterDeviceId, requestDevice, logger, identity, admission, createGate, btInventory, renderPrompt, chrome]);
}

export default useFitnessGameHost;
