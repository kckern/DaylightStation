import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useQualityLadder, LADDER_NOTICE_TEXT, LADDER_NOTICE_MS, resolvePlaybackDisplayId } from './useQualityLadder.js';
import { normalizeQualityLadder } from '../../../../../shared/contracts/media/qualityLadder.mjs';
import INCIDENT from '../../../../../tests/fixtures/adaptive-playback/incident-2026-11-27.mjs';

vi.mock('../lib/playbackLogger.js', () => ({ playbackLog: vi.fn() }));

const ON = normalizeQualityLadder({ enabled: true });

function setup({ policy = ON, conversion = 'video', applyResult = { ok: true }, qualitySource = null } = {}) {
  const ctx = { expectedConversion: conversion, quality: {}, playingHeight: 1080, qualitySource };
  const applyStep = vi.fn(() => applyResult);
  const reportOutcome = vi.fn();
  let now = 0;
  const hook = renderHook((props) => useQualityLadder(props), {
    initialProps: { policy, visitKey: 'visit-1', mediaKey: INCIDENT.contentId, readContext: () => ctx, applyStep, reportOutcome, now: () => now },
  });
  const feed = (stall) => { now = stall.atMs; let out; act(() => { out = hook.result.current.onStallEvidence(stall); }); return out; };
  return { hook, ctx, applyStep, reportOutcome, feed };
}

describe('useQualityLadder', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('replays the incident: one step to 720p/4000 on the third stall, notice shown, nudge suppressed', () => {
    const { hook, applyStep, feed } = setup();
    const outs = INCIDENT.stalls.slice(0, 3).map(feed);
    expect(outs[2]).toMatchObject({ action: 'step', suppressNudge: true });
    act(() => { vi.advanceTimersByTime(0); });
    expect(applyStep).toHaveBeenCalledTimes(1);
    expect(applyStep.mock.calls[0][0]).toEqual({ maxResolution: '720', maxVideoBitrate: 4000 });
    expect(hook.result.current.notice).toBe(LADDER_NOTICE_TEXT);
    act(() => { vi.advanceTimersByTime(LADDER_NOTICE_MS); });
    expect(hook.result.current.notice).toBe(null);
  });

  it('takes no second step inside the dwell', () => {
    const { applyStep, ctx, feed } = setup();
    INCIDENT.stalls.slice(0, 3).forEach(feed);
    act(() => { vi.advanceTimersByTime(0); });
    Object.assign(ctx, { quality: { maxResolution: '720', maxVideoBitrate: 4000 }, playingHeight: 720 });
    const within = INCIDENT.stalls.filter((s) => s.atMs > INCIDENT.stalls[2].atMs && s.atMs < INCIDENT.stalls[2].atMs + ON.dwellMs);
    within.forEach(feed);
    act(() => { vi.advanceTimersByTime(0); });
    expect(applyStep).toHaveBeenCalledTimes(1);
  });

  it('a refused adoption leaves no notice and frees the step', () => {
    const { hook, applyStep, feed } = setup({ applyResult: { ok: false, code: 'PLAYBACK_CHANGED' } });
    INCIDENT.stalls.slice(0, 3).forEach(feed);
    act(() => { vi.advanceTimersByTime(0); });
    expect(hook.result.current.notice).toBe(null);
    feed(INCIDENT.stalls[3]);
    act(() => { vi.advanceTimersByTime(0); });
    expect(applyStep).toHaveBeenCalledTimes(2);
  });

  it('does nothing for a direct-play original, or when the household has not enabled it', () => {
    for (const opts of [{ conversion: 'none' }, { policy: normalizeQualityLadder({}) }]) {
      const { applyStep, feed } = setup(opts);
      const outs = INCIDENT.stalls.slice(0, 6).map(feed);
      act(() => { vi.advanceTimersByTime(0); });
      expect(applyStep).not.toHaveBeenCalled();
      expect(outs.every((o) => o.suppressNudge === false)).toBe(true);
    }
  });
});

describe('useQualityLadder delivery observations', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const obs = (over = {}) => ({ kind: 'video', outcome: 'complete', firstByteDurationMs: 150, transferDurationMs: 4800,
    requestDurationMs: 4950, newlyDeliveredMediaSeconds: 3, ...over });

  it('slow-link fragments from the Player turn the step into a bitrate step at 1080p', () => {
    const { hook, applyStep, feed } = setup();
    feed(INCIDENT.stalls[0]);
    feed(INCIDENT.stalls[1]);
    // Three slow-body fragments inside the window, then the third stall.
    act(() => { [150, 140, 160].forEach((fb) => hook.result.current.recordDelivery(obs({ firstByteDurationMs: fb }))); });
    feed(INCIDENT.stalls[2]);
    act(() => { vi.advanceTimersByTime(0); });
    expect(applyStep.mock.calls[0][0]).toEqual({ maxResolution: '1080', maxVideoBitrate: 4000 });
  });

  it('ignores audio, failed, and zero-credit fragments', () => {
    const { hook, applyStep, feed } = setup();
    INCIDENT.stalls.slice(0, 3).forEach((s) => {
      act(() => {
        hook.result.current.recordDelivery(obs({ kind: 'audio' }));
        hook.result.current.recordDelivery(obs({ outcome: 'aborted' }));
        hook.result.current.recordDelivery(obs({ newlyDeliveredMediaSeconds: 0 }));
      });
      feed(s);
    });
    act(() => { vi.advanceTimersByTime(0); });
    expect(applyStep.mock.calls[0][0]).toEqual({ maxResolution: '720', maxVideoBitrate: 4000 });
  });
});

describe('useQualityLadder outcomes (risk memory)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('reports each applied step as stepped, and the ladder end as floor, once', () => {
    const { reportOutcome, ctx, feed } = setup();
    INCIDENT.stalls.slice(0, 3).forEach(feed);
    act(() => { vi.advanceTimersByTime(0); });
    expect(reportOutcome).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'stepped', contentId: INCIDENT.contentId, rung: { maxResolution: '720', maxVideoBitrate: 4000 },
      incidentId: expect.stringContaining('visit-1'), evidence: expect.objectContaining({ stallCount: 3 }) }));
    Object.assign(ctx, { quality: { maxResolution: '720', maxVideoBitrate: 4000 }, playingHeight: 720 });
    INCIDENT.stalls.slice(3).forEach((s) => {
      feed(s);
      act(() => { vi.advanceTimersByTime(0); });
      const last = reportOutcome.mock.calls.at(-1)[0];
      if (last.kind === 'stepped' && last.rung.maxResolution === '480') Object.assign(ctx, { quality: { ...last.rung }, playingHeight: 480 });
    });
    const kinds = reportOutcome.mock.calls.map(([o]) => `${o.kind}:${o.rung.maxResolution}`);
    expect(kinds).toEqual(['stepped:720', 'stepped:480', 'floor:480']);
  });

  it('counts a clean play that started from risk memory as healthy, once, after ten minutes', () => {
    const { reportOutcome, ctx } = setup({ qualitySource: 'risk-memory' });
    Object.assign(ctx, { quality: { maxResolution: '720', maxVideoBitrate: 4000 } }); // the remembered start rung
    act(() => { vi.advanceTimersByTime(10 * 60_000); });
    expect(reportOutcome).toHaveBeenCalledTimes(1);
    expect(reportOutcome).toHaveBeenCalledWith(expect.objectContaining({ kind: 'healthy', rung: { maxResolution: '720', maxVideoBitrate: 4000 } }));
    act(() => { vi.advanceTimersByTime(30 * 60_000); });
    expect(reportOutcome).toHaveBeenCalledTimes(1);
  });

  it('reports nothing when the ladder is off', () => {
    const { reportOutcome, feed } = setup({ policy: normalizeQualityLadder({}), qualitySource: 'risk-memory' });
    INCIDENT.stalls.slice(0, 6).forEach(feed);
    act(() => { vi.advanceTimersByTime(20 * 60_000); });
    expect(reportOutcome).not.toHaveBeenCalled();
  });
});

describe('resolvePlaybackDisplayId', () => {
  const win = (search, pathname) => ({ location: { search, pathname }, sessionStorage: null, localStorage: null });
  it('prefers ?device=, then the screen route name', () => {
    expect(resolvePlaybackDisplayId(win('?device=garage-tv', '/fitness'))).toBe('garage-tv');
    expect(resolvePlaybackDisplayId(win('', '/screen/office'))).toBe('office');
    expect(resolvePlaybackDisplayId(win('', '/media'))).toBe(null);
  });
});
