import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createQualityLadderRunner } from '../lib/qualityLadderRunner.js';
import { readLogDeviceId } from '../../../../../frontend/src/lib/logging/logDeviceId.js';
import { playbackLog } from '../lib/playbackLogger.js';

/** How long the "lowering quality" line stays up after a step. */
export const LADDER_NOTICE_MS = 12_000;
export const LADDER_NOTICE_TEXT = 'Lowering the picture quality to keep the video playing';

/**
 * Which display this Player is on, for the policy's `displays` list: the
 * kiosk's `?device=` id (the same one the logger stamps), else the screen
 * route name (`/screen/office` → `office`).
 */
export function resolvePlaybackDisplayId(win = typeof window !== 'undefined' ? window : null) {
  if (!win) return null;
  let id = null;
  try { id = readLogDeviceId(win.location, win.sessionStorage, win.localStorage); } catch { id = null; }
  if (id) return id;
  const m = String(win.location?.pathname || '').match(/^\/screen\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

/**
 * The Player's automatic quality step-down (shared/contracts/media/qualityLadder.mjs).
 *
 * @param {object} p
 * @param {object} p.policy            normalizeQualityLadder() (player config `adaptive_quality`)
 * @param {string|null} p.visitKey     the current queue visit; a new one forgets the ladder
 * @param {string|null} p.mediaKey
 * @param {() => {expectedConversion:string|null, quality:object, playingHeight:number|null}} p.readContext
 * @param {(quality:object, step:object) => {ok:boolean, code?:string}} p.applyStep  position-keeping replacement
 * @param {() => number} [p.now]
 * @returns {{ onStallEvidence: Function, recordSeek: Function, notice: string|null }}
 */
export function useQualityLadder({ policy, visitKey, mediaKey, readContext, applyStep, now = () => Date.now() }) {
  const runner = useMemo(() => createQualityLadderRunner({
    policy,
    log: (event, data, level) => playbackLog(event.replace(/^playback\./, ''), { mediaKey: mediaKeyRef.current, ...data }, { level }),
  }), [policy]);
  const mediaKeyRef = useRef(mediaKey);
  mediaKeyRef.current = mediaKey;
  const deviceId = useMemo(() => resolvePlaybackDisplayId(), []);
  const readRef = useRef(readContext);
  readRef.current = readContext;
  const applyRef = useRef(applyStep);
  applyRef.current = applyStep;
  const [notice, setNotice] = useState(null);
  const noticeTimer = useRef(null);

  useEffect(() => { runner.beginVisit({ atMs: now() }); }, [runner, visitKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  const onStallEvidence = useCallback((stall) => {
    const out = runner.onStall(stall, { deviceId, ...readRef.current() });
    if (out.action !== 'step') return out;
    // Adopt on the next task: the controller is mid-stall handling, and the
    // replacement swaps its element.
    setTimeout(() => {
      const result = applyRef.current?.({ maxResolution: out.to.maxResolution, maxVideoBitrate: out.to.maxVideoBitrate }, out)
        ?? { ok: false, code: 'QUALITY_UNSUPPORTED' };
      if (result.ok === false) { runner.stepRefused(out, result.code); return; }
      runner.stepApplied(out);
      setNotice(LADDER_NOTICE_TEXT);
      clearTimeout(noticeTimer.current);
      noticeTimer.current = setTimeout(() => setNotice(null), LADDER_NOTICE_MS);
    }, 0);
    return out;
  }, [runner, deviceId]);

  const recordSeek = useCallback((source = 'user') => runner.recordSeek({ atMs: now(), source }), [runner]); // eslint-disable-line react-hooks/exhaustive-deps

  return { onStallEvidence, recordSeek, notice };
}
