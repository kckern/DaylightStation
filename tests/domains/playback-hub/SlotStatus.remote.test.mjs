import { describe, it, expect } from 'vitest';
import { SlotStatus } from "../../../__app_modules/media/media/server/domain/playback-hub/value-objects/SlotStatus.mjs";

const base = {
  position: 5, color: 'grey', bt_connected: true, paused: false, now_playing: null,
  volume: 30, playlist_pos: 2, playlist_count: 9, armed_source: 'api',
};

describe('SlotStatus remote-control fields', () => {
  it('keeps valid optional fields', () => {
    const s = new SlotStatus({ ...base, playing: true, title: 'Clair de Lune', label: 'Bedroom Bulb Speaker',
      positionSec: 12.5, durationSec: 300, trackId: '582033' });
    expect(s.playing).toBe(true);
    expect(s.title).toBe('Clair de Lune');
    expect(s.label).toBe('Bedroom Bulb Speaker');
    expect(s.positionSec).toBe(12.5);
    expect(s.durationSec).toBe(300);
    expect(s.trackId).toBe('582033');
  });

  it('is null for each field left out (an older hub)', () => {
    const s = new SlotStatus(base);
    for (const k of ['playing', 'title', 'label', 'positionSec', 'durationSec', 'trackId']) expect(s[k]).toBeNull();
  });

  it('drops a bad value instead of throwing', () => {
    const s = new SlotStatus({ ...base, playing: 'yes', title: '', label: 42, positionSec: -1,
      durationSec: 0, trackId: {} });
    for (const k of ['playing', 'title', 'label', 'positionSec', 'durationSec', 'trackId']) expect(s[k]).toBeNull();
    expect(new SlotStatus({ ...base, positionSec: NaN, durationSec: Infinity }).positionSec).toBeNull();
    expect(new SlotStatus({ ...base, trackId: 582033 }).trackId).toBe('582033');
  });
});
