import { describe, it, expect } from 'vitest';
import { CompositeNowPlayingReader } from "./CompositeNowPlayingReader.mjs";

describe('CompositeNowPlayingReader', () => {
  it('merges readers, first reader wins per device, and survives one failing', async () => {
    const reader = new CompositeNowPlayingReader([
      { list: async () => [{ deviceId: 'fleet:tv', screenId: 'tv', contentId: 'plex:1', state: 'paused', position: 5 }] },
      { list: async () => { throw new Error('boom'); } },
      { list: () => [
        { deviceId: 'fleet:tv', screenId: 'tv', contentId: 'plex:1', state: 'playing', position: null },
        { deviceId: 'browser:kid', screenId: null, contentId: 'plex:2', state: 'playing', position: null },
      ] },
    ]);
    expect(await reader.list()).toEqual([
      { deviceId: 'fleet:tv', screenId: 'tv', contentId: 'plex:1', state: 'paused', position: 5 },
      { deviceId: 'browser:kid', screenId: null, contentId: 'plex:2', state: 'playing', position: null },
    ]);
  });
  it('keeps every row the winning reader gives for a device (two player sessions on one phone)', async () => {
    const reader = new CompositeNowPlayingReader([
      { list: () => [{ deviceId: 'fleet:tv', screenId: 'tv', contentId: 'plex:1', state: 'paused', position: 5 }] },
      { list: () => [
        { deviceId: 'fleet:tv', screenId: 'tv', contentId: 'plex:9', state: 'playing', position: null },
        { deviceId: 'fleet:phone', screenId: 'phone', contentId: 'plex:2', state: 'playing', position: null },
        { deviceId: 'fleet:phone', screenId: 'phone', contentId: 'plex:3', state: 'playing', position: null },
      ] },
    ]);
    expect((await reader.list()).map((r) => `${r.deviceId}|${r.contentId}`))
      .toEqual(['fleet:tv|plex:1', 'fleet:phone|plex:2', 'fleet:phone|plex:3']);
  });
  it('throws only when every reader fails (so the caller reports "unknown")', async () => {
    const reader = new CompositeNowPlayingReader([{ list: async () => { throw new Error('a'); } }]);
    await expect(reader.list()).rejects.toThrow();
  });
});
