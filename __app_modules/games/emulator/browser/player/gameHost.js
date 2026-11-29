/**
 * GameHost — what a page that embeds GamePlayer grants a game.
 *
 * GamePlayer does the work any play needs (game resolution, engine config,
 * saves, the fresh/load/claim launch flow, session metering, the budget clock).
 * Everything that belongs to WHERE the game is played comes from the host: who
 * the player is and how to ask, whether a grown-up must open the arcade, what
 * the play costs, Bluetooth, household effects, and the fullscreen chrome.
 *
 * A host is a plain object and every member is optional. A missing member
 * falls back to the standalone default below, so `standaloneGameHost()` is the
 * host a page with nothing to grant gets: anonymous play, no prompts, no
 * effects, no Bluetooth, an open gate.
 *
 * Members (see __docs/reference/gaming/emulator-resilience.md, "Player and host"):
 *
 *   surface        string   reported on every play observation
 *   deviceId       string|null   the meter's device; null = no session reporter
 *   logger         child logger; logNamespace prefixes every player event
 *   identity       { current, canVerify, verify, cancel, resolvePerson }
 *   admission      null | { admit(game) -> Promise<{ matched }> }
 *   createGate     (game, { userId }) -> governance gate for EmulatorConsole
 *   useBluetooth   React hook -> the Bluetooth screen object, or null
 *   btInventory    BlueZ inventory feed for connect/disconnect toasts, or null
 *   overlayData    extra bezel overlay values, or undefined
 *   createEffects  null | ({ logger }) -> runEffect (household effects)
 *   renderPrompt   null | ({ view, pendingGame, launch, onCancel }) -> node
 *   chrome         { fullscreenClass() -> string, onExit() }
 *
 * Members are read individually, so a host may rebuild one without the others.
 * `logger` must keep its identity across renders: GamePlayer's reporter
 * effect is keyed on it.
 */

import getLogger from "../../../../../frontend/src/lib/logging/Logger.js";
import { DaylightMediaPath } from "../../../../../frontend/src/lib/api.mjs";
import { createOpenGate } from "../adapters/GovernanceGate.js";

export const DEFAULT_SURFACE = 'browser-emulator';
export const STANDALONE_LOG_NAMESPACE = 'game-player';

let _logger;
function standaloneLogger() {
  if (!_logger) _logger = getLogger().child({ component: STANDALONE_LOG_NAMESPACE });
  return _logger;
}

/** `?device=` from the page URL, or null. */
export function deviceIdFromLocation(location = globalThis.location) {
  try {
    const value = new URLSearchParams(location?.search || '').get('device');
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

/** A person card from the user id alone: the id is the name, the photo is by id. */
export function defaultPersonCard(userId) {
  if (!userId) return null;
  return { userId, name: String(userId), avatarSrc: DaylightMediaPath(`/static/img/users/${userId}`) };
}

/** Free play: always playable, with the no-op tick EmulatorConsole may call. */
export function createStandaloneGate() {
  return { ...createOpenGate(), tick: () => {} };
}

const NO_MATCH = Object.freeze({ matched: false });

function defaultIdentity() {
  return {
    // The user to play as with no prompt. Null = anonymous: nothing persists
    // and the session is reported with userId null.
    current: () => null,
    // Can this page ask "who is playing?" (a fingerprint reader, a sign-in)?
    canVerify: () => false,
    verify: () => Promise.resolve(NO_MATCH),
    cancel: () => {},
    resolvePerson: defaultPersonCard,
  };
}

function defaultChrome() {
  return {
    fullscreenClass: () => 'fitness-emulator-fullscreen',
    onExit: () => { try { globalThis.history?.back?.(); } catch { /* nowhere to go back to */ } },
  };
}

/**
 * The host a page with nothing to grant gets. `overrides` replaces members;
 * `identity` and `chrome` merge member by member.
 */
export function standaloneGameHost(overrides = {}) {
  const o = overrides || {};
  return {
    surface: o.surface ?? DEFAULT_SURFACE,
    deviceId: o.deviceId !== undefined ? o.deviceId : deviceIdFromLocation(),
    logger: o.logger ?? standaloneLogger(),
    logNamespace: o.logNamespace ?? STANDALONE_LOG_NAMESPACE,
    identity: { ...defaultIdentity(), ...(o.identity || {}) },
    // Standalone: no admin gate here. The server admission check (plan step 5)
    // replaces this before any phone-facing route boots a game.
    admission: o.admission ?? null,
    createGate: o.createGate ?? createStandaloneGate,
    useBluetooth: o.useBluetooth ?? (() => null),
    btInventory: o.btInventory ?? null,
    overlayData: o.overlayData,
    createEffects: o.createEffects ?? null,
    renderPrompt: o.renderPrompt ?? null,
    chrome: { ...defaultChrome(), ...(o.chrome || {}) },
  };
}

/** Fill a host's missing members with the standalone defaults. */
export function resolveGameHost(host) {
  return standaloneGameHost(host || {});
}

export default standaloneGameHost;
