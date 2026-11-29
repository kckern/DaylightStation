// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createQualityLadderRunner } from './qualityLadderRunner.js';
import { normalizeQualityLadder } from '../../../../../shared/contracts/media/qualityLadder.mjs';
import INCIDENT from '../../../../../tests/fixtures/adaptive-playback/incident-2026-11-27.mjs';

const ON = normalizeQualityLadder({ enabled: true });
const context = (over = {}) => ({ deviceId: 'office-tv', expectedConversion: 'video', quality: {}, playingHeight: 1080, ...over });

function runner(policy = ON) {
  const log = vi.fn();
  return { r: createQualityLadderRunner({ policy, log }), log };
}

/** Feed the incident's stalls; returns every step decision with the stall it came on. */
function replay(r, stalls, ctx) {
  const steps = [];
  stalls.forEach((s, i) => {
    const out = r.onStall(s, ctx(steps));
    if (out.action === 'step') { steps.push({ index: i, ...out }); r.stepApplied(out); }
  });
  return steps;
}

describe('qualityLadderRunner on the 2026-11-27 incident', () => {
  it('steps 1080 → 720 on the third stall and suppresses the nudge from then on', () => {
    const { r, log } = runner();
    r.beginVisit({ atMs: 0 });
    const outs = INCIDENT.stalls.slice(0, 3).map((s) => r.onStall(s, context()));
    expect(outs[0]).toMatchObject({ action: 'none', suppressNudge: false });
    expect(outs[2]).toMatchObject({ action: 'step', suppressNudge: true, reason: 'lower',
      from: { maxResolution: '1080' }, to: { maxResolution: '720', maxVideoBitrate: 4000 } });
    expect(log).toHaveBeenCalledWith('playback.quality.stepdown', expect.objectContaining({
      reason: 'delivery-below-realtime', from: '1080', to: '720',
      evidence: expect.objectContaining({ stallCount: 3, medianGrowthRate: 0.682 }) }), 'warn');
  });

  it('if the lower rung still starves, steps once more after the dwell, then holds at the floor', () => {
    const { r, log } = runner();
    r.beginVisit({ atMs: 0 });
    const steps = replay(r, INCIDENT.stalls, (taken) => context({
      quality: taken.length ? { ...taken[taken.length - 1].to } : {},
      playingHeight: taken.length ? Number(taken[taken.length - 1].to.maxResolution) : 1080,
    }));
    expect(steps.map((s) => s.to.maxResolution)).toEqual(['720', '480']);
    expect(INCIDENT.stalls[steps[1].index].atMs - INCIDENT.stalls[steps[0].index].atMs).toBeGreaterThanOrEqual(ON.dwellMs);
    expect(log).toHaveBeenCalledWith('playback.quality.floor', expect.objectContaining({ at: '480' }), 'warn');
    // At the floor the ordinary recovery ladder gets the stall back.
    const last = INCIDENT.stalls[INCIDENT.stalls.length - 1];
    expect(r.onStall({ ...last, atMs: last.atMs + 1 }, context({ quality: { maxResolution: '480' }, playingHeight: 480 })).suppressNudge).toBe(false);
  });

  it('a refused adoption (playback changed) does not count as a step', () => {
    const { r } = runner();
    r.beginVisit({ atMs: 0 });
    INCIDENT.stalls.slice(0, 2).forEach((s) => r.onStall(s, context()));
    const out = r.onStall(INCIDENT.stalls[2], context());
    r.stepRefused(out, 'PLAYBACK_CHANGED');
    expect(r.onStall(INCIDENT.stalls[3], context())).toMatchObject({ action: 'step', to: { maxResolution: '720' } });
  });

  it('a new visit starts with no stalls and no steps', () => {
    const { r } = runner();
    r.beginVisit({ atMs: 0 });
    replay(r, INCIDENT.stalls.slice(0, 3), () => context());
    r.beginVisit({ atMs: 200000 });
    expect(r.onStall({ ...INCIDENT.stalls[0], atMs: 252000 }, context())).toMatchObject({ action: 'none' });
    expect(r.snapshot()).toMatchObject({ steps: 0 });
  });
});

describe('qualityLadderRunner holds', () => {
  it('logs once and never suppresses the nudge when the ladder does not apply', () => {
    const { r, log } = runner();
    r.beginVisit({ atMs: 0 });
    const outs = INCIDENT.stalls.slice(0, 5).map((s) => r.onStall(s, context({ expectedConversion: 'none' })));
    expect(outs.every((o) => o.action === 'none' && o.suppressNudge === false)).toBe(true);
    expect(log.mock.calls.filter(([e]) => e === 'playback.quality.hold')).toHaveLength(1);
    expect(log).toHaveBeenCalledWith('playback.quality.hold', expect.objectContaining({ reason: 'no-video-encode' }), 'info');
  });

  it('is silent when the household has not turned it on', () => {
    const { r, log } = runner(normalizeQualityLadder({}));
    r.beginVisit({ atMs: 0 });
    INCIDENT.stalls.slice(0, 5).forEach((s) => r.onStall(s, context()));
    expect(log).not.toHaveBeenCalled();
  });

  it('a person seeking resets the settle window', () => {
    const { r } = runner();
    r.beginVisit({ atMs: 0 });
    r.recordSeek({ atMs: INCIDENT.stalls[0].atMs - 1000, source: 'user' });
    const outs = INCIDENT.stalls.slice(0, 3).map((s) => r.onStall(s, context()));
    expect(outs[2].action).toBe('none');
  });
});

describe('qualityLadderRunner: which limit, which rung', () => {
  it('the incident fragments (6 s first byte) make the step a resolution step, logged as an encoder limit', () => {
    const { r, log } = runner();
    r.beginVisit({ atMs: 0 });
    INCIDENT.deliveries.filter((d) => d.atMs <= INCIDENT.stalls[2].atMs).forEach((d) => r.recordDelivery(d));
    const outs = INCIDENT.stalls.slice(0, 3).map((s) => r.onStall(s, context()));
    expect(outs[2]).toMatchObject({ action: 'step', reason: 'lower', limit: 'encoder', to: { maxResolution: '720' } });
    expect(log).toHaveBeenCalledWith('playback.quality.stepdown', expect.objectContaining({ limit: 'encoder',
      limitEvidence: expect.objectContaining({ slowFragments: expect.any(Number) }) }), 'warn');
  });

  it('a slow link (quick first byte, long transfer) keeps 1080p and halves the bitrate', () => {
    const { r } = runner();
    r.beginVisit({ atMs: 0 });
    INCIDENT.stalls.slice(0, 3).forEach((s, i) => {
      r.recordDelivery({ atMs: s.atMs - 500, firstByteDurationMs: 150, transferDurationMs: 4800, requestDurationMs: 4950, mediaSeconds: 3 });
      if (i === 0) r.recordDelivery({ atMs: s.atMs - 4000, firstByteDurationMs: 140, transferDurationMs: 4700, requestDurationMs: 4840, mediaSeconds: 3 });
    });
    const outs = INCIDENT.stalls.slice(0, 3).map((s) => r.onStall(s, context()));
    expect(outs[2]).toMatchObject({ action: 'step', reason: 'lower-bitrate', limit: 'link', to: { maxResolution: '1080', maxVideoBitrate: 4000 } });
  });

  it('no fragment timing (native HLS, original files) is unknown and steps resolution as before', () => {
    const { r } = runner();
    r.beginVisit({ atMs: 0 });
    const outs = INCIDENT.stalls.slice(0, 3).map((s) => r.onStall(s, context()));
    expect(outs[2]).toMatchObject({ reason: 'lower', limit: 'unknown', to: { maxResolution: '720' } });
  });

  it('fragments from before a step do not judge the new rendition', () => {
    const { r } = runner();
    r.beginVisit({ atMs: 0 });
    INCIDENT.deliveries.filter((d) => d.atMs <= INCIDENT.stalls[2].atMs).forEach((d) => r.recordDelivery(d));
    INCIDENT.stalls.slice(0, 3).forEach((s) => { const o = r.onStall(s, context()); if (o.action === 'step') r.stepApplied(o); });
    expect(r.snapshot().deliveries).toBe(0);
  });
});
