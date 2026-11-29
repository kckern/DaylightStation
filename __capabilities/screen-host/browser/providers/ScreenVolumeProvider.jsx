import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  ScreenVolumeContext,
  _publishMasterState,
} from '../../../../frontend/src/lib/volume/ScreenVolumeContext.js';
import { volumeCurve, decibelGain } from './volumeCurve.js';
import getLogger from '../../../../frontend/src/lib/logging/Logger.js';

const clamp = (n) => {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
};

let _logger;
function logger() {
  if (!_logger) _logger = getLogger().child({ component: 'ScreenVolumeProvider' });
  return _logger;
}

function readInitial(storageKey, defaultMaster) {
  const fallback = clamp(defaultMaster);
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    const m = Number(parsed?.master);
    return Number.isFinite(m) ? clamp(m) : fallback;
  } catch {
    return fallback;
  }
}

export function ScreenVolumeProvider({
  children,
  storageKey = 'screen-volume',
  defaultMaster = 0.5,
  stepSize = 0.1,
  outputCeiling = 1,
  curveExponent = 1,
  curve = null,
  rangeDb = null,
  fixed = false,
}) {
  // Fixed mode (e.g. living-room TV where hardware controls volume):
  // master is locked at defaultMaster, localStorage is bypassed, and
  // setMaster / step / toggleMute are no-ops. The HUD toast never fires
  // because master never changes after init.
  const [master, setMasterState] = useState(() =>
    fixed ? clamp(defaultMaster) : readInitial(storageKey, defaultMaster)
  );
  // preMute = the most recent non-zero master. Used to restore on unmute.
  const preMuteRef = useRef(master > 0 ? master : clamp(defaultMaster));
  const muted = master === 0;
  // Transient output multiplier for the sleep timer's fade-out (RQ-STEER-12).
  // Never persisted, never shown in the volume toast, applies in fixed mode
  // too — it scales the output, not the user's dial.
  const [fade, setFadeState] = useState(1);
  const setFade = useCallback((next) => setFadeState(clamp(next)), []);

  // Track latest non-zero master as the unmute target.
  useEffect(() => {
    if (master > 0) preMuteRef.current = master;
  }, [master]);

  // Map the user-facing master [0,1] to the output amplitude. A `curve` (list of
  // {in,out} control points) reshapes the dial piecewise-linearly — e.g. a knee
  // at {in:0.5,out:0.1} gives the bottom half fine control over the quiet 0–10%
  // range and the top half the audible 10–100% range. Without a curve we fall
  // back to (master ** curveExponent): curveExponent=2 is a perceptual curve,
  // curveExponent=1 is plain linear. Either way × outputCeiling caps the max
  // amplitude. master remains the user-facing level (HUD, persistence, mute).
  // `rangeDb` (a decibel dial: every step the same loudness change) wins over both.
  const shaped = Number(rangeDb) > 0
    ? decibelGain(master, rangeDb)
    : curve
      ? volumeCurve(master, curve)
      : Math.pow(master, curveExponent);
  const effectiveMaster = shaped * clamp(outputCeiling) * fade;

  // Mirror state into module scope for non-React consumers (sound effects, etc).
  // Logged at info, not debug: debug never reaches the store, and the one
  // question a "the volume keys did nothing" report needs answered is whether
  // the master moved at all. Rate-limited so a held key cannot flood it.
  useEffect(() => {
    _publishMasterState(master, effectiveMaster, muted);
    logger().sampled('master-changed', {
      master: Number(master.toFixed(2)),
      effectiveMaster: Number(effectiveMaster.toFixed(3)),
      muted,
    }, { maxPerMinute: 30, aggregate: true });
  }, [master, effectiveMaster, muted]);

  // Say where the dial is and when it moves. Until this existed the provider
  // logged nothing but persistence failures, so a panel whose master had reached
  // 1.0 — where every further key press is a no-op — was indistinguishable in
  // the logs from one nobody had touched. `atCeiling` is the whole point.
  const prevRef = useRef(null);
  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { master, muted };
    const shape = {
      master, effectiveMaster, muted,
      atCeiling: master >= 1,
      atFloor: master <= 0,
    };
    if (prev === null) {
      logger().info('master-initialised', { ...shape, fixed, storageKey });
      return;
    }
    if (prev.master === master && prev.muted === muted) return;
    logger().info('master-changed', { ...shape, from: prev.master });
  }, [master, muted, effectiveMaster, fixed, storageKey]);

  // Persist on every change (skipped in fixed mode — the master is config-driven,
  // not user-driven, so there's nothing to remember across sessions).
  useEffect(() => {
    if (fixed) return;
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({ master, muted }));
    } catch (e) {
      logger().warn('persist-failed', { error: e.message, storageKey });
    }
  }, [fixed, storageKey, master, muted]);

  const setMaster = useCallback((next) => {
    if (fixed) return;
    setMasterState(clamp(next));
  }, [fixed]);

  // Vol-up / vol-down. While muted, applies delta on top of preMute (so the
  // first press unmutes AND moves the level — keys always do what they say).
  const step = useCallback((delta) => {
    if (fixed) return;
    setMasterState((prev) => {
      if (prev === 0) return clamp(preMuteRef.current + delta);
      return clamp(prev + delta);
    });
  }, [fixed]);

  const toggleMute = useCallback(() => {
    if (fixed) return;
    setMasterState((prev) => (prev === 0 ? preMuteRef.current : 0));
  }, [fixed]);

  const value = useMemo(
    () => ({ master, effectiveMaster, muted, setMaster, step, toggleMute, stepSize, fade, setFade }),
    [master, effectiveMaster, muted, setMaster, step, toggleMute, stepSize, fade, setFade],
  );

  return (
    <ScreenVolumeContext.Provider value={value}>
      {children}
    </ScreenVolumeContext.Provider>
  );
}

export default ScreenVolumeProvider;
