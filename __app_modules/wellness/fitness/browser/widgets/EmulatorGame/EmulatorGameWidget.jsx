import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createArcadeGameSessionReporter } from "./arcadeGameSessionReporter.js";
import { createPortal } from 'react-dom';
import { DaylightAPI, DaylightMediaPath } from "../../../../../../frontend/src/lib/api.mjs";
import getLogger from "../../../../../../frontend/src/lib/logging/Logger.js";
import { isKioskEnv, isLocalDevHost } from '@/lib/kioskEnv.js';
import { EmulatorConsole } from "../../../../../games/emulator/browser/EmulatorConsole.jsx";
import { ArcadeShell } from "../../../../../games/emulator/browser/ui/ArcadeShell.jsx";
import { PlayerPanel } from "../../../../../games/emulator/browser/ui/PlayerPanel.jsx";
import { EmulatorToasts } from "../../../../../games/emulator/browser/ui/EmulatorToasts.jsx";
import { buildEjsControls } from "../../../../../games/emulator/browser/input/buildEjsControls.js";
import { createSaveClient } from "../../../../../games/emulator/browser/core/saveClient.js";
import { supportsSave, freshLaunch, loadLaunch } from "../../../../../games/emulator/browser/core/launchModel.js";
import { loadEmulatorShaders } from "../../../../../games/emulator/browser/shaders/emulatorShaders.js";
import { buildFitnessGameGate } from "./fitnessGameGate.js";
import { useIdentity } from "../../identity/useIdentity.js";
import UnlockPrompt from "../../player/overlays/UnlockPrompt.jsx";
import { fullscreenClass } from "./emulatorGameWidgetLayout.js";
import { wsService } from "../../../../../../frontend/src/services/WebSocketService.js";
import { formatClock, useArcadeGameBudget } from "./useArcadeGameBudget.js";
import { findDirectLaunchGame } from "./directLaunch.js";
import { useBluetoothScreenBluetooth } from "../../lib/remoteButtons/remoteButtonsContext.js";
import { usePaidPlay } from "./usePaidPlay.js";

const ENGINE_PATH = '/api/v1/emulator/engine/';
const DEFAULT_AUTOSAVE_SECONDS = 15;
const DEFAULT_IDLE_RELOCK_MINUTES = 10;

/**
 * Resolve the per-controller gamepad value2 override (special mappings live in
 * input.yml under each controller). Prefer a controller whose `match` regex hits
 * a connected pad; else the first controller defining an override.
 */
function resolveControllerGamepad(controllers) {
  const list = Array.isArray(controllers) ? controllers : [];
  const pads = (typeof navigator !== 'undefined' && navigator.getGamepads)
    ? Array.from(navigator.getGamepads()).filter(Boolean)
    : [];
  for (const c of list) {
    if (!c?.gamepad) continue;
    let re = null;
    try { re = c.match ? new RegExp(c.match, 'i') : null; } catch { re = null; }
    if (re && pads.some((p) => re.test(p.id))) return c.gamepad;
  }
  return list.find((c) => c?.gamepad)?.gamepad || {};
}

/**
 * EmulatorGameWidget — the "Video Games" arcade shell host.
 *
 * Browse (open) → admin-gate the FIRST launch of a session → boot fresh +
 * anonymous → optional post-launch identity (load a saver, or claim to save).
 * The console + engine lifecycle lives in EmulatorConsole; this widget owns
 * the session unlock, identity surface, and save decisions.
 */
// The Bluetooth screen's state + actions live in FitnessBluetoothContext (not
// fitnessContext). Only the components that render the screen read it, so a
// running search re-renders them and not this whole widget.
function ArcadeShellWithBluetooth(props) {
  const bluetooth = useBluetoothScreenBluetooth();
  return <ArcadeShell {...props} bluetooth={bluetooth} />;
}
function EmulatorConsoleWithBluetooth(props) {
  const bluetooth = useBluetoothScreenBluetooth();
  return <EmulatorConsole {...props} bluetooth={bluetooth} />;
}

export default function EmulatorGameWidget({ fitnessContext, deviceId = null, onClose, config, onMount, registerCloseGuard }) {
  const logger = useMemo(() => getLogger().child({ component: 'fitness-emulator' }), []);
  const { registerIdentify, registerAdmin, clearUnlock, unlockState, unlockedUser } = useIdentity();

  const [library, setLibrary] = useState(null);
  const [error, setError] = useState(null);
  const [view, setView] = useState('arcade'); // 'arcade' | 'admin' | 'identify' | 'playing'
  const [arcadeUnlocked, setArcadeUnlocked] = useState(false);
  const [pendingGame, setPendingGame] = useState(null);
  const [launch, setLaunch] = useState(null);
  const launchRef = useRef(null);
  const launchSequenceRef = useRef(0);
  const identityRequestRef = useRef(0);
  const saversRequestRef = useRef(0);
  launchRef.current = launch;
  const gameExitGuardRef = useRef(null);
  const setGameExitGuard = useCallback(guard => {
    gameExitGuardRef.current = guard; registerCloseGuard?.(guard);
  }, [registerCloseGuard]);
  useEffect(() => () => { launchRef.current = null; identityRequestRef.current++; saversRequestRef.current++; registerCloseGuard?.(null); }, [registerCloseGuard]);
  // null = this launch's save list has not arrived yet (PlayerPanel holds the
  // row's place). The ref lets a scan that started before it arrived check
  // the list as it stands when the scan ends.
  const [savers, setSavers] = useState(null);
  const saversRef = useRef(null);
  saversRef.current = savers;
  const [selectMessage, setSelectMessage] = useState(null);
  const [claimConflict, setClaimConflict] = useState(null);
  // Bumped to (re)open the game menu after a fingerprint step that ends in a
  // question or a cancel, so the choice is never left hidden behind play.
  const [menuOpenNonce, setMenuOpenNonce] = useState(0);
  const reopenMenu = useCallback(() => setMenuOpenNonce((n) => n + 1), []);
  // Arcade-level notice (e.g. "<Game> is <owner>'s game"), auto-clears.
  const [notice, setNotice] = useState(null);

  const saveClient = useMemo(() => createSaveClient(), []);
  const saveJournal = saveClient.journal;
  const getActivePlayerId = useMemo(
    () => fitnessContext?.getActivePlayerId
      || (() => fitnessContext?.fitnessSessionInstance?.roster?.[0]?.userId ?? null),
    [fitnessContext?.getActivePlayerId, fitnessContext?.fitnessSessionInstance],
  );

  const settings = library?.settings || {};
  const autosaveSeconds = Number.isFinite(Number(settings.autosaveSeconds)) ? Number(settings.autosaveSeconds) : DEFAULT_AUTOSAVE_SECONDS;
  const idleRelockMinutes = Number.isFinite(Number(settings.idleRelockMinutes)) ? Number(settings.idleRelockMinutes) : DEFAULT_IDLE_RELOCK_MINUTES;
  const adminGate = settings.adminGate !== false;
  // Paid play (household market): a child's prepaid game time, confirmed at the
  // reader, replaces the admin gate. Off unless the emulator settings say so.
  const paidPlayEnabled = settings.paidPlay === true;

  // --- Load the library once ---
  useEffect(() => {
    let alive = true;
    DaylightAPI('api/v1/emulator/library').then((lib) => {
      if (!alive) return;
      setLibrary({
        games: lib?.games || [],
        consoles: lib?.consoles || [],
        systems: lib?.systems || {},
        input: lib?.input || {},
        settings: lib?.settings || {},
      });
      logger.info('fitness-emulator.library-loaded', { games: (lib?.games || []).length, consoles: (lib?.consoles || []).length });
      onMount?.();
    }).catch((e) => {
      if (!alive) return;
      setError(e.message);
      logger.error('fitness-emulator.load-failed', { error: e.message });
      onMount?.();
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Hand the gamepad to EmulatorJS only while a game is up.
  useEffect(() => {
    window.__emulatorCapturingGamepad = view === 'playing';
    return () => { window.__emulatorCapturingGamepad = false; };
  }, [view]);

  // Report play to the household meter.
  //
  // This surface knows its own lifecycle exactly, so it reports rather than
  // being watched from outside — the same observations the inferred source
  // produces, differing only in stated confidence.
  //
  // Device identity comes from the Fitness app's persisted ?device= binding.
  // Keep the old config key as a compatibility fallback for embedded callers.
  const meterDeviceId = deviceId ?? config?.meterDeviceId ?? null;
  const stopForTimeRef = useRef(null);
  const paidPlay = usePaidPlay({
    enabled: paidPlayEnabled && !!meterDeviceId,
    deviceId: meterDeviceId,
    onStop: () => stopForTimeRef.current?.(),
    onWarn: (say) => {
      setNotice(say);
      try { if (typeof window !== 'undefined' && window.speechSynthesis) window.speechSynthesis.speak(new window.SpeechSynthesisUtterance(say)); } catch { /* speech is best effort */ }
    },
  });
  const paidPlayRef = useRef(null);
  paidPlayRef.current = paidPlay;
  if (paidPlayEnabled && !meterDeviceId) logger.warn('fitness-emulator.paid-play.no-device', {});
  const subscribeToPlay = useCallback(
    (topic, handler) => wsService.subscribe(topic, handler),
    [],
  );
  const arcadeGameBudget = useArcadeGameBudget({ deviceId: meterDeviceId, subscribe: subscribeToPlay });
  const reporterRef = useRef(null);
  useEffect(() => {
    if (!meterDeviceId) return undefined;
    const reporter = createArcadeGameSessionReporter({
      deviceId: meterDeviceId,
      post: (body) => DaylightAPI('api/v1/arcade-game-sessions/observations', body),
      getControllers: () => {
        try {
          return typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function'
            ? Array.from(navigator.getGamepads() || []).filter(Boolean).length
            : null;
        } catch { return null; }
      },
      logger,
    });
    reporterRef.current = reporter;
    return () => {
      reporter.ended();
      if (reporterRef.current === reporter) reporterRef.current = null;
    };
  }, [meterDeviceId, logger]);

  const launchKey = launch?.key ?? null;
  useEffect(() => {
    const reporter = reporterRef.current;
    const game = launch?.game;
    if (!reporter || !launchKey || !game) return undefined;
    const consoleEntry = library?.consoles?.find((entry) => entry?.system === game.system);
    reporter.started({
      state: 'paused', // loaded now; EmulatorConsole confirms first rendered play below
      userId: launch.userId ?? null,
      loadId: launchKey,
      loadedAt: new Date(launch.startedAt).toISOString(),
      content: {
        contentId: `arcade:${game.system}/${game.id}`,
        title: game.title ?? null,
        console: game.system ?? null,
        consoleLabel: consoleEntry?.label ?? null,
      },
    });
    return () => { reporter.ended(); };
    // Identity changes preserve launchKey and are reported by the next effect.
  }, [launchKey, library?.consoles, meterDeviceId]);

  useEffect(() => {
    if (launchKey && launch?.userId) reporterRef.current?.updateIdentity(launch.userId);
  }, [launchKey, launch?.userId]);

  const playingRef = useRef(false);
  const handleArcadeGameSessionStateChange = useCallback((state) => {
    paidPlayRef.current?.sample();
    playingRef.current = state === 'playing';
    if (state === 'playing') reporterRef.current?.resumed();
    else reporterRef.current?.paused();
    if (state === 'playing') paidPlayRef.current?.attach(() => playingRef.current);
  }, []);

  // Idle re-lock: while sitting at the unlocked grid, re-lock after N minutes.
  useEffect(() => {
    if (!arcadeUnlocked || view !== 'arcade' || !idleRelockMinutes) return undefined;
    const id = setTimeout(() => {
      setArcadeUnlocked(false);
      logger.info('fitness-emulator.relock', {});
    }, idleRelockMinutes * 60 * 1000);
    return () => clearTimeout(id);
  }, [arcadeUnlocked, view, idleRelockMinutes, logger]);

  // Resolve a person card (name + avatar) for a userId.
  const resolvePersonCard = useCallback((userId) => {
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

  // Identified play uses the revisioned protocol; anonymous play has no writer.
  const buildPersistence = useCallback((game, { userId, persist, intent = 'resume', claimId, replaceExisting = false }) => ({
    saveMode: game.saveMode, persist: !!persist, userId: userId || null,
    intent: userId ? intent : 'fresh', claimId, replaceExisting,
    checkpoint: persist && userId ? {
      key: { system: game.system, gameId: game.id, user: String(userId).toLowerCase() },
      client: saveClient, journal: saveJournal,
    } : null,
  }), [saveClient, saveJournal]);

  const buildLaunchContext = useCallback((game, { userId, persist }) => {
    const controls = buildEjsControls(library?.input?.keyboard || {}, resolveControllerGamepad(library?.input?.controllers));
    // Economy: coin-metered spend is OFF by default. When config.economy.enabled
    // is on, the spender is whoever the identity surface unlocked (the
    // spend-authorization scan) else the active fitness player. buildFitnessGameGate
    // falls back to the free-play open gate when economy is off or no spender resolves.
    const economyEnabled = config?.economy?.enabled === true;
    const spenderId = unlockedUser?.userId
      || (typeof getActivePlayerId === 'function' ? getActivePlayerId() : null);
    const gate = buildFitnessGameGate({
      economyEnabled,
      getActivePlayerId: () => spenderId,
      action: config?.economy?.action || 'arcade-play',
      api: config?.economy?.api,
      settleIntervalSec: config?.economy?.settleIntervalSec,
    });
    const engineConfig = {
      pathtodata: ENGINE_PATH,
      core: game.core || library?.systems?.[game.system]?.core || game.system || 'gb',
      controls,
      // Our own picture-shader presets, registered with EmulatorJS at boot so a
      // manifest's presentation.ejs_shader can name one (the Game Boys' Harlequin
      // dot matrix). EmulatorJS's built-ins stay available alongside.
      shaders: loadEmulatorShaders,
    };
    return { game, engineConfig, gate, persistence: buildPersistence(game, { userId, persist }) };
  }, [library, getActivePlayerId, buildPersistence, config, unlockedUser]);

  // Commit a launch. `remountKey` forces a fresh console mount (the load path).
  const startGame = useCallback((game, decision, { remountKey } = {}) => {
    identityRequestRef.current++; saversRequestRef.current++;
    const ctx = buildLaunchContext(game, decision);
    // Ask "continue / save as me / just play" before any progress exists:
    // only where a fingerprint can answer (kiosk), only for a shared save
    // game, only when nobody's save is loaded. Never for owned games.
    const askAtLaunch = isKioskEnv() && supportsSave(game.saveMode) && !game.saveOwner && !decision.userId;
    const nextLaunch = {
      ...ctx,
      userId: decision.userId,
      person: resolvePersonCard(decision.userId),
      startedAt: Date.now(),
      askAtLaunch,
      key: remountKey ?? `${game.id}:${decision.userId || 'anon'}:${++launchSequenceRef.current}`,
    };
    launchRef.current = nextLaunch; setLaunch(nextLaunch); setClaimConflict(null);
    setView('playing');
    logger.info('fitness-emulator.launch', { game: game.id, action: decision.action, persist: decision.persist, user: decision.userId || null, askAtLaunch });
  }, [buildLaunchContext, resolvePersonCard, logger]);

  // Fetch who already has a save for this game — the menu's "Continue as" row
  // (save-enabled, kiosk only: the fingerprint reader lives there).
  const loadSavers = useCallback((game) => {
    if (!supportsSave(game.saveMode) || !isKioskEnv()) return;
    const request = ++saversRequestRef.current;
    DaylightAPI(`api/v1/emulator/saves/${game.system}/${game.id}`).then((r) => {
      if (request !== saversRequestRef.current) return;
      if (!Array.isArray(r?.users)) throw new Error('Unreadable save list');
      const users = r.users;
      setSavers(users.map((uid) => resolvePersonCard(uid)).filter(Boolean));
      logger.info('fitness-emulator.savers-loaded', { game: game.id, count: users.length });
    }).catch((e) => {
      if (request !== saversRequestRef.current) return;
      setSavers(null);
      logger.warn('fitness-emulator.savers-failed', { error: e.message });
    });
  }, [resolvePersonCard, logger]);

  useEffect(() => {
    if (!notice) return undefined;
    const id = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(id);
  }, [notice]);

  // A game with a save owner is ONE person's: verify it is them, then boot
  // straight into their save. Anyone else (or a cancelled scan) goes back to
  // the arcade with nothing loaded or written — the save API refuses other
  // writers too, so this is not the only line of defense.
  const launchOwned = useCallback((game) => {
    const owner = game.saveOwner;
    const ownerCard = resolvePersonCard(owner);
    const title = game.title || game.id;
    // The fingerprint prompt only exists on the garage kiosk (UnlockPrompt is
    // kiosk-bound). Off-kiosk a scan request would wait invisibly — and a later
    // garage touch would launch the game in THIS browser — so say where it plays.
    if (!isKioskEnv()) {
      logger.info('fitness-emulator.owned-launch.off-kiosk', { game: game.id, owner });
      setNotice(`${title} is ${ownerCard?.name || owner}'s game — play it at the garage.`);
      return;
    }
    setPendingGame(game);
    setView('identify');
    logger.info('fitness-emulator.owned-launch.verify', { game: game.id, owner });
    const request = ++identityRequestRef.current;
    registerIdentify(`${title} — ${ownerCard?.name || owner}'s game`).then((verdict) => {
      if (request !== identityRequestRef.current) return;
      setPendingGame(null);
      if (verdict?.matched && String(verdict.userId).toLowerCase() === String(owner).toLowerCase()) {
        logger.info('fitness-emulator.owned-launch.match', { game: game.id, owner });
        setSelectMessage(null);
        setClaimConflict(null);
        startGame(game, loadLaunch(owner));
        return;
      }
      setView('arcade');
      if (verdict?.matched) {
        logger.warn('fitness-emulator.owned-launch.mismatch', { game: game.id, owner, user: verdict.userId });
        setNotice(`${title} is ${ownerCard?.name || owner}'s game.`);
      } else {
        logger.info('fitness-emulator.owned-launch.cancel', { game: game.id, owner });
      }
    });
  }, [registerIdentify, resolvePersonCard, startGame, logger]);

  // Launch a game: an owned save game verifies its owner first; anything else
  // boots fresh + anonymous, with saving opt-in from the game menu.
  const launchFresh = useCallback((game) => {
    setSelectMessage(null);
    setClaimConflict(null);
    setSavers(null);
    if (game.saveOwner && supportsSave(game.saveMode)) { launchOwned(game); return; }
    startGame(game, freshLaunch());
    loadSavers(game);
  }, [startGame, loadSavers, launchOwned]);

  // Game tapped → admin gate ONCE per session, then launch.
  //
  // THE GATE IS NOT A KIOSK FEATURE. It used to apply only where isKioskEnv()
  // was true — the garage Firefox — so any other browser in the house opened
  // games with no approval. A developer's localhost is the one exemption, and a
  // gate turned off in settings.yml says so on every launch it lets through:
  // on 2026-09-12 a test override left `adminGate: false` in the live file and
  // the arcade stayed open for a day with nothing in the log to show it.
  const handleSelectGame = useCallback((game) => {
    if (paidPlayEnabled && meterDeviceId && !isLocalDevHost()) {
      // Prepaid time: whoever touches the reader plays on their own time.
      setPendingGame(game);
      setView('paid');
      paidPlayRef.current.begin().then((r) => {
        setPendingGame(null);
        if (!r.ok) {
          setView('arcade');
          if (r.message) setNotice(r.message);
          return;
        }
        logger.info('fitness-emulator.paid-play.launch', { game: game.id, person: r.person, unlimited: !!r.unlimited });
        launchFresh(game);
      });
      return;
    }
    if (arcadeUnlocked) { launchFresh(game); return; }
    if (!adminGate) {
      logger.warn('fitness-emulator.admin-gate-skipped', { game: game.id, reason: 'config-disabled' });
      launchFresh(game);
      return;
    }
    if (isLocalDevHost()) {
      logger.debug('fitness-emulator.admin-gate-skipped', { game: game.id, reason: 'dev-host' });
      launchFresh(game);
      return;
    }
    setPendingGame(game);
    setView('admin');
    const request = ++identityRequestRef.current;
    registerAdmin('emulator').then((verdict) => {
      if (request !== identityRequestRef.current) return;
      setPendingGame(null);
      if (verdict?.matched) {
        setArcadeUnlocked(true);
        launchFresh(game);
      } else {
        setView('arcade');
      }
    });
  }, [arcadeUnlocked, adminGate, registerAdmin, launchFresh, logger, paidPlayEnabled, meterDeviceId]);

  // Deep link /fitness/games/:system/:game — a testing door. It launches the
  // game once, straight past the admin gate, and says so at warn on every use:
  // a bypass that is not in the log is how the arcade stayed open for a day.
  const directLaunch = config?.directLaunch || null;
  const directLaunchDoneRef = useRef(false);
  useEffect(() => {
    if (!library || !directLaunch || directLaunchDoneRef.current) return;
    directLaunchDoneRef.current = true;
    if (!directLaunch.game) return; // /fitness/games/:system alone just opens the arcade
    const game = findDirectLaunchGame(library.games, directLaunch);
    if (!game) {
      logger.error('fitness-emulator.direct-launch.not-found', { system: directLaunch.system, game: directLaunch.game });
      return;
    }
    logger.warn('fitness-emulator.direct-launch', { game: game.id, system: game.system, bypassed: ['admin-gate'] });
    launchFresh(game);
  }, [library, directLaunch, launchFresh, logger]);

  const cancelGate = useCallback(() => {
    identityRequestRef.current++;
    paidPlayRef.current?.cancel();
    setView(launch ? 'playing' : 'arcade');
    clearUnlock();
  }, [clearUnlock, launch]);

  // Flip the running session to persist under userId (post-mount; no remount).
  const activateSave = useCallback((userId, expectedKey = launchRef.current?.key, { replaceExisting = false } = {}) => {
    if (!expectedKey || launchRef.current?.key !== expectedKey) return;
    const claimId = globalThis.crypto.randomUUID();
    setClaimConflict(null);
    setSelectMessage(null);
    setLaunch((prev) => (prev?.key === expectedKey
      ? { ...prev, userId, person: resolvePersonCard(userId), persistence: buildPersistence(prev.game, { userId, persist: true, intent: 'claim', claimId, replaceExisting }) }
      : prev));
    logger.info('fitness-emulator.claim', { user: userId });
  }, [buildPersistence, resolvePersonCard, logger]);

  // Load a saver's existing save: verify it IS them, then remount as that user.
  const handleLoadSaver = useCallback((userId) => {
    const requestedKey = launch?.key;
    const game = launch?.game;
    if (!game) return;
    const name = resolvePersonCard(userId)?.name || userId;
    setPendingGame(game);
    setView('identify');
    const request = ++identityRequestRef.current;
    registerIdentify(`Continue as ${name}`).then(async (verdict) => {
      if (request !== identityRequestRef.current || launchRef.current?.key !== requestedKey) return;
      setPendingGame(null);
      setView('playing');
      if (verdict?.matched && String(verdict.userId).toLowerCase() === String(userId).toLowerCase()) {
        const saved = await gameExitGuardRef.current?.();
        if (request !== identityRequestRef.current || launchRef.current?.key !== requestedKey) return;
        if (saved && saved.status !== 'ok') {
          setSelectMessage('Could not save progress. Retry before switching players.'); reopenMenu(); return;
        }
        setSelectMessage(null);
        startGame(game, loadLaunch(userId));
        return;
      }
      if (verdict?.matched) setSelectMessage(`That's not ${name}.`);
      logger.info('fitness-emulator.load-saver.reask', { game: game.id, user: userId, matched: !!verdict?.matched });
      reopenMenu();
    });
  }, [launch, registerIdentify, resolvePersonCard, startGame, reopenMenu, logger]);

  // "Save my game": identify whoever scans → claim (warn if they already have a save).
  const handleClaim = useCallback(() => {
    const requestedKey = launch?.key;
    const game = launch?.game;
    if (!game) return;
    setPendingGame(game);
    setView('identify');
    const request = ++identityRequestRef.current;
    registerIdentify('Save my game').then((verdict) => {
      if (request !== identityRequestRef.current || launchRef.current?.key !== requestedKey) return;
      setPendingGame(null);
      setView('playing');
      if (!verdict?.matched) {
        logger.info('fitness-emulator.claim.reask', { game: game.id, reason: 'no-match' });
        reopenMenu();
        return;
      }
      const uid = verdict.userId;
      const known = saversRef.current;
      if (known === null) {
        // The list never arrived: claiming now could overwrite a save nobody was warned about.
        loadSavers(game);
        setSelectMessage('Still checking who has a save. Try again.');
        logger.warn('fitness-emulator.claim.reask', { game: game.id, reason: 'savers-unknown', user: uid });
        reopenMenu();
        return;
      }
      if (known.some((s) => String(s.userId).toLowerCase() === String(uid).toLowerCase())) {
        setClaimConflict({ ...resolvePersonCard(uid), launchKey: requestedKey });
        logger.info('fitness-emulator.claim.reask', { game: game.id, reason: 'conflict', user: uid });
        reopenMenu();
      } else {
        activateSave(uid, requestedKey);
      }
    });
  }, [launch, registerIdentify, resolvePersonCard, activateSave, reopenMenu, loadSavers, logger]);

  const handleExitGame = useCallback(async () => {
    identityRequestRef.current++;
    const requestedKey = launchRef.current?.key;
    const result = await gameExitGuardRef.current?.();
    if (result && result.status !== 'ok') return;
    if (launchRef.current?.key !== requestedKey) return;
    launchRef.current = null;
    setLaunch(null);
    setView('arcade');
    setSavers(null);
    setSelectMessage(null);
    setClaimConflict(null);
    paidPlayRef.current?.end('ended');
  }, []);

  // Paid time ran out: save what can be saved, then stop — the game ends even
  // when the save fails (time is time; the 3-minute warning said to save).
  const stopForTime = useCallback(async () => {
    identityRequestRef.current++;
    try { await gameExitGuardRef.current?.(); } catch (e) { logger.warn('fitness-emulator.paid-play.save-on-stop-failed', { error: e?.message }); }
    launchRef.current = null;
    setLaunch(null);
    setView('arcade');
    setSavers(null);
    setNotice('Game time is over.');
    logger.info('fitness-emulator.paid-play.stopped', {});
    await paidPlayRef.current?.end('expired');
  }, [logger]);
  stopForTimeRef.current = stopForTime;

  // Coin-metered economy lifecycle. The coin gate is INERT until start(); the open
  // (free-play) gate has no start/stop. Drive the active gate's async lifecycle
  // here and surface its live coin balance to the console overlay. Keyed on the
  // gate identity so a post-mount claim (which keeps the same gate) never restarts
  // metering. stop() is idempotent and runs exactly once on teardown/exit.
  const activeGate = launch?.gate || null;
  const [coins, setCoins] = useState(null);
  useEffect(() => {
    if (!activeGate || activeGate.mode !== 'coin-metered') {
      setCoins(null);
      return undefined;
    }
    const unsub = typeof activeGate.onChange === 'function'
      ? activeGate.onChange((s) => setCoins(s?.coins ?? null))
      : null;
    try { setCoins(activeGate.getStatus?.()?.coins ?? null); } catch { setCoins(null); }
    if (typeof activeGate.start === 'function') {
      logger.info('fitness-emulator.coin-gate-start', {});
      Promise.resolve(activeGate.start())
        .catch((e) => logger.warn('fitness-emulator.coin-gate-start-failed', { error: e && e.message }));
    }
    return () => {
      if (typeof unsub === 'function') unsub();
      if (typeof activeGate.stop === 'function') {
        logger.info('fitness-emulator.coin-gate-stop', {});
        Promise.resolve(activeGate.stop())
          .catch((e) => logger.warn('fitness-emulator.coin-gate-stop-failed', { error: e && e.message }));
      }
    };
  }, [activeGate, logger]);

  // Session overlay data: the coin placeholder (only while a coin gate is
  // live) plus nothing else here — player/system_label/timer are passed as
  // their own props below so EmulatorConsole can merge them consistently
  // whether they come from this widget or a future non-Fitness host.
  const overlayData = useMemo(() => (
    activeGate?.mode === 'coin-metered' && coins != null
      ? { 'session.coins': coins }
      : undefined
  ), [activeGate, coins]);

  // Pre-formatted for the session badge — clock TEXT plus urgency/staleness,
  // computed once here from the same useArcadeGameBudget derivation the deleted
  // box used, never recomputed inside EmulatorConsole.
  const paidMs = paidPlay.displayMs ?? paidPlay.state.remainingMs;
  const sessionTimer = useMemo(() => (
    paidPlay.state.phase === 'playing' && paidMs != null
      ? { text: formatClock(paidMs), urgency: paidMs <= 60000 ? 'critical' : paidMs <= 180000 ? 'warning' : null, stale: false, label: 'time left' }
      : arcadeGameBudget.visible
      ? {
        text: formatClock(arcadeGameBudget.ms), urgency: arcadeGameBudget.urgency ?? null, stale: arcadeGameBudget.stale,
        label: arcadeGameBudget.stale ? 'offline' : arcadeGameBudget.label,
      }
      : null
  ), [paidPlay.state.phase, paidMs, arcadeGameBudget.visible, arcadeGameBudget.ms, arcadeGameBudget.urgency, arcadeGameBudget.stale, arcadeGameBudget.label]);

  if (error) return <div className="fitness-emulator__error">Video games unavailable: {error}</div>;
  if (!library) return <div className="fitness-emulator__loading">Loading…</div>;

  // The game menu's Player section — only for save games. Load/claim close the
  // menu first so the fingerprint prompt is not hidden behind the sheet.
  const saveGame = launch && supportsSave(launch.game.saveMode);
  const ownedGame = saveGame && !!launch.game.saveOwner;
  const menuSection = saveGame
    ? ({ closeMenu }) => (
      <PlayerPanel
        current={launch.userId ? launch.person : null}
        locked={ownedGame}
        savers={savers}
        message={selectMessage}
        conflict={claimConflict}
        onLoad={(uid) => { closeMenu(); handleLoadSaver(uid); }}
        onClaim={() => { closeMenu(); handleClaim(); }}
        onConfirmOverwrite={(uid) => activateSave(uid, claimConflict?.launchKey, { replaceExisting: true })}
        onCancelOverwrite={() => setClaimConflict(null)}
        canIdentify={isKioskEnv()}
        onJustPlay={() => { logger.info('fitness-emulator.just-play', { game: launch.game.id }); closeMenu(); }}
      />
    )
    : null;

  return (
    <>
      {/* Connect/disconnect toasts for known controllers (BlueZ bt_inventory
          feed); self-portals to <body> so it shows over arcade + in-game. */}
      <EmulatorToasts
        btInventory={fitnessContext?.btInventory}
        controllers={library.input?.controllers || []}
      />
      <ArcadeShellWithBluetooth
        consoles={library.consoles}
        games={library.games}
        systems={library.systems}
        onSelectGame={handleSelectGame}
        onExit={onClose}
        resolveMediaUrl={(p) => DaylightMediaPath(p)}
        inputEnabled={view === 'arcade'}
        controllers={library.input?.controllers || []}
        keyboardMap={library.input?.keyboard || null}
      />
      {notice && createPortal(
        <div className="fitness-emulator-notice" role="status">{notice}</div>,
        document.body,
      )}
      {view === 'paid' && createPortal(
        <div className="fitness-emulator-paid" role="dialog" aria-label="Touch the reader to play">
          <div className="fitness-emulator-paid__card">
            <div className="fitness-emulator-paid__title">{pendingGame?.title || pendingGame?.id}</div>
            <div className="fitness-emulator-paid__ask">
              {paidPlay.state.phase === 'opening' ? 'Checking your game time…' : 'Touch the reader to play on your game time'}
            </div>
            <button type="button" className="fitness-emulator-paid__cancel" onClick={cancelGate}>Cancel</button>
          </div>
        </div>,
        document.body,
      )}
      <UnlockPrompt
        open={view === 'admin' || view === 'identify'}
        state={unlockState}
        lockLabel={pendingGame
          ? (view === 'admin'
            ? `Admin unlock — ${pendingGame.title || pendingGame.id}`
            : pendingGame.saveOwner && !launch
              ? `${pendingGame.title || pendingGame.id} — ${resolvePersonCard(pendingGame.saveOwner)?.name || pendingGame.saveOwner}'s game`
              : `Verify — ${pendingGame.title || pendingGame.id}`)
          : null}
        unlockedUser={unlockedUser}
        onCancel={cancelGate}
      />
      {view !== 'arcade' && launch && createPortal(
        <div className={fullscreenClass(isKioskEnv())}>

          <EmulatorConsoleWithBluetooth
            key={launch.key}
            game={launch.game}
            engineConfig={launch.engineConfig}
            governanceGate={launch.gate}
            identity={{ getActivePlayerId: () => launch.userId }}
            persistence={launch.persistence}
            overlayData={overlayData}
            autosaveSeconds={autosaveSeconds}
            nowPlaying={launch.person}
            systemLabel={arcadeGameBudget.systemLabel}
            sessionTimer={sessionTimer}
            sessionOverlayConfig={arcadeGameBudget.overlayConfig}
            resolveMediaUrl={(p) => DaylightMediaPath(p)}
            showInputActivity={settings.inputActivityLed !== false}
            onArcadeGameSessionStateChange={handleArcadeGameSessionStateChange}
            onExit={handleExitGame}
            onExitGuardReady={setGameExitGuard}
            menuSection={menuSection}
            menuAttention={saveGame && !launch.userId}
            menuInitiallyOpen={!!launch.askAtLaunch}
            menuOpenRequest={menuOpenNonce}
            holdPaused={view === 'identify'}
            controllers={library.input?.controllers || []}
            keyboardMap={library.input?.keyboard || null}
          />
        </div>,
        document.body,
      )}
    </>
  );
}
