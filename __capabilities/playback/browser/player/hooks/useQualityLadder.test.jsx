import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useQualityLadder, LADDER_NOTICE_TEXT, LADDER_NOTICE_MS, resolvePlaybackDisplayId } from './useQualityLadder.js';
import { normalizeQualityLadder } from '../../../../../shared/contracts/media/qualityLadder.mjs';
import INCIDENT from '../../../../../tests/fixtures/adaptive-playback/incident-2026-11-27.mjs';

vi.mock('../lib/playbackLogger.js', () => ({ playbackLog: vi.fn() }));

const ON = normalizeQualityLadder({ enabled: true });

function setup({ policy = ON, conversion = 'video', applyResult = { ok: true } } = {}) {
  const ctx = { expectedConversion: conversion, quality: {}, playingHeight: 1080 };
  const applyStep = vi.fn(() => applyResult);
  let now = 0;
  const hook = renderHook((props) => useQualityLadder(props), {
    initialProps: { policy, visitKey: 'visit-1', mediaKey: INCIDENT.contentId, readContext: () => ctx, applyStep, now: () => now },
  });
  const feed = (stall) => { now = stall.atMs; let out; act(() => { out = hook.result.current.onStallEvidence(stall); }); return out; };
  return { hook, ctx, applyStep, feed };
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

describe('resolvePlaybackDisplayId', () => {
  const win = (search, pathname) => ({ location: { search, pathname }, sessionStorage: null, localStorage: null });
  it('prefers ?device=, then the screen route name', () => {
    expect(resolvePlaybackDisplayId(win('?device=garage-tv', '/fitness'))).toBe('garage-tv');
    expect(resolvePlaybackDisplayId(win('', '/screen/office'))).toBe('office');
    expect(resolvePlaybackDisplayId(win('', '/media'))).toBe(null);
  });
});
