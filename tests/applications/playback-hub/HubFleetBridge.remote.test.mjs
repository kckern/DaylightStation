import { describe, it, expect } from 'vitest';
import { HubFleetBridge, mapLaneToSnapshot } from "../../../__app_modules/media/media/server/application/playback-hub/runtime/HubFleetBridge.mjs";
import { validateSessionSnapshot } from '../../../shared/contracts/media/shapes.mjs';

const NOW = '2026-12-01T12:00:00.000Z';
const lane = (over = {}) => ({
  position: 5, color: 'grey', bt_connected: true, paused: false,
  now_playing: { queue: { source: 'plex', id: '767429' }, title: 'Clair de Lune' },
  volume: 30, playlist_pos: 1, playlist_count: 3, armed_source: 'api',
  playing: true, title: 'Clair de Lune', label: 'Bedroom Bulb Speaker', positionSec: 42.5, durationSec: 300,
  ...over,
});
const QUEUE = { current: 1, items: [
  { index: 0, plexId: '111', title: 'One' },
  { index: 1, plexId: '222', title: 'Clair de Lune' },
  { index: 2, plexId: null, title: null },
] };

describe('mapLaneToSnapshot — what a remote needs', () => {
  it('a playing slot with null now_playing (title not loaded yet) is playing', () => {
    const { snapshot } = mapLaneToSnapshot(lane({ now_playing: null, title: null }), NOW);
    expect(snapshot.state).toBe('playing');
    expect(snapshot.currentItem).toEqual({ contentId: 'playback-hub:grey', format: 'audio', duration: 300 });
    expect(validateSessionSnapshot(snapshot).valid).toBe(true);
  });

  it('paused while playing is paused; nothing running is idle', () => {
    expect(mapLaneToSnapshot(lane({ now_playing: null, paused: true }), NOW).snapshot.state).toBe('paused');
    const idle = mapLaneToSnapshot(lane({ now_playing: null, playing: false }), NOW).snapshot;
    expect(idle.state).toBe('idle');
    expect(idle.position).toBe(0);
    expect(idle.currentItem).toBeNull();
  });

  it('carries playback seconds, duration and volume; no playback rate', () => {
    const { snapshot } = mapLaneToSnapshot(lane(), NOW);
    expect(snapshot.position).toBe(42.5);
    expect(snapshot.currentItem.duration).toBe(300);
    expect(snapshot.config.volume).toBe(30);
    expect('playbackRate' in snapshot.config).toBe(false);
  });

  it('lists the hub queue with hub:<slot>:<index> ids and the current track', () => {
    const { snapshot } = mapLaneToSnapshot(lane(), NOW, QUEUE);
    expect(snapshot.queue).toEqual({ currentIndex: 1, upNextCount: 0, items: [
      { queueItemId: 'hub:5:0', contentId: 'plex:111', format: 'audio', title: 'One' },
      { queueItemId: 'hub:5:1', contentId: 'plex:222', format: 'audio', title: 'Clair de Lune' },
      { queueItemId: 'hub:5:2', contentId: 'playback-hub:grey:2', format: 'audio' },
    ] });
    expect(snapshot.currentItem).toMatchObject({ contentId: 'plex:222', queueItemId: 'hub:5:1', title: 'Clair de Lune' });
    expect(validateSessionSnapshot(snapshot).valid).toBe(true);
  });

  it('follows the live playlist position over the queue read', () => {
    const { snapshot } = mapLaneToSnapshot(lane({ playlist_pos: 0 }), NOW, QUEUE);
    expect(snapshot.queue.currentIndex).toBe(0);
    expect(snapshot.currentItem.contentId).toBe('plex:111');
  });

  it('without a queue read the playlist ref stands in for the track', () => {
    const { snapshot } = mapLaneToSnapshot(lane(), NOW);
    expect(snapshot.currentItem.contentId).toBe('plex:767429');
    expect(snapshot.queue.items).toEqual([]);
  });
});

describe('HubFleetBridge queue reads', () => {
  function rig() {
    const published = [];
    let handler;
    const realtimeGateway = {
      observeHubStatus: (h) => { handler = h; return () => {}; },
      publishDeviceState: (p) => published.push(p),
    };
    const clock = { t: 0, now() { return this.t; } };
    const reads = [];
    const queueSource = { getQueue: async (slot) => { reads.push(slot); return { ok: true, ...QUEUE }; } };
    const bridge = new HubFleetBridge({ realtimeGateway, clock, queueSource, logger: { info() {}, debug() {}, warn() {}, error() {} } });
    bridge.start();
    return { bridge, published, reads, clock, emit: (devices) => handler({ devices }) };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('reads the queue once, re-publishes with it, and reads again on a track change or after 15 s', async () => {
    const r = rig();
    r.emit([lane()]);
    expect(r.reads).toEqual([5]);
    await settle();
    const last = r.published.at(-1).snapshot;
    expect(last.queue.items).toHaveLength(3);
    expect(last.currentItem.contentId).toBe('plex:222');

    r.clock.t = 3000; r.emit([lane()]);
    expect(r.reads).toHaveLength(1);
    r.clock.t = 6000; r.emit([lane({ playlist_pos: 2 })]);
    expect(r.reads).toHaveLength(2);
    await settle();
    r.clock.t = 21000; r.emit([lane({ playlist_pos: 2 })]);
    expect(r.reads).toHaveLength(3);
  });

  it('does not read an idle slot, and without a source publishes an empty queue', async () => {
    const r = rig();
    r.emit([lane({ now_playing: null, playing: false })]);
    expect(r.reads).toHaveLength(0);
    r.bridge.attachQueueSource(null);
    r.emit([lane()]);
    await settle();
    expect(r.published.at(-1).snapshot.queue.items).toEqual([]);
  });
});
