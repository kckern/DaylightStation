import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createQualityLadderRunner } from '../lib/qualityLadderRunner.js';
import { resolvePlaybackDisplayId } from '../lib/playbackDisplayId.js';
import { playbackLog } from '../lib/playbackLogger.js';
import { DaylightAPI } from '../../../../../frontend/src/lib/api.mjs';

export { resolvePlaybackDisplayId };

/** How long the "lowering quality" line stays up after a step. */
export const LADDER_NOTICE_MS = 12_000;
export const LADDER_NOTICE_TEXT = 'Lowering the picture quality to keep the video playing';
/** A visit that started at a remembered rung and plays this long without a step counts as healthy. */
export const HEALTHY_PLAY_MS = 10 * 60_000;

/** POST /api/v1/playback/outcomes (risk memory; idempotent on incidentId). */
export function postPlaybackOutcome(outcome) {
  return DaylightAPI('api/v1/playback/outcomes', outcome, 'POST').catch((error) => {
    playbackLog('quality.outcome-failed', { kind: outcome.kind, error: error?.message ?? String(error) }, { level: 'warn' });
  });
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
 * @param {(outcome:object) => void} [p.reportOutcome]  risk memory (default: POST outcomes)
 * @param {() => number} [p.now]
 * @returns {{ onStallEvidence: Function, recordSeek: Function, recordDelivery: Function, notice: string|null }}
 */
export function useQualityLadder({ policy, visitKey, mediaKey, readContext, applyStep, reportOutcome = postPlaybackOutcome, now = () => Date.now() }) {
  const runner = useMemo(() => createQualityLadderRunner({
    policy,
    log: (event, data, level) => playbackLog(event.replace(/^playback\./, ''), { mediaKey: mediaKeyRef.current, ...data }, { level }),
  }), [policy]);
  const mediaKeyRef = useRef(mediaKey);
  mediaKeyRef.current = mediaKey;
  const deviceId = useMemo(() => resolvePlaybackDisplayId(), []);
  const deviceIdRef = useRef(deviceId);
  deviceIdRef.current = deviceId;
  const readRef = useRef(readContext);
  readRef.current = readContext;
  const applyRef = useRef(applyStep);
  applyRef.current = applyStep;
  const reportRef = useRef(reportOutcome);
  reportRef.current = reportOutcome;
  const visitRef = useRef(visitKey);
  visitRef.current = visitKey;
  // What the server's risk memory learns from this visit (playback-quality.md).
  const report = useCallback((kind, rung, evidence = null, atMs = now()) => {
    if (!policy?.enabled || !rung?.maxResolution) return;
    reportRef.current?.({
      incidentId: `${visitRef.current ?? 'visit'}:${kind}:${rung.maxResolution}:${atMs}`,
      contentId: mediaKeyRef.current, display: deviceIdRef.current, kind,
      rung: { maxResolution: String(rung.maxResolution), maxVideoBitrate: rung.maxVideoBitrate ?? null },
      ...(evidence ? { evidence } : {}),
    });
  }, [policy]); // eslint-disable-line react-hooks/exhaustive-deps
  const flooredRef = useRef(false);
  const [notice, setNotice] = useState(null);
  const noticeTimer = useRef(null);

  useEffect(() => { runner.beginVisit({ atMs: now() }); flooredRef.current = false; }, [runner, visitKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // A visit that started at a remembered rung and plays cleanly tells the
  // risk memory the box can take it (enough of these raise the start rung).
  useEffect(() => {
    if (!policy?.enabled) return undefined;
    const timer = setTimeout(() => {
      const ctx = readRef.current?.() ?? {};
      if (ctx.qualitySource === 'risk-memory' && runner.snapshot().steps === 0) report('healthy', ctx.quality);
    }, HEALTHY_PLAY_MS);
    return () => clearTimeout(timer);
  }, [runner, visitKey, policy, report]);
  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  const onStallEvidence = useCallback((stall) => {
    const ctx = readRef.current();
    const out = runner.onStall(stall, { deviceId, ...ctx });
    if (out.action !== 'step') {
      if (['at-floor', 'step-cap'].includes(out.reason) && !flooredRef.current) {
        flooredRef.current = true;
        report('floor', ctx.quality?.maxResolution ? ctx.quality : (ctx.playingHeight ? { maxResolution: String(ctx.playingHeight) } : null), out.evidence, stall.atMs);
      }
      return out;
    }
    // Adopt on the next task: the controller is mid-stall handling, and the
    // replacement swaps its element.
    setTimeout(() => {
      const result = applyRef.current?.({ maxResolution: out.to.maxResolution, maxVideoBitrate: out.to.maxVideoBitrate }, out)
        ?? { ok: false, code: 'QUALITY_UNSUPPORTED' };
      if (result.ok === false) { runner.stepRefused(out, result.code); return; }
      runner.stepApplied(out);
      report('stepped', out.to, out.evidence, out.atMs);
      setNotice(LADDER_NOTICE_TEXT);
      clearTimeout(noticeTimer.current);
      noticeTimer.current = setTimeout(() => setNotice(null), LADDER_NOTICE_MS);
    }, 0);
    return out;
  }, [runner, deviceId, report]);

  const recordSeek = useCallback((source = 'user') => runner.recordSeek({ atMs: now(), source }), [runner]); // eslint-disable-line react-hooks/exhaustive-deps

  // A Player delivery observation (lib/recovery/deliveryObservation.js). Only a
  // completed video fragment that carried new media says how fast it came.
  const recordDelivery = useCallback((observation) => {
    if (!observation || observation.kind !== 'video' || observation.outcome !== 'complete') return;
    const mediaSeconds = Number(observation.newlyDeliveredMediaSeconds);
    if (!(mediaSeconds > 0)) return;
    runner.recordDelivery({
      atMs: now(),
      firstByteDurationMs: observation.firstByteDurationMs ?? null,
      transferDurationMs: observation.transferDurationMs ?? null,
      requestDurationMs: observation.requestDurationMs ?? null,
      mediaSeconds,
    });
  }, [runner]); // eslint-disable-line react-hooks/exhaustive-deps

  return { onStallEvidence, recordSeek, recordDelivery, notice };
}
