import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DaylightAPI, DaylightMediaPath } from "../../../../../frontend/src/lib/api.mjs";
import { isLocalDevHost } from '@/lib/kioskEnv.js';
import { wsService } from "../../../../../frontend/src/services/WebSocketService.js";
import { EmulatorConsole } from "../EmulatorConsole.jsx";
import { PlayerPanel } from "../ui/PlayerPanel.jsx";
import { EmulatorToasts } from "../ui/EmulatorToasts.jsx";
import { buildEjsControls } from "../input/buildEjsControls.js";
import { createSaveClient } from "../core/saveClient.js";
import { supportsSave, freshLaunch, loadLaunch } from "../core/launchModel.js";
import { loadEmulatorShaders } from "../shaders/emulatorShaders.js";
import { createArcadeGameSessionReporter } from "./arcadeGameSessionReporter.js";
import { formatClock, useArcadeGameBudget } from "./useArcadeGameBudget.js";
import { findDirectLaunchGame } from "./directLaunch.js";
import { resolveGameHost } from "./gameHost.js";
import { createEmulatorFetch, requestDeviceHeaders } from "./emulatorFetch.js";

const ENGINE_PATH = '/api/v1/emulator/engine/';
const DEFAULT_AUTOSAVE_SECONDS = 15;
const DEFAULT_IDLE_RELOCK_MINUTES = 10;
// ROM URLs in the library carry tickets that last a week; a kiosk can sit on
// one library for longer, so it is re-read while the arcade grid is showing.
const LIBRARY_REFRESH_MS = 6 * 60 * 60 * 1000;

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

// The host's Bluetooth hook runs here, in the console's own wrapper, so a
// running Bluetooth search re-renders the console and not the whole player.
function HostedConsole({ useBluetooth, ...props }) {
  const bluetooth = useBluetooth();
  return <EmulatorConsole {...props} bluetooth={bluetooth} />;
}

/**
 * GamePlayer — the generic half of a game page.
 *
 * Browse (the host's shell) → admission for the FIRST launch of a session (when
 * the host grants one) → boot fresh + anonymous → optional post-launch identity
 * (load a saver, or claim to save). The console + engine lifecycle lives in
 * EmulatorConsole; this component owns the session unlock, the save decisions,
 * the session reporter and the budget clock. Everything about WHERE the game is
 * played comes from `host` (see gameHost.js).
 *
 * @param {object} props
 * @param {object} [props.host]  a GameHost; missing members get standalone defaults
 * @param {{system:string, game:string|null}|null} [props.directLaunch]  launch once, past admission
 * @param {Function} [props.onMount]  called once the library has loaded (or failed)
 * @param {Function} [props.registerCloseGuard]  receives the running game's save barrier
 * @param {Function} [props.renderShell]  ({ library, viewer, onSelectGame, inputEnabled, onExit }) => the browse UI
 */
export default function GamePlayer({ host: hostProp, directLaunch = null, onMount, registerCloseGuard, renderShell = null }) {
  const host = useMemo(() => resolveGameHost(hostProp), [hostProp]);
  const { logger, logNamespace: ns, identity, admission, createGate, useBluetooth, chrome } = host;
  // The host's optional session hooks (paid play): read through a ref so a
  // host rebuilt on every render does not re-run effects.
  const hostRef = useRef(host);
  hostRef.current = host;
  const requestDevice = host.requestDevice ?? null;
  // Who is asking, on the player's own requests: the server decides admission,
  // effects and whose saves these are from it (EmulatorAccessPolicy).
  const emulatorFetch = useMemo(() => createEmulatorFetch({ requestDevice }), [requestDevice]);
  const apiOptions = useMemo(() => ({ headers: requestDeviceHeaders(requestDevice) }), [requestDevice]);
  // Household effects only when the host grants them, sent as this host.
  const hostCreateEffects = host.createEffects;
  const createEffects = useMemo(() => (typeof hostCreateEffects === 'function'
    ? ({ logger: playLogger }) => hostCreateEffects({ logger: playLogger, fetchImpl: emulatorFetch })
    : null), [hostCreateEffects, emulatorFetch]);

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

  const saveClient = useMemo(() => createSaveClient({ fetchImpl: emulatorFetch }), [emulatorFetch]);
  const saveJournal = saveClient.journal;

  const settings = library?.settings || {};
  const autosaveSeconds = Number.isFinite(Number(settings.autosaveSeconds)) ? Number(settings.autosaveSeconds) : DEFAULT_AUTOSAVE_SECONDS;
  const idleRelockMinutes = Number.isFinite(Number(settings.idleRelockMinutes)) ? Number(settings.idleRelockMinutes) : DEFAULT_IDLE_RELOCK_MINUTES;
  const adminGate = settings.adminGate !== false;

  // --- Load the library (once, then again while browsing; see LIBRARY_REFRESH_MS) ---
  const readLibrary = useCallback(() => DaylightAPI('api/v1/emulator/library', {}, 'GET', apiOptions).then((lib) => ({
    games: lib?.games || [],
    consoles: lib?.consoles || [],
    systems: lib?.systems || {},
    input: lib?.input || {},
    settings: lib?.settings || {},
    // What the server decided about this request: who is signed in, which
    // declared screen asked, and whether its ROM URLs will load.
    // Null from a server that does not say (tests, an older backend): no claim either way.
    viewer: lib?.viewer || null,
  })), [apiOptions]);
  useEffect(() => {
    let alive = true;
    readLibrary().then((lib) => {
      if (!alive) return;
      setLibrary(lib);
      logger.info(`${ns}.library-loaded`, {
        games: lib.games.length, consoles: lib.consoles.length,
        admitted: lib.viewer?.admitted ?? null, screen: lib.viewer?.screen ?? null, signedIn: !!lib.viewer?.userId,
      });
      if (lib.viewer?.admitted === false) logger.warn(`${ns}.not-admitted`, { requestDevice });
      onMount?.();
    }).catch((e) => {
      if (!alive) return;
      setError(e.message);
      logger.error(`${ns}.load-failed`, { error: e.message });
      onMount?.();
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!library || view !== 'arcade') return undefined;
    const id = setInterval(() => {
      readLibrary().then((lib) => {
        setLibrary(lib);
        logger.debug(`${ns}.library-refreshed`, { games: lib.games.length, admitted: lib.viewer?.admitted ?? null });
      }).catch((e) => logger.warn(`${ns}.library-refresh-failed`, { error: e.message }));
    }, LIBRARY_REFRESH_MS);
    return () => clearInterval(id);
  }, [library, view, readLibrary, logger, ns]);
  const viewer = library?.viewer ?? null;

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
  // Device identity is the host's (Fitness: its persisted ?device= binding).
  const meterDeviceId = host.deviceId ?? null;
  const subscribeToPlay = useCallback(
    (topic, handler) => wsService.subscribe(topic, handler),
    [],
  );
  const arcadeGameBudget = useArcadeGameBudget({ deviceId: meterDeviceId, subscribe: subscribeToPlay });
  // The same budget, fed to a gate that stops play when the server says the
  // time is gone (the standalone host's serverMeteredGate).
  const budgetListenersRef = useRef(new Set());
  const latestBudgetRef = useRef(null);
  useEffect(() => {
    const budget = { mode: arcadeGameBudget.mode, ms: arcadeGameBudget.ms, stale: arcadeGameBudget.stale };
    latestBudgetRef.current = budget;
    budgetListenersRef.current.forEach((fn) => { try { fn(budget); } catch { /* a gate must not break the player */ } });
  }, [arcadeGameBudget.mode, arcadeGameBudget.ms, arcadeGameBudget.stale]);
  const subscribeBudget = useCallback((fn) => {
    budgetListenersRef.current.add(fn);
    if (latestBudgetRef.current) fn(latestBudgetRef.current);
    return () => budgetListenersRef.current.delete(fn);
  }, []);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launchKey, library?.consoles, meterDeviceId]);

  useEffect(() => {
    if (launchKey && launch?.userId) reporterRef.current?.updateIdentity(launch.userId);
  }, [launchKey, launch?.userId]);

  const handleArcadeGameSessionStateChange = useCallback((state) => {
    if (state === 'playing') reporterRef.current?.resumed();
    else reporterRef.current?.paused();
    hostRef.current.onPlayState?.(state);
  }, []);

  // Idle re-lock: while sitting at the unlocked grid, re-lock after N minutes.
  useEffect(() => {
    if (!arcadeUnlocked || view !== 'arcade' || !idleRelockMinutes) return undefined;
    const id = setTimeout(() => {
      setArcadeUnlocked(false);
      logger.info(`${ns}.relock`, {});
    }, idleRelockMinutes * 60 * 1000);
    return () => clearTimeout(id);
  }, [arcadeUnlocked, view, idleRelockMinutes, logger, ns]);

  // Resolve a person card (name + avatar) for a userId — the host's directory.
  const resolvePersonCard = identity.resolvePerson;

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
    // What the play costs is the host's: Fitness may meter coins, a page with
    // nothing to grant plays free.
    const gate = createGate(game, { userId: userId || null, subscribeBudget });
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
  }, [library, createGate, buildPersistence, subscribeBudget]);

  // Commit a launch. `remountKey` forces a fresh console mount (the load path).
  const startGame = useCallback((game, decision, { remountKey } = {}) => {
    identityRequestRef.current++; saversRequestRef.current++;
    const ctx = buildLaunchContext(game, decision);
    // Ask "continue / save as me / just play" before any progress exists:
    // only where the host can answer "who is this?" (the garage kiosk's
    // fingerprint), only for a shared save game, only when nobody's save is
    // loaded. Never for owned games.
    const askAtLaunch = identity.canVerify() && supportsSave(game.saveMode) && !game.saveOwner && !decision.userId;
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
    logger.info(`${ns}.launch`, { game: game.id, action: decision.action, persist: decision.persist, user: decision.userId || null, askAtLaunch });
  }, [buildLaunchContext, resolvePersonCard, identity, logger, ns]);

  // Fetch who already has a save for this game — the menu's "Continue as" row
  // (save-enabled, and only where the host can verify who is asking).
  const loadSavers = useCallback((game) => {
    if (!supportsSave(game.saveMode) || !identity.canVerify()) return;
    const request = ++saversRequestRef.current;
    DaylightAPI(`api/v1/emulator/saves/${game.system}/${game.id}`, {}, 'GET', apiOptions).then((r) => {
      if (request !== saversRequestRef.current) return;
      if (!Array.isArray(r?.users)) throw new Error('Unreadable save list');
      const users = r.users;
      setSavers(users.map((uid) => resolvePersonCard(uid)).filter(Boolean));
      logger.info(`${ns}.savers-loaded`, { game: game.id, count: users.length });
    }).catch((e) => {
      if (request !== saversRequestRef.current) return;
      setSavers(null);
      logger.warn(`${ns}.savers-failed`, { error: e.message });
    });
  }, [resolvePersonCard, identity, apiOptions, logger, ns]);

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
    // A host that already knows the player (a signed-in page) needs no scan:
    // the owner plays, anyone else falls through to the checks below.
    const current = identity.current({ viewer });
    if (current && String(current).toLowerCase() === String(owner).toLowerCase()) {
      logger.info(`${ns}.owned-launch.current`, { game: game.id, owner });
      setSelectMessage(null);
      setClaimConflict(null);
      startGame(game, loadLaunch(owner));
      return;
    }
    // The fingerprint prompt only exists on the garage kiosk (UnlockPrompt is
    // kiosk-bound). Off-kiosk a scan request would wait invisibly — and a later
    // garage touch would launch the game in THIS browser — so say where it plays.
    if (!identity.canVerify()) {
      logger.info(`${ns}.owned-launch.off-kiosk`, { game: game.id, owner });
      setNotice(`${title} is ${ownerCard?.name || owner}'s game — play it at the garage.`);
      return;
    }
    setPendingGame(game);
    setView('identify');
    logger.info(`${ns}.owned-launch.verify`, { game: game.id, owner });
    const request = ++identityRequestRef.current;
    identity.verify(`${title} — ${ownerCard?.name || owner}'s game`).then((verdict) => {
      if (request !== identityRequestRef.current) return;
      setPendingGame(null);
      if (verdict?.matched && String(verdict.userId).toLowerCase() === String(owner).toLowerCase()) {
        logger.info(`${ns}.owned-launch.match`, { game: game.id, owner });
        setSelectMessage(null);
        setClaimConflict(null);
        startGame(game, loadLaunch(owner));
        return;
      }
      setView('arcade');
      if (verdict?.matched) {
        logger.warn(`${ns}.owned-launch.mismatch`, { game: game.id, owner, user: verdict.userId });
        setNotice(`${title} is ${ownerCard?.name || owner}'s game.`);
      } else {
        logger.info(`${ns}.owned-launch.cancel`, { game: game.id, owner });
      }
    });
  }, [identity, viewer, resolvePersonCard, startGame, logger, ns]);

  // Launch a game: an owned save game verifies its owner first; anything else
  // boots fresh + anonymous, with saving opt-in from the game menu. A host
  // that already knows the player (identity.current) boots a save game into
  // that player's save instead.
  const launchFresh = useCallback((game) => {
    setSelectMessage(null);
    setClaimConflict(null);
    setSavers(null);
    if (game.saveOwner && supportsSave(game.saveMode)) { launchOwned(game); return; }
    const current = supportsSave(game.saveMode) ? identity.current({ viewer }) : null;
    startGame(game, current ? loadLaunch(current) : freshLaunch());
    loadSavers(game);
  }, [startGame, loadSavers, launchOwned, identity, viewer]);

  // Game tapped → admission ONCE per session, then launch.
  //
  // THE GATE IS NOT A KIOSK FEATURE. It used to apply only where isKioskEnv()
  // was true — the garage Firefox — so any other browser in the house opened
  // games with no approval. A developer's localhost is the one exemption, and a
  // gate turned off in settings.yml says so on every launch it lets through:
  // on 2026-09-12 a test override left `adminGate: false` in the live file and
  // the arcade stayed open for a day with nothing in the log to show it.
  // A host that grants no admission (the standalone default) says so too.
  const handleSelectGame = useCallback((game) => {
    // The server would refuse this page the ROM: say so instead of booting a
    // console that cannot load (signed out, and not a household screen).
    if (viewer?.admitted === false) {
      logger.warn(`${ns}.launch-refused`, { game: game.id, reason: 'not-admitted' });
      setNotice('Sign in to play, or play from a household screen.');
      return;
    }
    if (arcadeUnlocked) { launchFresh(game); return; }
    if (!admission) {
      logger.info(`${ns}.admin-gate-skipped`, { game: game.id, reason: 'host-grants-none' });
      launchFresh(game);
      return;
    }
    if (!adminGate) {
      logger.warn(`${ns}.admin-gate-skipped`, { game: game.id, reason: 'config-disabled' });
      launchFresh(game);
      return;
    }
    if (isLocalDevHost()) {
      logger.debug(`${ns}.admin-gate-skipped`, { game: game.id, reason: 'dev-host' });
      launchFresh(game);
      return;
    }
    setPendingGame(game);
    setView('admin');
    const request = ++identityRequestRef.current;
    admission.admit(game, { settings }).then((verdict) => {
      if (request !== identityRequestRef.current) return;
      setPendingGame(null);
      if (verdict?.matched) {
        // A per-launch admission (paid play: each game is paid on its own)
        // never unlocks the arcade for the next one.
        if (!verdict.perLaunch) setArcadeUnlocked(true);
        launchFresh(game);
      } else {
        setView('arcade');
        if (verdict?.notice) setNotice(verdict.notice);
      }
    });
  }, [viewer, arcadeUnlocked, admission, adminGate, launchFresh, logger, ns, settings]);

  // Deep link (Fitness: /fitness/games/:system/:game; /games/play/...). It
  // selects the game once, exactly as a tap on its cover would: through the
  // host's admission. It used to launch straight past the admin gate, which
  // made the deep link an open door to every game from any browser.
  const directLaunchDoneRef = useRef(false);
  useEffect(() => {
    if (!library || !directLaunch || directLaunchDoneRef.current) return;
    directLaunchDoneRef.current = true;
    if (!directLaunch.game) return; // :system alone just opens the arcade
    const game = findDirectLaunchGame(library.games, directLaunch);
    if (!game) {
      logger.error(`${ns}.direct-launch.not-found`, { system: directLaunch.system, game: directLaunch.game });
      return;
    }
    logger.info(`${ns}.direct-launch`, { game: game.id, system: game.system, admission: !!admission && !arcadeUnlocked });
    handleSelectGame(game);
  }, [library, directLaunch, handleSelectGame, admission, arcadeUnlocked, logger, ns]);

  const cancelGate = useCallback(() => {
    identityRequestRef.current++;
    setView(launch ? 'playing' : 'arcade');
    identity.cancel();
  }, [identity, launch]);

  // Flip the running session to persist under userId (post-mount; no remount).
  const activateSave = useCallback((userId, expectedKey = launchRef.current?.key, { replaceExisting = false } = {}) => {
    if (!expectedKey || launchRef.current?.key !== expectedKey) return;
    const claimId = globalThis.crypto.randomUUID();
    setClaimConflict(null);
    setSelectMessage(null);
    setLaunch((prev) => (prev?.key === expectedKey
      ? { ...prev, userId, person: resolvePersonCard(userId), persistence: buildPersistence(prev.game, { userId, persist: true, intent: 'claim', claimId, replaceExisting }) }
      : prev));
    logger.info(`${ns}.claim`, { user: userId });
  }, [buildPersistence, resolvePersonCard, logger, ns]);

  // Load a saver's existing save: verify it IS them, then remount as that user.
  const handleLoadSaver = useCallback((userId) => {
    const requestedKey = launch?.key;
    const game = launch?.game;
    if (!game) return;
    const name = resolvePersonCard(userId)?.name || userId;
    setPendingGame(game);
    setView('identify');
    const request = ++identityRequestRef.current;
    identity.verify(`Continue as ${name}`).then(async (verdict) => {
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
      logger.info(`${ns}.load-saver.reask`, { game: game.id, user: userId, matched: !!verdict?.matched });
      reopenMenu();
    });
  }, [launch, identity, resolvePersonCard, startGame, reopenMenu, logger, ns]);

  // "Save my game": identify whoever scans → claim (warn if they already have a save).
  const handleClaim = useCallback(() => {
    const requestedKey = launch?.key;
    const game = launch?.game;
    if (!game) return;
    setPendingGame(game);
    setView('identify');
    const request = ++identityRequestRef.current;
    identity.verify('Save my game').then((verdict) => {
      if (request !== identityRequestRef.current || launchRef.current?.key !== requestedKey) return;
      setPendingGame(null);
      setView('playing');
      if (!verdict?.matched) {
        logger.info(`${ns}.claim.reask`, { game: game.id, reason: 'no-match' });
        reopenMenu();
        return;
      }
      const uid = verdict.userId;
      const known = saversRef.current;
      if (known === null) {
        // The list never arrived: claiming now could overwrite a save nobody was warned about.
        loadSavers(game);
        setSelectMessage('Still checking who has a save. Try again.');
        logger.warn(`${ns}.claim.reask`, { game: game.id, reason: 'savers-unknown', user: uid });
        reopenMenu();
        return;
      }
      if (known.some((s) => String(s.userId).toLowerCase() === String(uid).toLowerCase())) {
        setClaimConflict({ ...resolvePersonCard(uid), launchKey: requestedKey });
        logger.info(`${ns}.claim.reask`, { game: game.id, reason: 'conflict', user: uid });
        reopenMenu();
      } else {
        activateSave(uid, requestedKey);
      }
    });
  }, [launch, identity, resolvePersonCard, activateSave, reopenMenu, loadSavers, logger, ns]);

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
    hostRef.current.onLaunchEnded?.('ended');
  }, []);

  // The host ends the game (paid time ran out): save what can be saved, then
  // stop even when the save fails — the warnings said to save.
  const stopForHost = useCallback(async (reason = 'expired', message = null) => {
    identityRequestRef.current++;
    try { await gameExitGuardRef.current?.(); } catch (e) { logger.warn(`${ns}.host-stop.save-failed`, { error: e?.message }); }
    launchRef.current = null;
    setLaunch(null);
    setView('arcade');
    setSavers(null);
    if (message) setNotice(message);
    logger.info(`${ns}.host-stop`, { reason });
    hostRef.current.onLaunchEnded?.(reason);
  }, [logger, ns]);
  useEffect(() => hostRef.current.onStopRequest?.(stopForHost), [stopForHost]);
  useEffect(() => () => { hostRef.current.onLaunchEnded?.('unmounted'); }, []);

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
      logger.info(`${ns}.coin-gate-start`, {});
      Promise.resolve(activeGate.start())
        .catch((e) => logger.warn(`${ns}.coin-gate-start-failed`, { error: e && e.message }));
    }
    return () => {
      if (typeof unsub === 'function') unsub();
      if (typeof activeGate.stop === 'function') {
        logger.info(`${ns}.coin-gate-stop`, {});
        Promise.resolve(activeGate.stop())
          .catch((e) => logger.warn(`${ns}.coin-gate-stop-failed`, { error: e && e.message }));
      }
    };
  }, [activeGate, logger, ns]);

  // A gate that follows the server budget holds a subscription; let it go
  // when its launch ends.
  useEffect(() => () => { activeGate?.dispose?.(); }, [activeGate]);

  // Session overlay data: the host's own values (none from Fitness today) plus
  // the coin placeholder while a coin gate is live. player/system_label/timer
  // are passed as their own props below so EmulatorConsole merges them the same
  // way for every host. Undefined when there is nothing, so the console keeps
  // its own default.
  const hostOverlayData = host.overlayData;
  const overlayData = useMemo(() => {
    const coinData = activeGate?.mode === 'coin-metered' && coins != null
      ? { 'session.coins': coins }
      : undefined;
    if (!hostOverlayData) return coinData;
    return { ...hostOverlayData, ...(coinData || {}) };
  }, [hostOverlayData, activeGate, coins]);

  // Pre-formatted for the session badge — clock TEXT plus urgency/staleness,
  // computed once here from the same useArcadeGameBudget derivation the deleted
  // box used, never recomputed inside EmulatorConsole.
  const hostTimer = host.sessionTimer ?? null;
  const sessionTimer = useMemo(() => (
    hostTimer
      ? hostTimer
      : arcadeGameBudget.visible
      ? {
        text: formatClock(arcadeGameBudget.ms), urgency: arcadeGameBudget.urgency ?? null, stale: arcadeGameBudget.stale,
        label: arcadeGameBudget.stale ? 'offline' : arcadeGameBudget.label,
      }
      : null
  ), [hostTimer, arcadeGameBudget.visible, arcadeGameBudget.ms, arcadeGameBudget.urgency, arcadeGameBudget.stale, arcadeGameBudget.label]);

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
        canIdentify={identity.canVerify()}
        onJustPlay={() => { logger.info(`${ns}.just-play`, { game: launch.game.id }); closeMenu(); }}
      />
    )
    : null;

  return (
    <>
      {/* Connect/disconnect toasts for known controllers (BlueZ bt_inventory
          feed); self-portals to <body> so it shows over arcade + in-game. */}
      <EmulatorToasts
        btInventory={host.btInventory}
        controllers={library.input?.controllers || []}
      />
      {renderShell?.({ library, viewer, onSelectGame: handleSelectGame, inputEnabled: view === 'arcade', onExit: chrome.onExit })}
      {notice && createPortal(
        <div className="fitness-emulator-notice" role="status">{notice}</div>,
        document.body,
      )}
      {host.renderPrompt?.({ view, pendingGame, launch, onCancel: cancelGate })}
      {view !== 'arcade' && launch && createPortal(
        <div className={chrome.fullscreenClass()}>

          <HostedConsole
            key={launch.key}
            useBluetooth={useBluetooth}
            game={launch.game}
            engineConfig={launch.engineConfig}
            governanceGate={launch.gate}
            identity={{ getActivePlayerId: () => launch.userId }}
            persistence={launch.persistence}
            overlayData={overlayData}
            createEffects={createEffects}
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

export { GamePlayer };
