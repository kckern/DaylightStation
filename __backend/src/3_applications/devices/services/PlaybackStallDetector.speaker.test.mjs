import { describe, it, expect, vi } from 'vitest';
import { PlaybackStallDetector } from './PlaybackStallDetector.mjs';

function rig() {
  let listener;
  let now = 1_700_000_000_000;
  const onStall = vi.fn();
  const detector = new PlaybackStallDetector({
    presenceGateway: { subscribeDeviceStates: (l) => { listener = l; return () => {}; } },
    clock: { now: () => now },
    stallThresholdMs: 60_000,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    onStall,
  });
  detector.start();
  const beat = (deviceId) => listener({
    deviceId, reason: 'heartbeat', ts: new Date(now).toISOString(),
    snapshot: {
      sessionId: 's', state: 'playing', position: 42,
      currentItem: { contentId: 'plex:222', format: 'audio', title: 'Clair de Lune', duration: 300 },
      queue: { items: [], currentIndex: -1, upNextCount: 0 },
      config: { shuffle: false, repeat: 'off', shader: null, volume: 30 },
      meta: { ownerId: deviceId, updatedAt: new Date(now).toISOString() },
    },
  });
  return { detector, onStall, beat, advance: (ms) => { now += ms; } };
}

describe('PlaybackStallDetector and playback-hub speakers', () => {
  it('a speaker frozen for five minutes raises no stall', () => {
    const r = rig();
    for (let i = 0; i < 60; i += 1) { r.beat('speaker-grey'); r.advance(5000); }
    expect(r.onStall).not.toHaveBeenCalled();
    expect(r.detector.getStallState('speaker-grey')).toBeNull();
  });

  it('the same frozen beats from a screen still raise one', () => {
    const r = rig();
    for (let i = 0; i < 60; i += 1) { r.beat('office-tv'); r.advance(5000); }
    expect(r.onStall).toHaveBeenCalledTimes(1);
  });
});
