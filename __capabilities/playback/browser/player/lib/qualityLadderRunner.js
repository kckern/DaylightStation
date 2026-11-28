/**
 * qualityLadderRunner — the Player's per-visit state around the pure quality
 * ladder (shared/contracts/media/qualityLadder.mjs).
 *
 * The media controller reports every declared stall (`playback.stalled`
 * evidence: buffer ahead, buffer growth rate). The runner keeps the visit's
 * stalls, seeks and steps, asks the ladder whether delivery is behind real
 * time, and answers with what to do:
 * - `step`  — replace the stream at a lower rung (position kept by the
 *   Player's quality adoption); the controller skips its nudge, which cannot
 *   add throughput and would spend the shared recovery budget (2026-11-27:
 *   three 1 ms nudges spent it and the film was held as exhausted).
 * - `none`  — nothing for the ladder to do; ordinary recovery proceeds.
 * While a step is settling (dwell) the nudge stays suppressed; at the floor
 * or step cap the stall goes back to the ordinary recovery ladder.
 *
 * Pure apart from the injected `log(event, data, level)`; time comes from the
 * evidence (`atMs`), so the incident replays deterministically.
 */
import { classifyDeliveryLimit, decideDeliveryDeficit, ladderApplies, nextRung } from '../../../../../shared/contracts/media/qualityLadder.mjs';

const MAX_STALLS = 64;
const MAX_DELIVERIES = 64;

export function createQualityLadderRunner({ policy, log = () => {} }) {
  let visit = { stalls: [], seeks: [], steps: [], deliveries: [], pending: null, held: new Set(), ended: false };

  const res = (q) => (q?.maxResolution != null ? String(q.maxResolution) : null);

  return {
    /** A new queue visit (new item): forget everything. */
    beginVisit({ atMs }) {
      visit = { stalls: [], seeks: [{ atMs, source: 'start' }], steps: [], deliveries: [], pending: null, held: new Set(), ended: false };
    },

    /**
     * One completed video fragment's timing (Player delivery observations), so
     * a deficit can be told apart: encoder behind (long first-byte wait) or a
     * slow link (quick first byte, slow body). See classifyDeliveryLimit.
     */
    recordDelivery({ atMs, firstByteDurationMs, transferDurationMs = null, requestDurationMs, mediaSeconds }) {
      visit.deliveries.push({ atMs, firstByteDurationMs, transferDurationMs, requestDurationMs, mediaSeconds });
      if (visit.deliveries.length > MAX_DELIVERIES) visit.deliveries.shift();
    },

    /** A seek a person made (not the player's own nudges or recovery seeks). */
    recordSeek({ atMs, source = 'user' }) {
      visit.seeks.push({ atMs, source });
      if (visit.seeks.length > 16) visit.seeks.shift();
    },

    /**
     * @param {{atMs:number, bufferAheadSec:number|null, growthRate:number|null, stallDurationMs?:number, currentTime?:number}} stall
     * @param {{deviceId:string|null, expectedConversion:string|null, quality:object, playingHeight:number|null}} ctx
     */
    onStall(stall, ctx) {
      const gate = ladderApplies({ policy, deviceId: ctx.deviceId, expectedConversion: ctx.expectedConversion, quality: ctx.quality });
      if (!gate.applies) {
        if (gate.reason !== 'disabled' && !visit.held.has(gate.reason)) {
          visit.held.add(gate.reason);
          log('playback.quality.hold', { reason: gate.reason, expectedConversion: ctx.expectedConversion ?? null }, 'info');
        }
        return { action: 'none', reason: gate.reason, suppressNudge: false };
      }
      visit.stalls.push(stall);
      if (visit.stalls.length > MAX_STALLS) visit.stalls.shift();
      const now = stall.atMs;
      const lastStep = visit.steps[visit.steps.length - 1];
      const verdict = decideDeliveryDeficit({ stalls: visit.stalls, now, sinceMs: lastStep?.atMs ?? -Infinity, seeks: visit.seeks, policy });
      const settling = Boolean(lastStep && now - lastStep.atMs < policy.dwellMs);
      if (!verdict.deficit) return { action: 'none', reason: verdict.reason, suppressNudge: settling, evidence: verdict.evidence };
      const cause = classifyDeliveryLimit({ deliveries: visit.deliveries, now, policy });
      const rung = nextRung({ playingHeight: ctx.playingHeight, quality: ctx.quality, steps: visit.steps, now, policy, limit: cause.limit });
      if (rung.action === 'hold') {
        if (rung.reason === 'dwell') return { action: 'none', reason: 'dwell', suppressNudge: true, evidence: verdict.evidence };
        if (!visit.ended) {
          visit.ended = true;
          log('playback.quality.floor', { at: res(ctx.quality) ?? (ctx.playingHeight ? String(ctx.playingHeight) : null),
            reason: rung.reason, steps: visit.steps.length, evidence: verdict.evidence }, 'warn');
        }
        return { action: 'none', reason: rung.reason, suppressNudge: false, evidence: verdict.evidence };
      }
      const out = { action: 'step', reason: rung.reason, from: rung.from, to: rung.to, atMs: now,
        limit: cause.limit, evidence: verdict.evidence, suppressNudge: true };
      visit.steps.push({ atMs: now, reason: rung.reason, from: rung.from, to: rung.to });
      visit.pending = out;
      log('playback.quality.stepdown', { reason: verdict.reason, step: rung.reason, from: res(rung.from), to: res(rung.to),
        fromBitrate: rung.from.maxVideoBitrate ?? null, toBitrate: rung.to.maxVideoBitrate, attempt: visit.steps.length,
        currentTime: stall.currentTime ?? null, evidence: verdict.evidence,
        limit: cause.limit, limitEvidence: cause.evidence }, 'warn');
      return out;
    },

    /** The Player adopted the step: the new rendition's startup stalls settle. */
    stepApplied(out) {
      if (visit.pending === out) visit.pending = null;
      visit.seeks.push({ atMs: out.atMs, source: 'start' });
      // The old rendition's fragments say nothing about the new one.
      visit.deliveries = [];
    },

    /** The Player could not adopt it (playback changed, unsupported): not a step. */
    stepRefused(out, code) {
      const i = visit.steps.findIndex((s) => s.atMs === out.atMs && s.to === out.to);
      if (i >= 0) visit.steps.splice(i, 1);
      if (visit.pending === out) visit.pending = null;
      log('playback.quality.step-refused', { code: code ?? null, to: res(out.to) }, 'warn');
    },

    snapshot() {
      const last = visit.steps[visit.steps.length - 1];
      return { steps: visit.steps.length, rung: last ? res(last.to) : null, ended: visit.ended, deliveries: visit.deliveries.length };
    },
  };
}
