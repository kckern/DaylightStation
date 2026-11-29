/**
 * EmulatorConsole — host-agnostic UI wrapper that drives an EmulatorSession.
 *
 * Renders three full-bleed layers (chrome bezel, emulator mount, shader/anim)
 * plus a governance overlay, and owns the session lifecycle:
 *   create engine + mixer + session → start({mount}) → enforce/poll governance.
 *
 * DECOUPLING INVARIANT: this module is fitness-agnostic. Everything
 * fitness-specific (governance gate, identity, action handlers) arrives via
 * props. It must NOT import from __app_modules/Fitness or context/FitnessContext.
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import getLogger from '@/lib/logging/Logger.js';
import { selectCheckpointVariant } from "./core/nativeCheckpoint.js";
import { createCheckpointConsoleLifecycle, captureCheckpoint } from "./core/checkpointConsoleLifecycle.js";
import { recoveryChoices } from "./core/recoveryChoices.js";
import { createEmulatorEngine } from "./core/EmulatorEngine.js";
import { createAudioMixer } from "./audio/AudioMixer.js";
import { createEmulatorSession } from "./core/EmulatorSession.js";
import { createHtmlAudioClip } from "./audio/htmlAudioClip.js";
import { BluetoothScreen } from "./input/BluetoothScreen.jsx";
import { ControllerIndicator } from "./input/ControllerIndicator.jsx";
import { assertEjsContract } from "./core/ejsContract.js";
import { settleBoot } from "./core/bootSettle.js";
import { createSessionSupervisor } from "./core/sessionSupervisor.js";
import { isActive, readPadActivity, activitySignature } from "./input/inputActivity.js";
import { TouchVolumeButtons } from "../../../../__capabilities/playback/browser/volume/TouchVolumeButtons.jsx";
import { logVolumeFromLevel } from "../../../../__capabilities/playback/browser/volume/touchVolumeModel.js";
import { createHotspotController } from "./core/hotspotController.js";
import { computeScreenBox } from "./screenBoxGeometry.js";
import { resolveOverlayValue, formatOverlayValue } from "./core/resolveOverlayValue.js";
import { HotspotLayer } from "./ui/HotspotLayer.jsx";
import { OverlayLayer } from "./ui/OverlayLayer.jsx";
import { useArcadeInput } from "./ui/useArcadeInput.js";
import { useRemoteEmulatorInput } from "./input/useRemoteEmulatorInput.js";
import { EmulatorJSInputAdapter } from "./adapters/EmulatorJSInputAdapter.js";
import "./EmulatorConsole.scss";

const STATUS_POLL_MS = 500;
const DEFAULT_VOLUME_LEVEL = 70; // log curve: ~25% output — audible default (not muted)
// The vendored EmulatorJS build (media/emulation/_engine/version.json) this
// integration's contract was verified against. Logged at boot for provenance:
// a vendored dep is invisible to git log and npm audit, so without this a
// version change leaves no trace in the record when something breaks.
const EJS_ENGINE_VERSION = '4.2.3';

// LCD shade tints (multiplied over the screen). Subtle, pale colours so the game
// reads through them like tinted glass. Cycled from the settings sheet.
const LCD_SHADES = [
  { name: 'Green', color: '#c6d2a2' },
  { name: 'Olive', color: '#bcc88a' },
  { name: 'Amber', color: '#d8c8a0' },
  { name: 'Blue', color: '#aebfd0' },
  { name: 'Gray', color: '#cfcfcf' },
];
const SHADE_STORAGE_KEY = 'emulator:lcd-shade';
const VOLUME_STORAGE_KEY = 'emulator:volume-level';
const ANIM_DURATION_MS = 1000;

// Session badge field → format + overlayData source. `player` reuses the
// existing player_card rendering and reads from the pre-existing
// `session.current_player` key; `timer` is the new countdown format;
// `system_label` needs no format at all (resolveOverlayValue's generic
// overlayData branch already returns a plain string, which formatOverlayValue's
// default branch renders as text) and reads its own `session.system_label` key.
const SESSION_FORMATS = { player: 'player_card', timer: 'countdown' };
const SESSION_SOURCES = { player: 'current_player' };

const DEFAULT_FACTORIES = {
  createEngine: createEmulatorEngine,
  createCheckpointLifecycle: createCheckpointConsoleLifecycle,
  createMixer: createAudioMixer,
  createSession: createEmulatorSession,
  createClip: createHtmlAudioClip,
};

/**
 * Capture the resume blob(s) for a save mode. Battery captures BOTH a state
 * snapshot and the .srm; state captures only the snapshot. Returns
 * { state?, battery? } or null when nothing was captured.
 */
/** How long the erase confirm ignores input after it appears (double-tap guard). */
const ERASE_CONFIRM_GUARD_MS = 500;

function captureForMode(engine, saveMode) {
  if (saveMode === 'state') {
    const state = engine.captureState?.();
    return state ? { state } : null;
  }
  if (saveMode === 'battery') {
    const captured = {};
    const state = engine.captureState?.();
    if (state) captured.state = state;
    const battery = engine.captureSave?.();
    if (battery) captured.battery = battery;
    return Object.keys(captured).length ? captured : null;
  }
  return null;
}

function overlayText(status) {
  if (status.state === 'warning') {
    const grace = status.graceMsLeft != null ? ` ${Math.ceil(status.graceMsLeft / 1000)}s` : '';
    return `Keep moving!${grace}`;
  }
  if (status.state === 'depleted') return 'Out of coins — earn more!';
  // paused
  return 'Paused — meet the zone to continue';
}

export function EmulatorConsole({
  game,
  engineConfig,
  governanceGate,
  identity: _identity,
  actionHandlers = {},
  // Household effects (registry effects: lights, scenes) are HOST-GRANTED: a
  // factory ({ logger }) => runEffect, e.g. core/effectClient.js's
  // createEffectClient. Null (the default) means this play drives no effects,
  // so a phone running Super Mario Land never reaches the garage lights.
  createEffects = null,
  resolveMediaUrl = (p) => p,
  onExit,
  onExitGuardReady,
  // Bezel control surface: hotspots (clickable engravings) + overlays
  // (environmental UI). Defaults to the game's own `presentation` block; a
  // host may override. `overlayData` is the injected data bag overlays read
  // (e.g. { 'fitness.heart_rate': 142, 'session.current_player': {...} }).
  presentation: presentationProp,
  overlayData: overlayDataProp = {},
  // Per-user save/resume contract from the host (saveMode/persist/userId +
  // loadResume/saveResume/clearResume). Drives boot-time resume injection,
  // persist-on-exit, and the reset hotspot. Null ⇒ anonymous, no persistence.
  persistence = null,
  // Interval in seconds to auto-persist the resume blob while playing.
  // Keyed on persistence?.persist/userId so claiming post-mount starts it.
  autosaveSeconds = 15,
  // Now-playing person ({ name, avatarSrc }) for the player overlay.
  nowPlaying = null,
  // Host-owned top section of the game menu (the bezel ⋯ button) — e.g. the
  // Fitness widget's whose-save-is-this panel. A node, or a function
  // ({ closeMenu }) => node so the host can close the sheet before it raises
  // its own prompt. `menuAttention` puts a dot on the button (e.g. "not saving").
  menuSection = null,
  menuAttention = false,
  // Mount with the game menu already open (the host's "decide before you
  // play" moment). Read once at mount; hosts remount the console per launch.
  menuInitiallyOpen = false,
  // Host holds the game paused regardless of the menu — e.g. while its
  // fingerprint prompt is up, so a scan that ends in a question (overwrite?
  // not you? cancelled?) lands before any unsaved progress exists.
  holdPaused = false,
  // Host asks for the menu to (re)open: each new non-zero value opens it.
  menuOpenRequest = 0,
  // Console/system label (e.g. "Game Boy Color") and the pre-computed
  // {text, urgency, stale} clock for the unified session badge.
  systemLabel = null,
  sessionTimer = null,
  // Resolved arcade-overlay.yml config for THIS system: {anchor, offsetX,
  // offsetY, scale, fields}. Absent/empty fields ⇒ no session badge at all.
  sessionOverlayConfig = null,
  factories,
  // Controller panel
  controllers = [],
  // Bluetooth screen: the host's bluetooth object (see useFitnessBluetooth) and
  // input.yml's keyboard map. Without one the menu has no Bluetooth button.
  bluetooth = null,
  keyboardMap = null,
  getGamepads,
  // Show the dual gamepad-activity LED on the chrome (browser-seen vs
  // emulator-consumed) and emit the matching diagnostic logs. Default on — it's
  // subtle and host-agnostic; a host can disable it.
  showInputActivity = true,
  onArcadeGameSessionStateChange = null,
}) {
  const fns = useMemo(() => ({ ...DEFAULT_FACTORIES, ...(factories || {}) }), [factories]);
  // Per-mount correlation id: stamped on every console/session/engine/mixer event
  // so one play session greps end-to-end. (Math.random is fine — this only needs
  // to be unique within a log window, not cryptographic.)
  const playId = useMemo(() => `play-${Math.random().toString(36).slice(2, 10)}`, []);
  const logger = useMemo(() => getLogger().child({ component: 'emulator-console', playId }), [playId]);

  const mountRef = useRef(null);
  const consoleRef = useRef(null);
  const runtimeRef = useRef(null); // { engine, mixer, session }

  // A reload or navigation never unmounts React, so session.stop() would not
  // run: exit any household effect (e.g. lights down underground) as the page
  // goes away. The effect request uses keepalive and outlives the page.
  useEffect(() => {
    const onPageHide = () => runtimeRef.current?.session?.exitEffects?.('page-hide');
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, []);
  const gridCanvasRef = useRef(null);
  const volumeLevelRef = useRef(DEFAULT_VOLUME_LEVEL); // latest volume for the boot apply
  const controllerRef = useRef(null); // hotspot controller
  const checkpointRef = useRef(null);
  const recoveryHandoffRef = useRef(null);
  const claimTransferRef = useRef(null);
  const mountedRef = useRef(false);
  const [progress, setProgress] = useState(null);
  const [recoveryCopies, setRecoveryCopies] = useState(null);
  const checkpointKey = persistence?.persist && persistence?.checkpoint
    ? JSON.stringify(persistence.checkpoint.key) : null;
  useLayoutEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;
  // Stable indirection so the mount-once hotspot controller can open the (live)
  // reset confirm modal without being recreated.
  const openResetRef = useRef(null);

  const presentation = presentationProp || game?.presentation || {};
  const hotspots = presentation.hotspots || [];
  const overlays = presentation.overlays || [];

  const [status, setStatus] = useState(() => governanceGate?.getStatus?.() || { state: 'playing' });
  const [gameState, setGameState] = useState({});
  const [hotspotState, setHotspotState] = useState({ volume: 1, muted: false, paused: false });
  const [playReady, setPlayReady] = useState(false);
  const [animClass, setAnimClass] = useState('');
  // Boot error state — now actually RENDERED (was previously discarded, making
  // setError a no-op). `bootNonce` re-runs the boot effect for a clean retry.
  const [error, setError] = useState(null);
  const [bootNonce, setBootNonce] = useState(0);
  const retryBoot = useCallback(() => {
    logger.info('emulator.console.retry', { fromError: error?.kind || null });
    setError(null);
    setBootNonce((n) => n + 1);
  }, [logger, error]);
  const animTimerRef = useRef(null);

  // Persistence held in a ref so the mount-once effect's cleanup reads the latest
  // contract without re-running the boot effect.
  const persistenceRef = useRef(persistence);
  persistenceRef.current = persistence;

  // Reset ("start over") confirm modal. A battery game with a player gets a
  // non-destructive Restart; erasing its save is a second, explicit step.
  const [resetOpen, setResetOpen] = useState(false);
  const [eraseConfirm, setEraseConfirm] = useState(false);
  // Launch card: when a save holds both the in-game save and where the player
  // stopped, the boot waits for them to choose. Never a forced autoload.
  const [launchChoice, setLaunchChoice] = useState(null);
  const launchPickRef = useRef(null);
  // The power switch waits while the launch card is up: nothing has booted yet.
  openResetRef.current = () => { if (!launchChoice) setResetOpen(true); };
  // A double tap on "Erase saved game" must not land on the confirm that
  // replaces it, so the confirm ignores input briefly after it appears.
  const eraseArmedAtRef = useRef(0);
  useEffect(() => { if (eraseConfirm) eraseArmedAtRef.current = Date.now(); }, [eraseConfirm]);
  // Restart already chose the in-game save; its reboot skips the card.
  const skipLaunchCardRef = useRef(false);
  const closeReset = useCallback(() => { setResetOpen(false); setEraseConfirm(false); }, []);
  const softRestart = !!(persistence?.checkpoint && persistence?.persist && persistence?.userId && persistence?.saveMode === 'battery');

  // Game menu (host section + volume + LCD shade) — the ⋯ button on the bezel.
  // The game pauses while it is open.
  const [settingsOpen, setSettingsOpen] = useState(() => !!menuInitiallyOpen);
  const settingsOpenRef = useRef(false);
  settingsOpenRef.current = settingsOpen;
  const holdPausedRef = useRef(false);
  holdPausedRef.current = !!holdPaused;

  const flushBeforeExit = useCallback(() => checkpointRef.current
    ? checkpointRef.current.exit() : Promise.resolve({ status: 'ok' }), []);
  const requestExit = useCallback(async () => {
    if (!checkpointRef.current) { onExitRef.current?.(); return; }
    const result = await flushBeforeExit();
    if (result.status === 'ok') onExitRef.current?.();
  }, [flushBeforeExit]);
  const requestExitRef = useRef(requestExit);
  requestExitRef.current = requestExit;
  useEffect(() => {
    onExitGuardReady?.(flushBeforeExit);
    return () => onExitGuardReady?.(null);
  }, [onExitGuardReady, flushBeforeExit]);
  const inspectRecovery = useCallback(async () => {
    const checkpoint = checkpointRef.current;
    if (!checkpoint) return;
    setSettingsOpen(false);
    setRecoveryCopies({ loading: true });
    const result = await checkpoint.inspectRecovery();
    if (!mountedRef.current || checkpointRef.current !== checkpoint) return;
    setRecoveryCopies(result.status === 'ok' ? result : { error: result.error, loading: false });
  }, []);
  const chooseRecovery = useCallback(async choice => {
    const checkpoint = checkpointRef.current;
    if (!checkpoint) return;
    setRecoveryCopies(previous => ({ ...previous, loading: true }));
    const point = await checkpoint.selectRecovery(choice);
    if (!mountedRef.current || checkpointRef.current !== checkpoint) return;
    if (point.status !== 'ready') { setRecoveryCopies(previous => ({ ...previous, loading: false, error: point.error })); return; }
    recoveryHandoffRef.current = { checkpoint, point };
    setRecoveryCopies(null); setError(null); setBootNonce(value => value + 1);
  }, []);
  const retryProgress = useCallback(async () => {
    const result = await checkpointRef.current?.retry();
    if (result?.status !== 'ok' && result?.code === 'ECHECKPOINTRESTORE') retryBoot();
  }, [retryBoot]);

  const cancelRecovery = useCallback(async () => {
    const checkpoint = checkpointRef.current;
    setRecoveryCopies(previous => previous ? { ...previous, loading: true } : previous);
    const result = await checkpoint?.cancelRecovery();
    if (!mountedRef.current || checkpointRef.current !== checkpoint) return;
    setRecoveryCopies(null);
    return result;
  }, []);

  let governancePlaying = status.state === 'playing';
  try {
    governancePlaying = typeof governanceGate?.isPlayable === 'function'
      ? governanceGate.isPlayable()
      : governancePlaying;
  } catch { governancePlaying = false; }
  // The open game menu holds the game paused, so it is paused to the meter too.
  const effectiveArcadeGameSessionState = playReady && (!checkpointKey || progress?.canPlay) && governancePlaying && !hotspotState.paused && !settingsOpen && !holdPaused
    ? 'playing'
    : 'paused';
  useEffect(() => {
    onArcadeGameSessionStateChange?.(effectiveArcadeGameSessionState);
  }, [effectiveArcadeGameSessionState, onArcadeGameSessionStateChange]);

  // Bluetooth remotes with an input.yml `emulator:` map drive the game while
  // it plays (claimed, so nothing else acts on their presses meanwhile).
  const remoteInput = useMemo(() => new EmulatorJSInputAdapter({ getEngine: () => runtimeRef.current?.engine || null }), []);
  useRemoteEmulatorInput({
    bluetooth,
    controllers,
    system: game?.system || null,
    active: effectiveArcadeGameSessionState === 'playing' && !resetOpen && !recoveryCopies,
    input: remoteInput,
    logger,
  });

  // Continuous autosave: once the session is save-enabled AND user-scoped,
  // capture + persist the resume blob(s) every autosaveSeconds. Re-runs when
  // persistence flips active (the claim path), so saving starts without remount.
  useEffect(() => {
    if (!autosaveSeconds || !persistence?.persist || !persistence?.userId) return undefined;
    const id = setInterval(() => {
      const cur = persistenceRef.current;
      const eng = runtimeRef.current?.engine;
      if (cur?.checkpoint) {
        checkpointRef.current?.save();
        return;
      }
      if (!eng || !cur?.persist || !cur?.userId || !cur?.saveResume) return;
      const captured = captureForMode(eng, cur.saveMode);
      if (!captured) return;
      Promise.resolve(cur.saveResume(captured))
        .then((result) => {
          if (result?.status === 'ok') logger.debug('emulator.console.autosaved', { saveMode: cur.saveMode });
          else if (result?.status !== 'skipped') logger.warn('emulator.console.autosave-failed', { saveMode: cur.saveMode, status: result?.status ?? 'unknown' });
        })
        .catch((err) => logger.warn('emulator.console.autosave-failed', { error: err && err.message }));
    }, autosaveSeconds * 1000);
    return () => clearInterval(id);
  }, [autosaveSeconds, persistence?.persist, persistence?.userId, persistence?.saveMode, logger]);

  // Merge host overlayData with the live now-playing person, system label,
  // session timer, and the coin placeholder so the bezel's unified session
  // badge slots resolve.
  const overlayData = useMemo(() => ({
    ...overlayDataProp,
    'session.current_player': nowPlaying
      ? { name: nowPlaying.name, avatar: nowPlaying.avatarSrc }
      : (overlayDataProp['session.current_player'] ?? null),
    'session.system_label': systemLabel ?? overlayDataProp['session.system_label'] ?? null,
    'session.timer': sessionTimer ?? overlayDataProp['session.timer'] ?? null,
    // Coins economy not built yet — render a literal placeholder.
    'session.coins': overlayDataProp['session.coins'] ?? '—',
  }), [overlayDataProp, nowPlaying, systemLabel, sessionTimer]);

  // Bluetooth screen, opened from the 🎮 toggle or the game menu.
  const [btOpen, setBtOpen] = useState(false);

  const [volumeLevel, setVolumeLevel] = useState(() => {
    try {
      const saved = Number(window.localStorage?.getItem(VOLUME_STORAGE_KEY));
      return Number.isFinite(saved) && saved >= 0 && saved <= 100 ? saved : DEFAULT_VOLUME_LEVEL;
    } catch { return DEFAULT_VOLUME_LEVEL; }
  });
  const [shadeIndex, setShadeIndex] = useState(() => {
    try {
      const saved = Number(window.localStorage?.getItem(SHADE_STORAGE_KEY));
      return Number.isInteger(saved) && saved >= 0 && saved < LCD_SHADES.length ? saved : 0;
    } catch { return 0; }
  });
  const shade = LCD_SHADES[shadeIndex] || LCD_SHADES[0];
  const cycleShade = useCallback(() => {
    setShadeIndex((i) => {
      const next = (i + 1) % LCD_SHADES.length;
      try { window.localStorage?.setItem(SHADE_STORAGE_KEY, String(next)); }
      catch (err) { logger.debug('emulator.console.localstorage-failed', { key: SHADE_STORAGE_KEY, error: err && err.message }); }
      return next;
    });
  }, [logger]);

  // ── Integer-locked LCD geometry ──────────────────────────────────────────
  // The dot-matrix grid is only uniform AND aligned with the game's pixels when
  // the screen box is an EXACT integer multiple of the game's NATIVE framebuffer
  // (config-driven per-game `native` {width,height} — e.g. GB 160×144, GBA
  // 240×160), measured in *device* pixels, with the grid period equal to that
  // integer scale. Anything fractional — a `%` cutout (41.667% → 800.006px) or a
  // `calc(100%/nativeW)` per-cell size — accumulates sub-pixel rounding across
  // the cells, so some grid lines land 1 device px thicker than others (uneven
  // thickness) and the grid drifts off the game pixels (the offset/moiré the
  // user sees). Fix: measure the console, pick the largest integer scale that
  // fits the cutout, and pin an exact box — pillar/letterboxing the slack inside
  // the bezel. The box origin is snapped to a whole device pixel too (a
  // fractional left/top re-blurs the 1px lines). The pure math lives in
  // computeScreenBox (exported, unit-tested); this effect only measures + sets.
  const [screenBox, setScreenBox] = useState(null);
  // The bezel's own aperture, unscaled — the clip boundary. Independent of
  // screenBox so a picture-shader console can render OVERSCANNED (screenBox
  // bigger than this) and have the excess cropped away by this box's
  // `overflow:hidden`, rather than shown as the shader's own inset artifact.
  const [windowBox, setWindowBox] = useState(null);

  // Which pixel-grid treatment this console asks for.
  //   dotmatrix — the DMG: grid PLUS the olive wash of a reflective LCD.
  //   lcdgrid   — the same grid, no colour cast, for the Color and the Advance.
  // Declared up here because the grid-drawing effect below depends on it; as a
  // `const` it is in the temporal dead zone until this line runs, and a
  // dependency array is evaluated during render.
  //
  // A picture shader run inside the core (presentation.ejs_shader — Harlequin's
  // dot matrix for the Game Boys) draws its own grid, background and shadows,
  // so our canvas grid and CSS wash stand down for it or the grids double up.
  // The manifest keeps `shader: dotmatrix` alongside it on purpose: a frontend
  // that does not know the preset (EmulatorJS switches shading off for an
  // unknown name) still has this grid to fall back on.
  const cssShader = presentation?.ejs_shader ? null : game?.shader;
  const isDotmatrix = cssShader === 'dotmatrix';
  const hasPixelGrid = isDotmatrix || cssShader === 'lcdgrid';
  useLayoutEffect(() => {
    const root = consoleRef.current;
    if (!root) return undefined;
    const compute = () => {
      const rect = root.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const dpr = window.devicePixelRatio || 1;
      const sc = game?.presentation?.screen;
      const hasCut = sc && Number.isFinite(sc.x);
      const cut = {
        left: hasCut ? (sc.x / 100) * rect.width : 0,
        top: hasCut ? (sc.y / 100) * rect.height : 0,
        width: hasCut ? (sc.width / 100) * rect.width : rect.width,
        height: hasCut ? (sc.height / 100) * rect.height : rect.height,
      };
      const next = computeScreenBox({
        cut, dpr, native: game?.native, scaling: presentation?.screen_scaling,
        overscan: presentation?.screen_overscan || 0,
      });
      setScreenBox((prev) => (prev && prev.scale === next.scale && prev.left === next.left
        && prev.top === next.top && prev.width === next.width && prev.height === next.height
        ? prev : next));
      // The clip boundary is always the raw, un-overscanned aperture — snapped
      // to device pixels the same way, but never grown.
      const win = {
        left: Math.round(cut.left * dpr) / dpr,
        top: Math.round(cut.top * dpr) / dpr,
        width: Math.round(cut.width * dpr) / dpr,
        height: Math.round(cut.height * dpr) / dpr,
      };
      setWindowBox((prev) => (prev && prev.left === win.left && prev.top === win.top
        && prev.width === win.width && prev.height === win.height ? prev : win));
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(root);
    window.addEventListener('resize', compute);
    return () => { ro.disconnect(); window.removeEventListener('resize', compute); };
  }, [game]);

  // ── Canvas LCD grid — device-pixel-exact, no moiré at any DPR ─────────
  // CSS gradients with a fractional px period (scale/dpr) cause moiré because
  // sub-pixel rounding differs cell to cell. Drawing on a canvas whose pixel
  // dimensions are set to integer device pixels and whose grid lines fall at
  // exact integer positions (multiples of `scale`) eliminates this entirely.
  // Works at any DPR, including non-integer multipliers like 1.05.
  useEffect(() => {
    if (!screenBox) return;
    const canvas = gridCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const devW = Math.round(screenBox.width * dpr);
    const devH = Math.round(screenBox.height * dpr);
    canvas.width = devW;
    canvas.height = devH;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, devW, devH);
    // The Game Boy draws its grid UNDER an olive wash, which softens it; on a
    // bare colour screen the same 20% lines read as a mesh laid over the game
    // rather than as the gaps between pixels, so the wash-free variant is
    // lighter. Both are still one device pixel wide at every integer scale.
    ctx.strokeStyle = isDotmatrix ? 'rgba(0,0,0,0.20)' : 'rgba(0,0,0,0.09)';
    ctx.lineWidth = 1;
    const s = screenBox.scale;
    for (let x = s; x < devW; x += s) {
      ctx.beginPath(); ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, devH); ctx.stroke();
    }
    for (let y = s; y < devH; y += s) {
      ctx.beginPath(); ctx.moveTo(0, y + 0.5); ctx.lineTo(devW, y + 0.5); ctx.stroke();
    }
  }, [screenBox, isDotmatrix]);

  // ── Dual gamepad-activity indicator ──────────────────────────────────────
  // Two independent channels, both fed into the chrome LED + the logs:
  //   browser  — what navigator.getGamepads() reports each frame (the pad state
  //              the emulator SHOULD consume; source of truth for EJS mappings).
  //   emulator — the simulateInput calls the running core ACTUALLY received,
  //              tapped via engine.tapInput in the boot effect below.
  // Browser lit while emulator stays dark ⇒ input reaches the page but not the
  // game — the exact "Start does nothing" failure a broken EJS re-init causes.
  const browserPingRef = useRef(0);
  const emulatorPingRef = useRef(0);
  const browserCountRef = useRef(0);
  const emulatorCountRef = useRef(0);
  const consumedLogAtRef = useRef(0);
  const inputTapUntapRef = useRef(null);
  const [inputLed, setInputLed] = useState({ browser: false, emulator: false });
  // Supervisor-owned health for the chrome indicator. `ok` until proven otherwise
  // so a booting console never flashes an alarm.
  const [health, setHealth] = useState({ state: 'ok', fault: null });
  const supervisorRef = useRef(null);
  const contractOkRef = useRef(true);
  const lastFrameRef = useRef(null);

  // Single pad reader shared by the LED poll and the supervisor, honouring the
  // injectable `getGamepads` prop (tests + the Playwright smoke test override it).
  const readPadsSafely = useCallback(() => {
    try {
      const raw = typeof getGamepads === 'function'
        ? getGamepads()
        : ((typeof navigator !== 'undefined' && navigator.getGamepads) ? navigator.getGamepads() : []);
      return Array.from(raw || []).filter(Boolean);
    } catch {
      return [];
    }
  }, [getGamepads]);

  // Record a core-consumed input (called from the engine.tapInput cb). Cheap:
  // bumps a timestamp/counter; logging is throttled so held/mashed buttons don't
  // flood. Stable identity so the boot effect can capture it once.
  const noteConsumed = useCallback((player, index, value) => {
    const now = Date.now();
    emulatorPingRef.current = now;
    emulatorCountRef.current += 1;
    if (now - consumedLogAtRef.current >= 80) {
      consumedLogAtRef.current = now;
      // Sampled: held buttons still sent ~12 a second, past the ingest budget.
      logger.sampled('emulator.input.consumed', { player, index, value }, { maxPerMinute: 20, aggregate: true });
    }
  }, [logger]);

  // Browser channel poll + LED state. Logs `emulator.gamepad.input` on change
  // (unchanged event/shape), and drives both dots' lit/unlit state each frame.
  useEffect(() => {
    if (!showInputActivity) return undefined;
    const readPads = typeof getGamepads === 'function'
      ? getGamepads
      : () => ((typeof navigator !== 'undefined' && navigator.getGamepads) ? navigator.getGamepads() : []);
    let raf;
    let lastSig = '';
    let led = { browser: false, emulator: false };
    const read = () => {
      const now = Date.now();
      const active = readPadActivity(readPads());
      if (active.length) {
        browserPingRef.current = now;
        const sig = activitySignature(active);
        if (sig !== lastSig) {
          lastSig = sig;
          browserCountRef.current += 1;
          active.forEach((a) => logger.sampled('emulator.gamepad.input', a, { maxPerMinute: 20, aggregate: true }));
        }
      }
      const next = {
        browser: isActive(browserPingRef.current, now),
        emulator: isActive(emulatorPingRef.current, now),
      };
      if (next.browser !== led.browser || next.emulator !== led.emulator) {
        led = next;
        setInputLed(next);
      }
      raf = requestAnimationFrame(read);
    };
    raf = requestAnimationFrame(read);
    return () => cancelAnimationFrame(raf);
  }, [showInputActivity, getGamepads, logger]);

  // Periodic input-activity rollup for later review: one greppable line every 5s
  // (only when something happened). `gap:true` = the browser saw input the core
  // never received — the failure signature, trivially searchable in the logs.
  useEffect(() => {
    if (!showInputActivity) return undefined;
    const supervisor = createSessionSupervisor({
      healers: {
        // Safe heal: re-run the slot claim. Costs the player nothing, so it runs
        // with no UI at all — the pad simply starts working again.
        'input-gap': () => {
          const claimed = runtimeRef.current?.engine?.claimGamepads?.() ?? 0;
          logger.warn('emulator.fault.heal', { kind: 'input-gap', claimed });
          return claimed > 0;
        },
        'audio-suspended': () => {
          runtimeRef.current?.engine?.resume?.();
          logger.warn('emulator.fault.heal', { kind: 'audio-suspended' });
          return true;
        },
      },
    });
    supervisorRef.current = supervisor;

    const id = setInterval(() => {
      const browserPings = browserCountRef.current;
      const emulatorConsumes = emulatorCountRef.current;
      browserCountRef.current = 0;
      emulatorCountRef.current = 0;

      const engine = runtimeRef.current?.engine;
      const pads = readPadsSafely();
      const padCount = pads.length;
      const gap = browserPings > 0 && emulatorConsumes === 0;

      if (browserPings || emulatorConsumes) {
        logger.info('emulator.input.summary', {
          browserPings,
          emulatorConsumes,
          gap,
          // Attach the state that EXPLAINS a gap. Counts alone forced a manual
          // disassembly of minified EJS on 2026-08-15; these two fields name the
          // root cause outright.
          ...(gap ? { gamepadSelection: engine?.getGamepadSelection?.() ?? null, padCount } : {}),
        });
      }

      // Frame progress: only meaningful while unpaused and running.
      const frame = engine?.getFrameNum?.() ?? null;
      const frameAdvanced = frame === null || lastFrameRef.current === null
        ? true
        : frame !== lastFrameRef.current;
      lastFrameRef.current = frame;

      const event = supervisor.observe({
        contractOk: contractOkRef.current,
        padCount,
        browserPings,
        emulatorConsumes,
        audioState: engine?.getAudioContextState?.() ?? null,
        paused: !!engine?.isPaused?.(),
        frameAdvanced,
      });

      if (event) {
        const { state, fault } = supervisor.getState();
        setHealth({ state, fault });
        if (event.type === 'heal-attempted') {
          logger.warn('emulator.fault.detected', { kind: event.kind, attempt: event.attempts, healed: event.ok });
        } else if (event.type === 'healed') {
          logger.info('emulator.fault.healed', { kind: event.kind });
        } else if (event.type === 'fault' || event.type === 'unrecovered') {
          logger.error('emulator.fault.unrecovered', {
            reason: event.kind ?? event.type,
            kind: event.kind,
            tier: event.tier ?? 'risky',
            attempts: event.attempts ?? 0,
            game: game?.id ?? null,
          });
        }
      }
    }, 5000);
    return () => { clearInterval(id); supervisorRef.current = null; };
    // `game` only feeds a log field; re-subscribing on it would reset the
    // supervisor's heal budget mid-session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showInputActivity, logger, readPadsSafely]);

  // Apply a touch-volume level (0..100, log curve) to the emulator's game bus.
  // Also resumes the audio engine, since browsers gate autoplay until a gesture.
  volumeLevelRef.current = volumeLevel;
  const applyVolume = useCallback((level) => {
    setVolumeLevel(level);
    volumeLevelRef.current = level;
    try { window.localStorage?.setItem(VOLUME_STORAGE_KEY, String(level)); }
    catch (err) { logger.debug('emulator.console.localstorage-failed', { key: VOLUME_STORAGE_KEY, error: err && err.message }); }
    const v = logVolumeFromLevel(level);
    runtimeRef.current?.mixer?.setBusVolume?.('game', v);
    // engine.resume() also unpauses the game — not while the menu or host holds it.
    if (!settingsOpenRef.current && !holdPausedRef.current) runtimeRef.current?.engine?.resume?.();
    logger.info('emulator.console.volume-applied', { reason: 'change', level, volume: v, bus: 'game' });
  }, [logger]);

  // Re-assert the saved volume on the game bus whenever the settings panel opens.
  // This is the path that historically "made the volume finally take" — now it is
  // explicit and logged, instead of an accidental side effect.
  // Pause the game while the menu is open; on close, resume — unless the
  // player had already paused it from the bezel's start-button hotspot.
  const hotspotPausedRef = useRef(false);
  hotspotPausedRef.current = !!hotspotState.paused;
  // Set by the first cleanup to run on unmount (cleanups run in declaration
  // order), so exiting with the menu open neither resumes an engine that is
  // being torn down nor logs a menu close nobody made.
  const unmountingRef = useRef(false);
  useEffect(() => () => { unmountingRef.current = true; }, []);
  useEffect(() => {
    if (!settingsOpen) return undefined;
    const engine = runtimeRef.current?.engine;
    if (!hotspotPausedRef.current) engine?.pause?.();
    logger.info('emulator.console.menu-open', { game: game?.id });
    return () => {
      if (unmountingRef.current) return;
      if (!hotspotPausedRef.current && !holdPausedRef.current) runtimeRef.current?.engine?.resume?.();
      logger.info('emulator.console.menu-close', { game: game?.id });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsOpen, logger]);

  // The menu can be open before the core is ready (menuInitiallyOpen) — the
  // effect above then paused nothing, since engine.pause() is a no-op until
  // boot. Hold the game the moment it becomes playable instead.
  useEffect(() => {
    if (!playReady || hotspotPausedRef.current) return;
    if (!settingsOpenRef.current && !holdPausedRef.current) return;
    runtimeRef.current?.engine?.pause?.();
    logger.info('emulator.console.menu-hold-at-boot', { game: game?.id, menu: settingsOpenRef.current, host: holdPausedRef.current });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playReady]);

  // Host hold toggles: pause on, resume off (unless the menu or the bezel's
  // start-button pause still holds it). Before boot the engine ignores both;
  // the playReady effect above covers that case.
  const holdMountedRef = useRef(false);
  useEffect(() => {
    if (!holdMountedRef.current) { holdMountedRef.current = true; return; }
    const engine = runtimeRef.current?.engine;
    if (holdPaused) {
      if (!hotspotPausedRef.current) engine?.pause?.();
      logger.info('emulator.console.host-hold', { game: game?.id, held: true });
    } else {
      if (!hotspotPausedRef.current && !settingsOpenRef.current) engine?.resume?.();
      logger.info('emulator.console.host-hold', { game: game?.id, held: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdPaused]);

  // Host-requested (re)open: any new non-zero nonce after mount.
  const menuRequestSeenRef = useRef(menuOpenRequest);
  useEffect(() => {
    if (menuOpenRequest === menuRequestSeenRef.current) return;
    menuRequestSeenRef.current = menuOpenRequest;
    if (menuOpenRequest) setSettingsOpen(true);
  }, [menuOpenRequest]);

  // Gamepad / keyboard inside the open menu — the arcade's own input is off
  // while a game is up, and a kid on the bike has only the pad. D-pad moves
  // focus across the sheet's buttons, A/Start/Enter activates, B/Esc closes.
  // primeOnStart: the A press that launched the game is still held when the
  // menu mounts open, and must not also pick its first button.
  const sheetRef = useRef(null);
  const progressDialogRef = useRef(null);
  const launchDialogRef = useRef(null);
  const resetDialogRef = useRef(null);
  const errorDialogRef = useRef(null);
  const modalStateRef = useRef(null);
  const progressBlocked = !!checkpointKey && !!progress && !progress.canPlay;
  const modalInputActive = !!launchChoice || resetOpen || !!recoveryCopies || !!error || progressBlocked;
  modalStateRef.current = { launchChoice: !!launchChoice, resetOpen, eraseConfirm, softRestart, recovery: !!recoveryCopies, recoveryLoading: !!recoveryCopies?.loading, error: !!error, progressBlocked };
  const activeInputSheet = () => launchDialogRef.current || resetDialogRef.current || progressDialogRef.current || errorDialogRef.current || sheetRef.current;
  const menuDefaultButton = () => {
    const sheet = activeInputSheet();
    return sheet?.querySelector('[data-autofocus]') || sheet?.querySelector('button');
  };
  // Focus the default on open — and again once the game is ready, because the
  // emulator core takes focus for itself when it finishes booting.
  useEffect(() => {
    if (!holdPaused && !btOpen && (settingsOpen || modalInputActive)) menuDefaultButton()?.focus?.();
  }, [settingsOpen, playReady, launchChoice, resetOpen, eraseConfirm, recoveryCopies, error, progress?.phase, modalInputActive, holdPaused, btOpen]);
  const onMenuIntent = useCallback((intent) => {
    const sheet = activeInputSheet();
    if (!sheet) return;
    if (intent === 'back') {
      const modal = modalStateRef.current;
      if (modal.launchChoice) return;
      if (modal.resetOpen && modal.eraseConfirm && modal.softRestart && !modal.recovery) setEraseConfirm(false);
      else if (modal.resetOpen) { setResetOpen(false); setEraseConfirm(false); }
      else if (modal.recovery) { if (!modal.recoveryLoading) cancelRecovery(); }
      else if (modal.error || modal.progressBlocked) requestExitRef.current?.();
      else setSettingsOpen(false);
      return;
    }
    const buttons = [...sheet.querySelectorAll('button:not([disabled])')];
    if (!buttons.length) return;
    const at = buttons.indexOf(document.activeElement);
    // Focus wandered out of the sheet (the core grabbed it): the first press
    // acts on the default the kid can see highlighted, never on ✕.
    if (at < 0) {
      const fallback = menuDefaultButton() || buttons[0];
      if (intent === 'select') fallback.click();
      else fallback.focus();
      return;
    }
    if (intent === 'select') {
      buttons[at].click();
      return;
    }
    const step = intent === 'up' || intent === 'left' ? -1 : 1;
    const next = at < 0 ? 0 : Math.max(0, Math.min(buttons.length - 1, at + step));
    buttons[next].focus();
  }, []);
  // The Bluetooth screen owns keys and pad while it is up over the menu.
  useArcadeInput({ onIntent: onMenuIntent, enabled: (settingsOpen || modalInputActive) && !holdPaused && !btOpen, getGamepads, primeOnStart: true });

  useEffect(() => {
    if (!settingsOpen) return;
    const level = volumeLevelRef.current;
    const v = logVolumeFromLevel(level);
    runtimeRef.current?.mixer?.setBusVolume?.('game', v);
    logger.info('emulator.console.volume-applied', { reason: 'panel-open', level, volume: v, bus: 'game' });
  }, [settingsOpen, logger]);

  // The Bluetooth screen opens over the game menu, so the game stays paused
  // (settingsOpen) and the menu's own input is off while it is up.
  const openBluetooth = useCallback((via) => {
    setSettingsOpen(true);
    setBtOpen(true);
    logger.info('emulator.console.bluetooth-open', { game: game?.id, via });
  }, [logger, game?.id]);
  // The pause comes from the menu: if the menu closes (a touch on ✕ or the
  // backdrop), Bluetooth closes with it, so the game never runs under it.
  useEffect(() => {
    if (!settingsOpen && btOpen) {
      setBtOpen(false);
      logger.info('emulator.console.bluetooth-close', { game: game?.id, via: 'menu-closed' });
    }
  }, [settingsOpen, btOpen, logger, game?.id]);
  const closeBluetooth = useCallback(() => {
    setBtOpen(false);
    logger.info('emulator.console.bluetooth-close', { game: game?.id });
  }, [logger, game?.id]);

  // Reset / "start over": erase the user's save, then restart the ROM fresh.
  const resetFlightRef = useRef(null);
  const confirmReset = useCallback(() => {
    if (resetFlightRef.current) return resetFlightRef.current;
    if (eraseConfirm && Date.now() - eraseArmedAtRef.current < ERASE_CONFIRM_GUARD_MS) return undefined;
    if (eraseConfirm) logger.info('emulator.console.erase-confirmed', { game: game?.id, user: persistenceRef.current?.userId || null });
    setResetOpen(false); setEraseConfirm(false);
    const operation = (async () => {
    const p = persistenceRef.current;
    if (p?.checkpoint) {
      const checkpoint = checkpointRef.current;
      const result = await (recoveryCopies ? checkpoint?.resetFromRecovery() : checkpoint?.reset());
      if (result?.status === 'ok') { setRecoveryCopies(null); setError(null); setBootNonce(value => value + 1); }
      else if (recoveryCopies) setRecoveryCopies(previous => ({ ...previous, error: result?.error || 'Could not start a fresh game. Retry.' }));
      return;
    }
    try { if (p?.clearResume) await p.clearResume(); }
    catch (err) { logger.warn('emulator.console.reset-clear-failed', { error: err && err.message }); }
    try { runtimeRef.current?.engine?.restart?.(); }
    catch (err) { logger.warn('emulator.console.reset-restart-failed', { error: err && err.message }); }
    logger.info('emulator.console.reset', { game: game?.id, user: p?.userId || null });
    })().catch(resetError => {
      logger.warn('emulator.console.reset-failed', { error: resetError.message });
      setProgress(previous => ({ ...previous, phase: 'error', canPlay: false,
        error: { code: 'ECHECKPOINTUNAVAILABLE', error: 'Could not reset the game. Your earlier progress is protected.' } }));
    });
    resetFlightRef.current = operation;
    operation.then(() => { if (resetFlightRef.current === operation) resetFlightRef.current = null; });
    return operation;
  }, [game, logger, recoveryCopies, eraseConfirm]);
  // Restart: keep the in-game save, store the latest capture, and reboot. The
  // re-prepare resumes from that save (resumeSource), so no server reset.
  const restartFlightRef = useRef(null);
  const confirmRestart = useCallback(() => {
    if (restartFlightRef.current) return restartFlightRef.current;
    setResetOpen(false); setEraseConfirm(false);
    const operation = (async () => {
      const result = await (checkpointRef.current?.save() ?? Promise.resolve({ status: 'skipped' }));
      if (!['ok', 'skipped'].includes(result?.status)) { logger.warn('emulator.console.restart-save-failed', { game: game?.id, status: result?.status }); return; }
      logger.info('emulator.console.restart', { game: game?.id, user: persistenceRef.current?.userId || null });
      skipLaunchCardRef.current = true;
      setError(null); setBootNonce(value => value + 1);
    })();
    restartFlightRef.current = operation;
    operation.finally(() => { if (restartFlightRef.current === operation) restartFlightRef.current = null; });
    return operation;
  }, [game, logger]);

  // Console-owned animation handler: flash a transient CSS class on the shader.
  const triggerAnim = (name) => {
    if (!name) return;
    if (animTimerRef.current) clearTimeout(animTimerRef.current);
    setAnimClass(`emu-anim-${name}`);
    animTimerRef.current = setTimeout(() => {
      setAnimClass('');
      animTimerRef.current = null;
    }, ANIM_DURATION_MS);
    logger.debug('emulator.console.animation', { name });
  };

  useEffect(() => {
    let unsub = null;
    let interval = null;
    let cancelled = false;

    const mountedAt = Date.now();
    setPlayReady(false);
    logger.info('emulator.console.mount', { game: game?.id, system: game?.system });

    const engine = fns.createEngine({ logger });
    const bootPersistence = persistenceRef.current;
    const bootCheckpointKey = checkpointKey;
    const handoff = recoveryHandoffRef.current;
    recoveryHandoffRef.current = null;
    let checkpoint = null;
    if (bootPersistence?.persist && bootPersistence.checkpoint) {
      checkpoint = handoff?.checkpoint || fns.createCheckpointLifecycle({
        ...bootPersistence.checkpoint, saveMode: bootPersistence.saveMode, engine, logger,
        isHeld: () => settingsOpenRef.current || holdPausedRef.current || hotspotPausedRef.current || !governanceGate.isPlayable(),
        onStateChange: state => {
          if (mountedRef.current && checkpointRef.current === checkpoint) setProgress(state);
        },
      });
      checkpointRef.current = checkpoint;
      if (handoff) checkpoint.attachEngine(engine);
      setProgress(checkpoint.getState());
    } else { checkpointRef.current = null; setProgress(null); }
    const sessionEngineConfig = { ...engineConfig, volume: logVolumeFromLevel(volumeLevelRef.current) };
    const mixer = fns.createMixer({
      setGameVolume: engine.setVolume,
      createClip: fns.createClip,
      logger,
    });

    // `effect` (registry effects: lights, scenes) exists only when the host
    // granted one (createEffects); a host's own actionHandlers.effect still wins.
    const mergedHandlers = {
      ...(typeof createEffects === 'function' ? { effect: createEffects({ logger }) } : {}),
      ...actionHandlers,
      animation: (name) => triggerAnim(name),
    };

    const session = fns.createSession({
      engine,
      mixer,
      governanceGate,
      game,
      // Carry the persisted volume into EJS's own config so its late self-assert
      // lands on the user's level rather than the hard-coded 0.5 that made every
      // game boot loud until the volume panel was opened.
      engineConfig: sessionEngineConfig,
      actionHandlers: mergedHandlers,
      deps: { resolveMediaUrl },
      logger,
    });

    runtimeRef.current = { engine, mixer, session };

    // Bezel hotspot controller: built-in player verbs (volume/mute/pause/
    // save_state/exit) drive engine+mixer here; `do:` blocks reuse the
    // session's binding handler map via runActions.
    controllerRef.current = createHotspotController({
      mixer,
      engine,
      onExit: () => requestExitRef.current?.(),
      onReset: () => openResetRef.current?.(),
      runActions: (doMap, ctx) => session.runActions?.(doMap, ctx),
      saveState: actionHandlers.saveState,
      onChange: (s) => setHotspotState(s),
      logger,
    });
    setHotspotState(controllerRef.current.getState());

    // Kick off boot/start asynchronously; never block render.
    Promise.resolve()
      .then(async () => {
        if (checkpoint) {
          let point = handoff?.point;
          if (!point) {
            const needsClaim = bootPersistence.intent === 'claim' && !claimTransferRef.current?.completed;
            if (needsClaim && !claimTransferRef.current?.captured) {
              setProgress({ phase: 'error', canPlay: false, error: { code: 'ECHECKPOINTINVALID', error: 'Current game progress could not be captured. Retry before claiming it.' } });
              return false;
            }
            point = await checkpoint.prepare({ variant: selectCheckpointVariant({ preferred: bootPersistence.checkpoint.variant }),
              ...(needsClaim ? { claimCapture: claimTransferRef.current.captured, claimId: bootPersistence.claimId, allowExisting: bootPersistence.replaceExisting === true } : {}) });
          }
          if (cancelled) return false;
          const skipCard = skipLaunchCardRef.current; skipLaunchCardRef.current = false;
          if (point.status !== 'ready') {
            if (point.status === 'recovery') {
              const copies = await checkpoint.inspectRecovery();
              if (!cancelled) setRecoveryCopies(copies.status === 'ok' ? copies : { error: copies.error });
            }
            return false;
          }
          if (!handoff && !skipCard && point.choices?.length > 1) {
            const picked = await new Promise(resolve => { launchPickRef.current = resolve; setLaunchChoice({ choices: point.choices }); });
            launchPickRef.current = null;
            if (cancelled || !picked) return false;
            setLaunchChoice(null);
            logger.info('emulator.console.resume-choice', { game: game?.id, user: bootPersistence.userId || null, choice: picked });
            if (picked !== 'continue') {
              const chosen = checkpoint.chooseResume(picked);
              if (chosen.status !== 'ready') { setProgress({ phase: 'error', canPlay: false, error: chosen }); return false; }
              point = chosen;
            }
          }
          sessionEngineConfig.checkpointProvenance = point.provenance;
          sessionEngineConfig.afterBoot = async () => {
            if (cancelled) throw new Error('Emulator boot cancelled');
            const result = await checkpoint.restore(point);
            if (cancelled) throw new Error('Emulator boot cancelled');
            if (result.status !== 'ok') throw Object.assign(new Error(result.error || 'Could not restore saved progress.'), { code: result.code });
            if (bootPersistence.intent === 'claim' && claimTransferRef.current) claimTransferRef.current.completed = true;
          };
        }
        if (cancelled) return false;
        return session.start({ mount: mountRef.current });
      })
      .then(async (res) => {
        if (res === false) return;
        if (cancelled) return;
        // Apply the persisted (or default) volume to the game bus on boot — and
        // LOG it (info), so "did the saved volume take on load?" is answerable.
        const level = volumeLevelRef.current;
        const gameVol = logVolumeFromLevel(level);
        mixer.setBusVolume?.('game', gameVol);
        logger.info('emulator.console.volume-applied', {
          reason: 'boot',
          level,
          volume: gameVol,
          bus: 'game',
          isDefault: level === DEFAULT_VOLUME_LEVEL,
        });
        // NOTE: audioContext is deliberately NOT logged here. Probed at this point
        // it read `null` in 24/24 real sessions — the core's audio glue does not
        // exist until EJS has started — so the field reported a permanent false
        // "unavailable" that would have masked a genuine audio failure. It is now
        // read after the settle barrier instead.
        logger.info('emulator.console.started', { game: game?.id, wramBase: res?.wramBase });

        // Tap the core's input funnel so the chrome LED + logs reflect what the
        // emulation ACTUALLY received (the "emulator" channel), not just what the
        // browser reported. No-op if the build doesn't expose simulateInput.
        if (showInputActivity) {
          try {
            const untap = engine.tapInput?.(noteConsumed);
            if (typeof untap === 'function') inputTapUntapRef.current = untap;
          } catch (err) {
            logger.warn('emulator.input.tap-failed', { error: err && err.message });
          }
        }

        // ── Settle barrier ────────────────────────────────────────────────────
        // Wait for EmulatorJS to actually FINISH starting, then apply our config
        // and verify each setting by reading it back. Everything before this
        // point is EJS's own start chain, which re-asserts its volume and rebuilds
        // gamepadSelection — clobbering anything we set early. See bootSettle.js.
        try {
          const desiredVolume = logVolumeFromLevel(volumeLevelRef.current);
          const settle = await settleBoot({
            // A build that cannot report the barrier must not stall boot for the
            // full deadline — proceed immediately and let the contract assert
            // below be the thing that complains about the missing probe.
            isStarted: () => (typeof engine.isStarted === 'function' ? engine.isStarted() === true : true),
            settings: [
              {
                name: 'gamepad-slots',
                apply: () => engine.claimGamepads?.(),
                // Verified against EJS's own routing key: a pad absent from
                // gamepadSelection has every input silently discarded.
                verify: () => {
                  const pads = readPadsSafely();
                  if (pads.length === 0) return true; // nothing to claim; keyboard works
                  const selection = engine.getGamepadSelection?.() || [];
                  return pads.every((p) => selection.includes(`${p.id}_${p.index}`));
                },
              },
              {
                name: 'volume',
                apply: () => mixer.setBusVolume?.('game', desiredVolume),
                verify: () => {
                  const live = engine.getEjsVolume?.();
                  return live === null || Math.abs(live - desiredVolume) < 0.001;
                },
              },
              // Picture shader — EmulatorJS's OWN preset, run by the core inside
              // its GL pipeline (distinct from `game.shader`, which is our CSS
              // layer: the Game Boy's dot-matrix grid). A television effect has
              // to be this one, because it warps the picture and the core's
              // canvas cannot be sampled from outside — see
              // EmulatorEngine.applyShader.
              //
              // It belongs at the barrier like everything else: EJS's start
              // chain runs `loadSettings()`, which re-applies the stored shader
              // choice through the same `handleSpecialOptions('shader', …)` path
              // and would put ours back to whatever was saved.
              ...(presentation?.ejs_shader
                ? [{
                  name: 'picture-shader',
                  apply: () => engine.applyShader?.(presentation.ejs_shader),
                  // The call returning is not evidence; the preset landing in
                  // the core's filesystem is.
                  verify: () => !!engine.getAppliedShader?.(),
                }]
                : []),
            ],
          });

          if (cancelled) return;
          logger.info('emulator.settle', {
            started: settle.started,
            waitedMs: settle.waitedMs,
            reasserted: settle.reasserted,
            failed: settle.failed,
            // Now meaningful: past the barrier the core's audio glue exists.
            audioContext: engine.getAudioContextState?.() ?? 'unavailable',
          });
          // Drift = EJS clobbered us. This is the early-warning signal that did
          // not exist when the volume bug shipped.
          if (settle.reasserted.length) {
            logger.warn('emulator.settle.reasserted', { settings: settle.reasserted, game: game?.id ?? null });
          }
          if (!settle.started) {
            logger.error('emulator.settle.no-start', { waitedMs: settle.waitedMs, game: game?.id ?? null });
          }

          // Contract check: an EJS upgrade that renames what we reach into must
          // fail loudly here rather than silently killing input in the garage.
          const contract = assertEjsContract(engine.getInstance?.(), { version: EJS_ENGINE_VERSION });
          contractOkRef.current = contract.ok;
          logger.info('emulator.boot.provenance', { engine: 'emulatorjs', version: contract.version });
          if (!contract.ok) {
            logger.error('emulator.contract.broken', { missing: contract.missing, version: contract.version });
          }
        } catch (err) {
          logger.warn('emulator.settle.failed', { error: err && err.message });
        }

        // Success = OBSERVED, not resolved: confirm the game actually rendered a
        // frame. A booted-but-blank screen (e.g. a stale single-instance reuse)
        // trips the error/retry state instead of silently showing nothing.
        const rendered = await engine.confirmFirstFrame?.({ core: engineConfig?.core });
        if (cancelled) return;
        if (rendered === false) {
          logger.error('emulator.console.no-frames', { game: game?.id });
          checkpoint?.abortBoot?.();
          setError({ kind: 'no-frames', message: 'The game booted but never appeared.' });
          return;
        }
        // Apply the picture shader AGAIN now that a frame has been presented.
        // At the settle barrier (the instant `started` flips) the core's video
        // viewport is still 0x0, so a preset with a viewport-scaled pass —
        // Harlequin's pass0 — builds a zero-size framebuffer and every frame is
        // black ("Framebuffer is incomplete: Attachment has zero size"), while
        // the preset file sits in /shader and the barrier's read-back passes.
        // Measured 2026-09-25: the same call one frame later renders correctly.
        if (presentation?.ejs_shader) {
          const reapplied = engine.applyShader?.(presentation.ejs_shader);
          logger.info('emulator.picture-shader.post-frame-apply', { shader: presentation.ejs_shader, ok: !!reapplied });
        }
        setPlayReady(true);

        // Inject the user's resume blob (battery .srm or save-state) after boot.
        // saveClient returns a discriminated result so an absent save and a
        // failed load are distinct — a failed load is surfaced, never silent.
        const p = persistenceRef.current;
        if (!checkpoint && p?.loadResume) {
          try {
            const result = await p.loadResume();
            if (cancelled) return;
            if (result?.status === 'ok' && result.data) {
              const ok = engine.loadResume(result.kind || p.saveMode, result.data);
              logger.info('emulator.console.resume-loaded', { ok, kind: result.kind || p.saveMode });
            } else if (result?.status === 'error') {
              logger.warn('emulator.console.resume-load-failed', { saveMode: p.saveMode, httpStatus: result.httpStatus ?? null });
            } else {
              logger.info('emulator.console.resume-absent', { saveMode: p.saveMode });
            }
          } catch (err) {
            logger.warn('emulator.console.resume-failed', { error: err && err.message });
          }
        }
      })
      .catch((err) => {
        if (cancelled) return;
        checkpoint?.abortBoot?.();
        logger.error('emulator.console.start-error', { error: err && err.message });
        if (!checkpoint || checkpoint.getState().phase !== 'error') setError({ kind: 'start-error', message: err && err.message, error: err });
      });

    // Seed + subscribe + poll governance status.
    const refresh = () => {
      try {
        setStatus(governanceGate.getStatus());
      } catch (err) {
        logger.warn('emulator.console.status-error', { error: err && err.message });
      }
      // Poll the live semantic state map so game-state-driven overlays
      // (e.g. badge meters) stay current.
      try {
        const gs = runtimeRef.current?.session?.getGameState?.();
        if (gs) setGameState(gs);
      } catch (err) {
        logger.warn('emulator.console.gamestate-error', { error: err && err.message });
      }
    };
    refresh();
    if (typeof governanceGate?.onChange === 'function') {
      unsub = governanceGate.onChange(() => refresh());
    }
    interval = setInterval(refresh, STATUS_POLL_MS);

    return () => {
      cancelled = true;
      launchPickRef.current?.(null); launchPickRef.current = null; setLaunchChoice(null);
      const playDurationMs = Date.now() - mountedAt;
      logger.info('emulator.console.unmount', { game: game?.id, playDurationMs });
      if (interval) clearInterval(interval);
      if (typeof unsub === 'function') unsub();
      if (typeof inputTapUntapRef.current === 'function') {
        inputTapUntapRef.current();
        inputTapUntapRef.current = null;
      }
      if (animTimerRef.current) {
        clearTimeout(animTimerRef.current);
        animTimerRef.current = null;
      }
      const nextPersistence = persistenceRef.current;
      const nextKey = nextPersistence?.checkpoint ? JSON.stringify(nextPersistence.checkpoint.key) : null;
      if (nextPersistence?.intent === 'claim' && nextKey !== bootCheckpointKey) {
        try {
          claimTransferRef.current = { captured: captureCheckpoint(engine, nextPersistence.saveMode), claimId: nextPersistence.claimId, completed: false };
        } catch (captureError) {
          claimTransferRef.current = { error: captureError.message, claimId: nextPersistence.claimId, completed: false };
        }
      }
      if (checkpoint) {
        if (recoveryHandoffRef.current?.checkpoint === checkpoint) checkpoint.detachEngine();
        else {
          checkpoint.interrupted(); checkpoint.dispose();
          if (checkpointRef.current === checkpoint) checkpointRef.current = null;
        }
      }
      // Persist the resume point on exit (battery .srm or save-state) BEFORE
      // teardown, for an identified, save-enabled session. The write outlives
      // this synchronous cleanup, but its OUTCOME is logged when it settles —
      // never a silent .catch(() => {}). A failed save is a logged warn.
      try {
        const p = persistenceRef.current;
        const eng = runtimeRef.current?.engine;
        if (!p?.checkpoint && p?.persist && p?.saveResume) {
          const captured = captureForMode(eng, p.saveMode);
          if (captured) {
            logger.info('emulator.console.persist-start', { saveMode: p.saveMode });
            Promise.resolve(p.saveResume(captured))
              .then((result) => {
                if (result?.status === 'ok') logger.info('emulator.console.persisted', { saveMode: p.saveMode });
                else logger.warn('emulator.console.persist-failed', { saveMode: p.saveMode, status: result?.status ?? 'unknown', httpStatus: result?.httpStatus ?? null });
              })
              .catch((err) => logger.warn('emulator.console.persist-failed', { saveMode: p.saveMode, error: err && err.message }));
          } else {
            logger.warn('emulator.console.persist-skipped', { saveMode: p.saveMode, reason: 'no-bytes' });
          }
        }
      } catch (err) {
        logger.warn('emulator.console.persist-failed', { error: err && err.message });
      }
      try {
        runtimeRef.current?.session?.destroy();
      } catch (err) {
        logger.warn('emulator.console.destroy-error', { error: err && err.message });
      }
      runtimeRef.current = null;
    };
    // Re-runs on retry (bootNonce). Cleanup fully tears down the prior session +
    // loader memo, so each retry boots clean. Other collaborators are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bootNonce, checkpointKey, persistence?.claimId]);

  useEffect(() => {
    const interrupted = () => { checkpointRef.current?.interrupted(); };
    window.addEventListener('pagehide', interrupted);
    return () => window.removeEventListener('pagehide', interrupted);
  }, []);

  // No controller nag: the panel starts collapsed and is only opened via the
  // 🎮 toggle. Keyboard always works (arrows = D-pad, Enter = Start, Space =
  // Select), so a controller-less user is never interrupted on mount.

  const showOverlay = status.state !== 'playing';

  // Bezel screen cutout (config-driven, % of frame): position the emulator video
  // and shader pass into the bezel's window. Absent ⇒ full-bleed (CSS default).
  // Sourced from the merged `presentation` block (origin's bezel model).
  const sc = presentation?.screen;
  const screenStyle = sc && Number.isFinite(sc.x)
    ? { inset: 'auto', left: `${sc.x}%`, top: `${sc.y}%`, width: `${sc.width}%`, height: `${sc.height}%` }
    : undefined;

  // Once measured, use the exact integer-pixel box; until then fall back to the
  // % cutout so first paint isn't empty. The shader gets the same box plus the
  // integer grid period (background-size) and the shade tint.
  const pixelBox = screenBox
    ? { inset: 'auto', left: `${screenBox.left}px`, top: `${screenBox.top}px`, width: `${screenBox.width}px`, height: `${screenBox.height}px` }
    : screenStyle;
  const shaderStyle = {
    ...(isDotmatrix ? { ...pixelBox, backgroundColor: shade.color } : pixelBox),
  };

  // The window is the CROP boundary (the bezel's raw aperture, never grown);
  // the mount is positioned inside it, offset from the window's own origin.
  // Ordinarily these coincide (mount fills the window exactly, as before) —
  // they diverge only when `screen_overscan` renders the mount larger than the
  // window, so a picture-shader's own inset (crt-geom's curvature margin) lands
  // outside the visible cutout instead of inside it as a bright gap.
  const windowPixelBox = windowBox
    ? { inset: 'auto', left: `${windowBox.left}px`, top: `${windowBox.top}px`, width: `${windowBox.width}px`, height: `${windowBox.height}px` }
    : screenStyle;
  const mountStyle = (screenBox && windowBox)
    ? {
      inset: 'auto',
      left: `${screenBox.left - windowBox.left}px`,
      top: `${screenBox.top - windowBox.top}px`,
      width: `${screenBox.width}px`,
      height: `${screenBox.height}px`,
    }
    : undefined; // before measurement: CSS inset:0/100% fills the window, as before

  // On-screen controls (native EmulatorJS menu/virtual-gamepad + our controller
  // panel) are config-gated and OFF by default — driven by hooks/api instead.
  const osd = !!presentation?.onscreen_controls;

  // Resolve + format a single overlay against the live data context. Kept inline
  // so it always reads the latest gameState/status/overlayData on re-render.
  const resolveOverlay = useCallback(
    (o) =>
      formatOverlayValue(
        o.format,
        resolveOverlayValue(o.source, { gameState, governance: status, overlayData }),
      ),
    [gameState, status, overlayData],
  );

  // Synthesize the unified session badge as a `session`-kind overlay from the
  // resolved arcade-overlay.yml config. Empty/absent fields ⇒ no badge at all.
  const sessionFields = sessionOverlayConfig?.fields || [];
  const allOverlays = sessionFields.length
    ? [...overlays, { id: 'session', kind: 'session', ...sessionOverlayConfig }]
    : overlays;

  const resolveSessionField = useCallback(
    (field) => formatOverlayValue(
      SESSION_FORMATS[field],
      resolveOverlayValue(`session.${SESSION_SOURCES[field] ?? field}`, { gameState, governance: status, overlayData }),
    ),
    [gameState, status, overlayData],
  );

  return (
    <div
      ref={consoleRef}
      className={`emulator-console${osd ? '' : ' emulator-console--no-osd'}`}
      data-state={status.state}
      data-chrome={game?.chrome || 'none'}
      data-shader={cssShader || 'none'}
      data-picture-shader={presentation?.ejs_shader || 'none'}
    >
      <div
        className={`emulator-chrome chrome-${game?.chrome || 'none'}`}
        style={game?.bezelUrl ? { backgroundImage: `url("${game.bezelUrl}")` } : undefined}
      />
      {/* The cutout is positioned on this WRAPPER, and the integer-lock box on
          emulator-mount-box — never on .emulator-mount itself. EmulatorJS takes
          ownership of the element it's handed as EJS_player and overwrites its
          `style` attribute wholesale (observed: our left/top/width/height are
          replaced by nothing but its own `--ejs-primary-color` custom property),
          which silently discarded the integer-lock size and let the mount (and
          its canvas, pinned to 100%/100% by CSS) fill the full aperture instead
          of the smaller centred box the LCD grid canvas was drawn for. Moving
          the box one level up, to a wrapper EmulatorJS never sees, keeps the
          picture and the grid at the same size regardless of what EJS does to
          its own container. */}
      <div className="emulator-screen-window" style={windowPixelBox}>
        <div className="emulator-mount-box" style={mountStyle}>
          <div className="emulator-mount" ref={mountRef} />
        </div>
      </div>
      <div
        className={`emulator-shader shader-${cssShader || 'none'} ${animClass}`.trim()}
        style={shaderStyle}
      >
        {hasPixelGrid && <canvas ref={gridCanvasRef} className="emulator-shader-grid" aria-hidden="true" />}
      </div>
      <OverlayLayer overlays={allOverlays} resolve={resolveOverlay} resolveField={resolveSessionField} />
      <HotspotLayer hotspots={hotspots} onActivate={(h) => controllerRef.current?.activate(h)} />
      {showInputActivity && (
        <ControllerIndicator
          state={health.state}
          fault={health.fault}
          connected={readPadsSafely().length > 0}
          // Activity means the CORE consumed input — the browser channel now feeds
          // fault detection rather than being shown as a second, always-agreeing dot.
          activity={inputLed.emulator}
          onFix={health.state === 'fault' ? retryBoot : undefined}
        />
      )}
      {showOverlay && (
        <div className={`emulator-governance-overlay overlay-${status.state}`}>
          <span>{overlayText(status)}</span>
        </div>
      )}
      {launchChoice && (
        <div className="emulator-progress-overlay" role="dialog" aria-modal="true" aria-label="Choose your saved game">
          <div className="emulator-progress-card" ref={launchDialogRef}>
            {launchChoice.choices.map(choice => (
              <button type="button" key={choice.id} {...(choice.id === 'continue' ? { 'data-autofocus': true } : {})}
                onClick={() => launchPickRef.current?.(choice.id)}>
                {choice.id === 'continue' ? 'Continue your save'
                  : `Back to where you stopped${choice.at ? ` · ${new Date(choice.at).toLocaleString()}` : ''}`}
              </button>
            ))}
            {typeof onExit === 'function' && <button type="button" onClick={requestExit}>Exit game</button>}
          </div>
        </div>
      )}
      {checkpointKey && progress?.canPlay && progress.behindSince != null && (
        <div className="emulator-save-behind" role="status" aria-label="Saving will catch up">Saving…</div>
      )}
      {checkpointKey && progress && !progress.canPlay && !launchChoice && !recoveryCopies && !error && !resetOpen && (
        <div className="emulator-progress-overlay" role={progress.error ? 'alertdialog' : 'status'} aria-label="Saved progress">
          <div className="emulator-progress-card" ref={progressDialogRef}>
            <p>{progress.error?.code === 'ECHECKPOINTRESTORE' ? 'Could not restore saved progress.'
              : progress.error?.error || (progress.phase === 'loading' || progress.phase === 'idle' ? 'Loading saved progress…'
                : progress.phase === 'restoring' ? 'Restoring saved progress…' : progress.phase === 'recovery' ? 'Choose a recovery copy to continue.' : 'Saving progress…')}</p>
            {progress.error && <button type="button" data-autofocus onClick={playReady ? retryProgress : retryBoot}>{playReady ? 'Retry saving' : 'Retry'}</button>}
            {(progress.error || progress.phase === 'recovery') && <button type="button" data-autofocus onClick={inspectRecovery}>Review recovery copies</button>}
            {typeof onExit === 'function' && <button type="button" onClick={requestExit}>Exit game</button>}
          </div>
        </div>
      )}
      {recoveryCopies && !resetOpen && (
        <div className="emulator-progress-overlay" role="dialog" aria-modal="true" aria-label="Recover progress">
          <div className="emulator-progress-card" ref={progressDialogRef}>
            <h2>Recover progress</h2>
            <p>Choose the game to continue. Other copies stay available.</p>
            {recoveryCopies.error && <p role="alert">{recoveryCopies.error}</p>}
            {recoveryCopies.loading ? <p>Checking recovery copies…</p> : (
              <>
                {recoveryChoices(persistence?.saveMode, recoveryCopies.inspection?.checkpoints || []).map((choice, index) => (
                  <button type="button" key={choice.revision} onClick={() => chooseRecovery({ type: 'server', revision: choice.revision })}>
                    {choice.label} {index + 1}{choice.at ? ` · ${new Date(choice.at).toLocaleString()}` : ''}
                  </button>
                ))}
                {[...(recoveryCopies.pending || []), ...(recoveryCopies.archived || [])].map((point, index) => (
                  <button type="button" key={point.captureId} onClick={() => chooseRecovery({ type: 'local', captureId: point.captureId })}>
                    {point.requiresRestoreVerification ? 'Continue captured game' : 'Restore local copy'} {index + 1} · {new Date(point.createdAt).toLocaleString()}
                  </button>
                ))}
                <button type="button" data-autofocus onClick={inspectRecovery}>Refresh copies</button>
                <button type="button" onClick={cancelRecovery}>Cancel</button>
                <button type="button" onClick={() => { setEraseConfirm(softRestart); setResetOpen(true); }}>Start a fresh game</button>
              </>
            )}
          </div>
        </div>
      )}
      {error && (
        <div className="emulator-error-overlay" role="alertdialog" aria-label="Emulator error">
          <div className="emulator-error-card" ref={errorDialogRef}>
            <p className="emulator-error-message">
              {error.kind === 'no-frames'
                ? 'The game booted but never appeared.'
                : 'The game failed to load.'}
            </p>
            <div className="emulator-error-actions">
              <button type="button" className="emulator-error-retry" onClick={retryBoot}>Retry</button>
              {typeof onExit === 'function' && (
                <button type="button" className="emulator-error-exit" onClick={requestExit}>Exit</button>
              )}
            </div>
          </div>
        </div>
      )}
      {typeof onExit === 'function' && (
        <button
          type="button"
          className="emulator-exit-affordance"
          aria-label="Exit emulator"
          onClick={requestExit}
        >
          ✕
        </button>
      )}

      {osd && (
      <button
        type="button"
        className={`emulator-controller-toggle${btOpen ? ' is-open' : ''}`}
        aria-label={btOpen ? 'Hide Bluetooth' : 'Show Bluetooth'}
        aria-expanded={btOpen}
        onClick={() => (btOpen ? closeBluetooth() : openBluetooth('toggle'))}
      >
        🎮
      </button>
      )}
      {btOpen && (
        <div className="emulator-controller-panel" role="dialog" aria-modal="true" aria-label="Bluetooth">
          <BluetoothScreen
            host="in-game"
            controllers={controllers}
            keyboardMap={keyboardMap}
            bluetooth={bluetooth}
            getGamepads={getGamepads}
            onClose={closeBluetooth}
          />
        </div>
      )}

      {/* Game menu — one round ⋯ button, bottom-left on the bezel. Opens the
          sheet: host section (whose save), sound, screen shade. */}
      <button
        type="button"
        className={`emulator-settings-toggle${menuAttention ? ' has-attention' : ''}`}
        aria-label="Game menu"
        aria-expanded={settingsOpen}
        onClick={() => { if (!launchChoice) setSettingsOpen((v) => !v); }}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="2.2" />
          <circle cx="12" cy="12" r="2.2" />
          <circle cx="19" cy="12" r="2.2" />
        </svg>
      </button>
      {settingsOpen && (
        <div className="emulator-settings-modal" role="dialog" aria-modal="true" aria-label="Game menu">
          <div className="emulator-settings-modal__backdrop" onPointerDown={() => setSettingsOpen(false)} />
          <div className="emulator-settings-modal__sheet" ref={sheetRef}>
            <div className="emulator-settings-modal__header">
              <span>{game?.title || 'Game'} · Paused</span>
              <button type="button" aria-label="Close menu" onClick={() => setSettingsOpen(false)}>✕</button>
            </div>
            {typeof menuSection === 'function'
              ? menuSection({ closeMenu: () => setSettingsOpen(false) })
              : menuSection}
            <div className="emulator-settings-modal__row emulator-settings-modal__row--label">
              <span id="emulator-volume-label">Sound · {volumeLevel}%</span>
            </div>
            <TouchVolumeButtons
              controlId="emulator-volume"
              currentLevel={volumeLevel}
              onSelect={applyVolume}
            />
            <div className="emulator-settings-modal__row">
              <span>Screen shade</span>
              <button type="button" className="emulator-shade-cycle" onClick={cycleShade}>
                <span className="emulator-shade-swatch" style={{ background: shade.color }} aria-hidden="true" />
                {shade.name}
              </button>
            </div>
            {bluetooth ? (
              <button type="button" className="emulator-settings-modal__bluetooth" onClick={() => openBluetooth('menu')}>Bluetooth</button>
            ) : null}
            {checkpointKey && <button type="button" onClick={inspectRecovery}>Recover progress</button>}
            {typeof onExit === 'function' && (
              <button type="button" className="emulator-settings-modal__exit" onClick={requestExit}>
                Exit game
              </button>
            )}
          </div>
        </div>
      )}

      {/* Reset / "start over" confirm — raised by the power-switch hotspot. */}
      {resetOpen && (
        <div className="emulator-reset-modal" role="dialog" aria-modal="true" aria-label="Start over">
          <div className="emulator-reset-modal__backdrop" onPointerDown={closeReset} />
          <div className="emulator-reset-modal__sheet" ref={resetDialogRef}>
            {softRestart && eraseConfirm ? (
              <>
                <div className="emulator-reset-modal__title">{nowPlaying?.name ? `Erase ${nowPlaying.name}'s saved game?` : 'Erase the saved game?'}</div>
                <div className="emulator-reset-modal__body">This can't be undone from the game. The old save stays in recovery.</div>
                <div className="emulator-reset-modal__actions">
                  <button type="button" className="emulator-reset-modal__cancel" data-autofocus onClick={closeReset} onPointerDown={closeReset}>{recoveryCopies ? 'Back to recovery' : 'Keep playing'}</button>
                  <button type="button" className="emulator-reset-modal__confirm" onClick={confirmReset} onPointerDown={confirmReset}>Erase and start new</button>
                </div>
              </>
            ) : softRestart ? (
              <>
                <div className="emulator-reset-modal__title">Restart {game?.title || 'this game'}?</div>
                <div className="emulator-reset-modal__body">Restart game goes back to the title screen. Continue loads the last in-game save.</div>
                <div className="emulator-reset-modal__actions">
                  <button type="button" className="emulator-reset-modal__cancel" data-autofocus onClick={closeReset} onPointerDown={closeReset}>Keep playing</button>
                  <button type="button" className="emulator-reset-modal__confirm" onClick={confirmRestart} onPointerDown={confirmRestart}>Restart game</button>
                  <button type="button" className="emulator-reset-modal__erase" onClick={() => setEraseConfirm(true)}>Erase saved game</button>
                </div>
              </>
            ) : (
              <>
              <div className="emulator-reset-modal__title">Start {game?.title || 'this game'} over?</div>
              <div className="emulator-reset-modal__body">
                {persistence?.persist && nowPlaying?.name
                  ? `This begins a fresh game for ${nowPlaying.name}. Their previous progress stays available in recovery.`
                  : 'This restarts the game from the beginning.'}
              </div>
              <div className="emulator-reset-modal__actions">
                <button type="button" className="emulator-reset-modal__cancel" data-autofocus onClick={() => setResetOpen(false)} onPointerDown={() => setResetOpen(false)}>
                  {recoveryCopies ? 'Back to recovery' : 'Keep playing'}
                </button>
                <button type="button" className="emulator-reset-modal__confirm" onClick={confirmReset} onPointerDown={confirmReset}>
                  Start over
                </button>
              </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default EmulatorConsole;
