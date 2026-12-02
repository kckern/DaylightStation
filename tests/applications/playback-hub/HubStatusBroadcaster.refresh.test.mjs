import { describe, it, expect, vi } from 'vitest';
import { HubStatusBroadcaster } from "../../../__app_modules/media/media/server/application/playback-hub/runtime/HubStatusBroadcaster.mjs";
import { SlotStatus } from "../../../__app_modules/media/media/server/domain/playback-hub/value-objects/SlotStatus.mjs";

const slot = new SlotStatus({ position: 5, color: 'grey', bt_connected: true, paused: false, now_playing: null,
  volume: 30, playlist_pos: 1, playlist_count: 3, armed_source: null,
  playing: true, title: 'Clair de Lune', label: 'Bedroom Bulb Speaker', positionSec: 12, durationSec: 300 });

describe('HubStatusBroadcaster.refreshNow', () => {
  it('reads once and publishes the remote-control fields', async () => {
    const published = [];
    const gateway = { getStatus: vi.fn(async () => [slot]) };
    const b = new HubStatusBroadcaster({ gateway, eventPublisher: { publish: (p) => published.push(p) }, logger: { debug() {} }, sleepFn: async () => {} });
    const [a, c] = [b.refreshNow(), b.refreshNow()];
    expect(await a).toBe(true);
    expect(await c).toBe(true);
    expect(gateway.getStatus).toHaveBeenCalledTimes(1);
    expect(published[0].topic).toBe('playback-hub:status');
    expect(published[0].data.devices[0]).toMatchObject({ position: 5, playing: true, title: 'Clair de Lune',
      label: 'Bedroom Bulb Speaker', positionSec: 12, durationSec: 300, trackId: null });
  });

  it('answers false and publishes nothing when the read fails', async () => {
    const published = [];
    const b = new HubStatusBroadcaster({ gateway: { getStatus: async () => { throw new Error('down'); } },
      eventPublisher: { publish: (p) => published.push(p) }, logger: { debug() {} }, sleepFn: async () => {} });
    expect(await b.refreshNow()).toBe(false);
    expect(published).toHaveLength(0);
  });
});
