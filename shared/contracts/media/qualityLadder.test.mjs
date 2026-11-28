// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_QUALITY_LADDER, normalizeQualityLadder, decideDeliveryDeficit, nextRung, ladderApplies, classifyDeliveryLimit,
} from './qualityLadder.mjs';
import INCIDENT from '../../../tests/fixtures/adaptive-playback/incident-2026-11-27.mjs';

const ON = normalizeQualityLadder({ enabled: true });

/** Replay the incident: the first moment a deficit is declared, and the stalls it saw. */
function firstDeficit(stalls, policy = ON, extra = {}) {
  for (let i = 0; i < stalls.length; i += 1) {
    const verdict = decideDeliveryDeficit({ stalls: stalls.slice(0, i + 1), now: stalls[i].atMs, policy, ...extra });
    if (verdict.deficit) return { index: i, verdict };
  }
  return null;
}

describe('ladder policy', () => {
  it('is off by default and applies to every display once enabled', () => {
    expect(DEFAULT_QUALITY_LADDER.enabled).toBe(false);
    expect(normalizeQualityLadder(undefined)).toEqual(DEFAULT_QUALITY_LADDER);
    expect(ON.displays).toEqual([]);
  });

  it('reads the YAML shape (snake_case) and keeps rungs ordered high to low', () => {
    const p = normalizeQualityLadder({
      enabled: true, displays: ['office-tv'], floor: '360', remint_first: true,
      rungs: [{ max_resolution: '480', max_video_bitrate: 2000 }, { max_resolution: '1080p', max_video_bitrate: 8000 },
        { max_resolution: 360, max_video_bitrate: 1000 }],
      deficit: { window_seconds: 90, min_stalls: 4, max_growth_rate: 0.9 },
      dwell_seconds: 60, max_steps: 3,
    });
    expect(p.rungs.map((r) => r.maxResolution)).toEqual(['1080', '480', '360']);
    expect(p).toMatchObject({ enabled: true, displays: ['office-tv'], floor: '360', remintFirst: true, dwellMs: 60000, maxSteps: 3 });
    expect(p.deficit).toMatchObject({ windowMs: 90000, minStalls: 4, maxGrowthRate: 0.9, minGrowthRate: 0.1 });
  });

  it('falls back to defaults for malformed values instead of throwing (config must never break playback)', () => {
    const p = normalizeQualityLadder({ enabled: 'yes', rungs: 'many', floor: 'tiny', dwell_seconds: -4, max_steps: 0 });
    expect(p).toEqual(DEFAULT_QUALITY_LADDER);
  });
});

describe('ladderApplies', () => {
  const base = { policy: ON, deviceId: 'office-tv', expectedConversion: 'video', quality: {} };
  it.each([
    [{ policy: DEFAULT_QUALITY_LADDER }, 'disabled'],
    [{ quality: { adaptive: false } }, 'adaptive-off'],
    [{ expectedConversion: 'none' }, 'no-video-encode'],
    [{ expectedConversion: 'remux' }, 'no-video-encode'],
    [{ expectedConversion: null }, 'no-video-encode'],
    [{ policy: { ...ON, displays: ['garage-tv'] } }, 'display-not-listed'],
    [{ policy: { ...ON, displays: ['garage-tv'] }, deviceId: null }, 'display-not-listed'],
  ])('holds %j → %s', (override, reason) => {
    expect(ladderApplies({ ...base, ...override })).toEqual({ applies: false, reason });
  });
  it('applies to a listed display re-encoding the video', () => {
    expect(ladderApplies({ ...base, policy: { ...ON, displays: ['office-tv'] } })).toEqual({ applies: true, reason: null });
  });
});

describe('decideDeliveryDeficit on the 2026-11-27 incident', () => {
  it('declares a deficit on the third stall, ~12 s after the first, long before exhaustion', () => {
    const hit = firstDeficit(INCIDENT.stalls);
    expect(hit.index).toBe(2);
    expect(INCIDENT.stalls[2].atMs - INCIDENT.stalls[0].atMs).toBeLessThan(15000);
    expect(INCIDENT.stalls[2].atMs).toBeLessThan(INCIDENT.exhaustedAtMs);
    expect(hit.verdict.evidence).toMatchObject({ stallCount: 3, windowMs: 60000 });
    expect(hit.verdict.evidence.medianGrowthRate).toBeCloseTo(0.682, 3);
  });

  it('counts only stalls after the last step (hysteresis)', () => {
    const at = INCIDENT.stalls[2].atMs;
    const v = decideDeliveryDeficit({ stalls: INCIDENT.stalls.slice(0, 4), now: INCIDENT.stalls[3].atMs, sinceMs: at, policy: ON });
    expect(v.deficit).toBe(false);
    expect(v.evidence.stallCount).toBe(1);
  });

  it('ignores stalls inside the settle window after a person seeks', () => {
    const seekAt = INCIDENT.stalls[0].atMs - 2000;
    const v = decideDeliveryDeficit({ stalls: INCIDENT.stalls.slice(0, 3), now: INCIDENT.stalls[2].atMs,
      seeks: [{ atMs: seekAt, source: 'user' }], policy: ON });
    expect(v.evidence.stallCount).toBe(2);
    expect(v.deficit).toBe(false);
  });

  it('does not treat the player\'s own nudge seeks as a person seeking', () => {
    const stalls = INCIDENT.stalls.filter((s) => s.atMs > INCIDENT.nudges[0]).slice(0, 3);
    const v = decideDeliveryDeficit({ stalls, now: stalls[2].atMs, seeks: INCIDENT.seeks, policy: ON });
    expect(v.deficit).toBe(true);
  });

  it('is not a deficit when the buffer kept up (growth ≥ 0.95x) or stalls had buffer ahead', () => {
    const keptUp = INCIDENT.stalls.slice(0, 3).map((s) => ({ ...s, growthRate: 1.2 }));
    expect(decideDeliveryDeficit({ stalls: keptUp, now: keptUp[2].atMs, policy: ON }))
      .toMatchObject({ deficit: false, reason: 'keeping-up' });
    const ahead = INCIDENT.stalls.slice(0, 3).map((s) => ({ ...s, bufferAheadSec: 4 }));
    expect(decideDeliveryDeficit({ stalls: ahead, now: ahead[2].atMs, policy: ON }).deficit).toBe(false);
  });

  it('is not a deficit when nothing arrived at all (growth ~0: a dead link is the jolt ladder\'s job)', () => {
    const dead = INCIDENT.stalls.slice(0, 3).map((s) => ({ ...s, growthRate: 0 }));
    expect(decideDeliveryDeficit({ stalls: dead, now: dead[2].atMs, policy: ON }))
      .toMatchObject({ deficit: false, reason: 'no-delivery' });
  });

  it('needs the stalls inside the window, not spread across the film', () => {
    const spread = INCIDENT.stalls.slice(0, 3).map((s, i) => ({ ...s, atMs: i * 70000 }));
    expect(decideDeliveryDeficit({ stalls: spread, now: 140000, policy: ON }).deficit).toBe(false);
  });
});

describe('nextRung', () => {
  const now = 100000;
  it('steps 1080 → 720/4000 from an uncapped 1080p picture', () => {
    expect(nextRung({ playingHeight: 1080, quality: {}, steps: [], now, policy: ON }))
      .toEqual({ action: 'step', from: { maxResolution: '1080', maxVideoBitrate: 8000 }, to: { maxResolution: '720', maxVideoBitrate: 4000 }, reason: 'lower' });
  });

  it('reads the current rung from the caps in force before the picture height', () => {
    expect(nextRung({ playingHeight: 0, quality: { maxResolution: '720' }, steps: [{ atMs: 0 }], now, policy: ON }).to)
      .toEqual({ maxResolution: '480', maxVideoBitrate: 2000 });
  });

  it('never exceeds an explicit bitrate ceiling a person set', () => {
    const r = nextRung({ playingHeight: 1080, quality: { maxVideoBitrate: 3000 }, steps: [], now, policy: ON });
    expect(r.to).toEqual({ maxResolution: '720', maxVideoBitrate: 3000 });
  });

  it('holds inside the dwell after a step, then steps again', () => {
    const steps = [{ atMs: now - 10000 }];
    expect(nextRung({ playingHeight: 720, quality: { maxResolution: '720' }, steps, now, policy: ON }))
      .toEqual({ action: 'hold', reason: 'dwell', retryInMs: 35000 });
    expect(nextRung({ playingHeight: 720, quality: { maxResolution: '720' }, steps, now: now + 35000, policy: ON }).action).toBe('step');
  });

  it('holds at the floor and at the step cap — it never loops', () => {
    expect(nextRung({ playingHeight: 480, quality: { maxResolution: '480' }, steps: [{ atMs: 0 }], now, policy: { ...ON, maxSteps: 9 } }))
      .toEqual({ action: 'hold', reason: 'at-floor' });
    expect(nextRung({ playingHeight: 720, quality: { maxResolution: '720' }, steps: [{ atMs: 0 }, { atMs: 1 }], now, policy: ON }))
      .toEqual({ action: 'hold', reason: 'step-cap' });
  });

  it('respects a configured floor and rung table', () => {
    const policy = normalizeQualityLadder({ enabled: true, floor: '720' });
    expect(nextRung({ playingHeight: 720, quality: {}, steps: [], now, policy })).toEqual({ action: 'hold', reason: 'at-floor' });
  });

  it('can re-mint at the same rung first when configured (remint_first)', () => {
    const policy = { ...ON, remintFirst: true };
    expect(nextRung({ playingHeight: 1080, quality: {}, steps: [], now, policy }))
      .toMatchObject({ action: 'step', reason: 'remint', to: { maxResolution: '1080', maxVideoBitrate: 8000 } });
    expect(nextRung({ playingHeight: 1080, quality: {}, steps: [{ atMs: 0, reason: 'remint' }], now, policy }))
      .toMatchObject({ action: 'step', reason: 'lower', to: { maxResolution: '720' } });
  });

  it('cannot place an unknown picture (no height, no caps) and holds', () => {
    expect(nextRung({ playingHeight: 0, quality: {}, steps: [], now, policy: ON })).toEqual({ action: 'hold', reason: 'unknown-rung' });
  });
});

describe('bitrate rungs: same resolution, lower bitrate, for a slow link', () => {
  const ON2 = normalizeQualityLadder({ enabled: true });
  it('the default table holds a link-only 1080p/4000 rung between 1080p/8000 and 720p/4000', () => {
    expect(ON2.rungs).toEqual([
      { maxResolution: '1080', maxVideoBitrate: 8000 },
      { maxResolution: '1080', maxVideoBitrate: 4000, when: 'link' },
      { maxResolution: '720', maxVideoBitrate: 4000 },
      { maxResolution: '480', maxVideoBitrate: 2000 },
    ]);
  });

  it('reads `when: link` rungs from YAML and rejects an exact duplicate', () => {
    const p = normalizeQualityLadder({ enabled: true, rungs: [
      { max_resolution: '720', max_video_bitrate: 4000 }, { max_resolution: '720', max_video_bitrate: 2500, when: 'link' },
      { max_resolution: '480', max_video_bitrate: 2000 }] });
    expect(p.rungs.map((r) => `${r.maxResolution}/${r.maxVideoBitrate}${r.when ? `/${r.when}` : ''}`)).toEqual(['720/4000', '720/2500/link', '480/2000']);
    const dup = normalizeQualityLadder({ enabled: true, rungs: [{ max_resolution: '720', max_video_bitrate: 4000 }, { max_resolution: '720', max_video_bitrate: 4000 }] });
    expect(dup.rungs).toEqual(DEFAULT_QUALITY_LADDER.rungs);
  });

  it('a link limit lowers bitrate and keeps resolution; then the next lower bitrate', () => {
    expect(nextRung({ playingHeight: 1080, quality: {}, steps: [], now: 100000, policy: ON2, limit: 'link' }))
      .toEqual({ action: 'step', reason: 'lower-bitrate', from: { maxResolution: '1080', maxVideoBitrate: 8000 }, to: { maxResolution: '1080', maxVideoBitrate: 4000 } });
    expect(nextRung({ playingHeight: 1080, quality: { maxResolution: '1080', maxVideoBitrate: 4000 }, steps: [{ atMs: 0 }], now: 100000, policy: ON2, limit: 'link' }).to)
      .toEqual({ maxResolution: '480', maxVideoBitrate: 2000 });
  });

  it('an encoder limit (or unknown) lowers resolution and never takes a link-only rung', () => {
    for (const limit of ['encoder', 'unknown', undefined]) {
      expect(nextRung({ playingHeight: 1080, quality: {}, steps: [], now: 100000, policy: ON2, limit }))
        .toMatchObject({ reason: 'lower', to: { maxResolution: '720', maxVideoBitrate: 4000 } });
    }
    // After a bitrate step, an encoder limit still drops resolution, keeping the lower bitrate cap.
    expect(nextRung({ playingHeight: 1080, quality: { maxResolution: '1080', maxVideoBitrate: 4000 }, steps: [{ atMs: 0 }], now: 100000, policy: ON2, limit: 'encoder' }).to)
      .toEqual({ maxResolution: '720', maxVideoBitrate: 4000 });
  });
});

describe('classifyDeliveryLimit', () => {
  const ON2 = normalizeQualityLadder({ enabled: true });
  const at = (ms) => INCIDENT.deliveries.filter((d) => d.atMs <= ms);
  it('reads the 2026-11-27 fragments as an encoder limit (6 s first byte, ms transfer)', () => {
    const now = INCIDENT.stalls[2].atMs + 60000;
    const v = classifyDeliveryLimit({ deliveries: at(now), now, policy: ON2 });
    expect(v.limit).toBe('encoder');
    expect(v.evidence.slowFragments).toBeGreaterThanOrEqual(3);
    expect(v.evidence.medianWaitShare).toBeGreaterThan(0.9);
  });

  it('a quick first byte and a long transfer is a link limit', () => {
    const deliveries = [0, 4000, 8000, 12000].map((atMs) => ({ atMs, firstByteDurationMs: 120, transferDurationMs: 5200, requestDurationMs: 5320, bytes: 3_000_000, mediaSeconds: 3 }));
    expect(classifyDeliveryLimit({ deliveries, now: 12000, policy: ON2 })).toMatchObject({ limit: 'link' });
  });

  it('is unknown with too few slow fragments, a mixed picture, or only fast fragments', () => {
    const fast = [0, 1000, 2000, 3000].map((atMs) => ({ atMs, firstByteDurationMs: 200, transferDurationMs: 100, requestDurationMs: 300, mediaSeconds: 3 }));
    expect(classifyDeliveryLimit({ deliveries: fast, now: 3000, policy: ON2 }).limit).toBe('unknown');
    const mixed = [0, 4000, 8000, 12000].map((atMs) => ({ atMs, firstByteDurationMs: 2500, transferDurationMs: 2500, requestDurationMs: 5000, mediaSeconds: 3 }));
    expect(classifyDeliveryLimit({ deliveries: mixed, now: 12000, policy: ON2 }).limit).toBe('unknown');
    expect(classifyDeliveryLimit({ deliveries: [], now: 0, policy: ON2 }).limit).toBe('unknown');
  });

  it('ignores fragments older than the window and ones with no timing', () => {
    const old = [0, 4000, 8000].map((atMs) => ({ atMs, firstByteDurationMs: 120, transferDurationMs: 5200, requestDurationMs: 5320, mediaSeconds: 3 }));
    expect(classifyDeliveryLimit({ deliveries: old, now: 200000, policy: ON2 }).limit).toBe('unknown');
    const noTiming = [0, 4000, 8000].map((atMs) => ({ atMs, firstByteDurationMs: null, transferDurationMs: null, requestDurationMs: 6000, mediaSeconds: 3 }));
    expect(classifyDeliveryLimit({ deliveries: noTiming, now: 8000, policy: ON2 }).limit).toBe('unknown');
  });
});
