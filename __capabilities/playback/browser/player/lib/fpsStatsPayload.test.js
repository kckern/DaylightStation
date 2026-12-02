import { describe, it, expect } from 'vitest';
import { buildFpsStatsPayload } from './fpsStatsPayload.js';

const baseSnapshot = {
  seconds: 107,
  duration: 441.76,
  currentMaxKbps: null,
  media: { title: 'Teasing', assetId: 'plex:59518' },
  isDash: true,
  shader: 'default'
};

describe('buildFpsStatsPayload', () => {
  it('returns the round-1-decimal currentTime and duration from the snapshot', () => {
    const out = buildFpsStatsPayload({ ...baseSnapshot, seconds: 107.234 });
    expect(out.currentTime).toBe(107.2);
    expect(out.duration).toBe(441.8);
  });

  it('reflects updated seconds when called with a fresh snapshot (the bug fix)', () => {
    // Audit §4.1: the original bug emitted the same currentTime forever
    // because the interval callback closed over `seconds` at effect-creation
    // time. Building the payload from a snapshot lets the caller pass the
    // latest ref value on each tick.
    const first = buildFpsStatsPayload(baseSnapshot);
    const later = buildFpsStatsPayload({ ...baseSnapshot, seconds: 441.7 });
    expect(first.currentTime).toBe(107);
    expect(later.currentTime).toBe(441.7);
  });

  it('passes through the bitrate cap', () => {
    expect(buildFpsStatsPayload({ ...baseSnapshot, currentMaxKbps: 5000 }).bitrateCapKbps).toBe(5000);
    expect(buildFpsStatsPayload(baseSnapshot).bitrateCapKbps).toBeNull();
  });

  it('threads estimatedFps from the options bag (component-side concern)', () => {
    expect(buildFpsStatsPayload(baseSnapshot, { estimatedFps: 30.5 }).estimatedFps).toBe(30.5);
    expect(buildFpsStatsPayload(baseSnapshot, { estimatedFps: 'supported' }).estimatedFps).toBe('supported');
    expect(buildFpsStatsPayload(baseSnapshot).estimatedFps).toBeNull();
  });

  it('preserves the asset key from any of three media-shape variants', () => {
    expect(buildFpsStatsPayload({ ...baseSnapshot, media: { assetId: 'a' } }).mediaKey).toBe('a');
    expect(buildFpsStatsPayload({ ...baseSnapshot, media: { key: 'k' } }).mediaKey).toBe('k');
    expect(buildFpsStatsPayload({ ...baseSnapshot, media: { plex: 'p' } }).mediaKey).toBe('p');
  });

  it('safe-handles missing or invalid snapshot', () => {
    const out = buildFpsStatsPayload({});
    expect(out.currentTime).toBeNull();
    expect(out.duration).toBeNull();
    expect(out.bitrateCapKbps).toBeNull();
    expect(out.isDash).toBe(false);
  });

  // 2026-12-02: a remote Speed change on the office screen played at 1.25x,
  // then 1.5x, then 2x (currentTime advanced 15, then 20, per 10 s line) while
  // every fps_stats line said playbackRate: 1. The field read the item's
  // metadata rate, not what the element plays at.
  it('reports the rate the element actually plays at, not the item metadata rate', () => {
    const out = buildFpsStatsPayload(baseSnapshot, { elementRate: 1.5 });
    expect(out.playbackRate).toBe(1.5);
  });

  it('falls back to the controlled rate, then the item rate, when no element is readable', () => {
    expect(buildFpsStatsPayload({ ...baseSnapshot, playbackRate: 1.25 }).playbackRate).toBe(1.25);
    expect(buildFpsStatsPayload({ ...baseSnapshot, media: { ...baseSnapshot.media, playbackRate: 2 } }).playbackRate).toBe(2);
    expect(buildFpsStatsPayload(baseSnapshot).playbackRate).toBe(1);
  });
});
