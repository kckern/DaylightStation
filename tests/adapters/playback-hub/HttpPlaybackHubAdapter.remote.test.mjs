import { describe, it, expect } from 'vitest';
import { HttpPlaybackHubAdapter, mapHubStatus } from "../../../__app_modules/media/media/server/adapters/playback-hub/HttpPlaybackHubAdapter.mjs";

/** An HttpClient double: answers each request from a handler, records it. */
function client(handler) {
  const calls = [];
  return {
    calls,
    async requestRaw(method, url, opts) {
      calls.push({ method, url, body: opts.body, timeout: opts.timeout });
      const out = await handler({ method, url, body: opts.body });
      return { status: out.status, data: out.body === undefined ? '' : JSON.stringify(out.body) };
    },
  };
}
const adapterWith = (http) => new HttpPlaybackHubAdapter({
  baseUrl: 'http://hub:8080', requestTimeoutSec: 2, commandTimeoutSec: 30, httpClient: http, logger: { warn() {}, info() {} },
});
const quietErr = (code) => Object.assign(new Error(code), { code });

describe('mapHubStatus remote-control fields', () => {
  it('keeps the slot number and the playback seconds apart', () => {
    const s = mapHubStatus({ slot: 5, color: 'grey', bt_connected: true, paused: false, now_playing: null,
      volume: 30, playlist_pos: 1, playlist_count: 4, armed_source: 'api',
      playing: true, title: 'Clair de Lune', label: 'Bedroom Bulb Speaker', position: 42.5, duration: 300 });
    expect(s.position).toBe(5);
    expect(s.positionSec).toBe(42.5);
    expect(s.durationSec).toBe(300);
    expect(s.playing).toBe(true);
    expect(s.title).toBe('Clair de Lune');
    expect(s.label).toBe('Bedroom Bulb Speaker');
    expect(s.playlist_pos).toBe(1);
    expect(s.playlist_count).toBe(4);
    expect(s.trackId).toBeNull();
    expect(mapHubStatus({ slot: 5, color: 'grey', bt_connected: true, paused: false, now_playing: null,
      volume: 30, playlist_pos: 1, playlist_count: 4, track_id: '582033' }).trackId).toBe('582033');
  });

  it('leaves odd values out rather than failing the slot', () => {
    const s = mapHubStatus({ slot: 5, color: 'grey', bt_connected: false, paused: false, now_playing: null,
      volume: null, playlist_pos: null, playlist_count: null, position: null, duration: 'x' });
    expect(s.positionSec).toBeNull();
    expect(s.durationSec).toBeNull();
  });
});

describe('HttpPlaybackHubAdapter.playback', () => {
  it('posts the action with its body on the command timeout', async () => {
    const http = client(() => ({ status: 200, body: { ok: true, volume: 40 } }));
    const out = await adapterWith(http).playback(5, 'volume', { volume: 40 });
    expect(out).toEqual({ ok: true, body: { ok: true, volume: 40 } });
    expect(http.calls[0]).toMatchObject({ method: 'POST', url: 'http://hub:8080/api/playback/5/volume', body: { volume: 40 }, timeout: 30000 });
  });

  it('reads 409, a 200 with ok:false, 404 and 400 as typed answers', async () => {
    const answers = [
      [{ status: 409, body: { ok: false, error: 'not playing' } }, { ok: false, reason: 'not_playing', message: 'not playing' }],
      [{ status: 200, body: { ok: false, response: null } }, { ok: false, reason: 'not_playing', message: null }],
      [{ status: 404, body: { ok: false, error: 'slot not found' } }, { ok: false, reason: 'unknown_slot', message: 'slot not found' }],
      [{ status: 400, body: { ok: false, error: 'index out of range (0..3)' } }, { ok: false, reason: 'rejected', message: 'index out of range (0..3)' }],
    ];
    for (const [reply, expected] of answers) {
      expect(await adapterWith(client(() => reply)).playback(5, 'pause')).toEqual(expected);
    }
  });

  it('takes a stop refusal message from the skipped list', async () => {
    const http = client(() => ({ status: 409, body: { ok: false, applied: [], skipped: [{ color: 'grey', reason: 'idle', message: 'Nothing to stop' }] } }));
    expect(await adapterWith(http).playback(5, 'stop')).toEqual({ ok: false, reason: 'not_playing', message: 'Nothing to stop' });
  });

  it('throws HUB_HTTP_ERROR on a 5xx and maps transport failures', async () => {
    await expect(adapterWith(client(() => ({ status: 500, body: {} }))).playback(5, 'next')).rejects.toMatchObject({ code: 'HUB_HTTP_ERROR' });
    await expect(adapterWith(client(() => { throw quietErr('TIMEOUT'); })).playback(5, 'next')).rejects.toMatchObject({ code: 'HUB_TIMEOUT' });
    await expect(adapterWith(client(() => { throw quietErr('ECONNREFUSED'); })).playback(5, 'next')).rejects.toMatchObject({ code: 'HUB_NETWORK_ERROR' });
  });

  it('refuses an unknown action or slot before sending', async () => {
    const http = client(() => ({ status: 200, body: {} }));
    await expect(adapterWith(http).playback(5, 'shuffle')).rejects.toMatchObject({ code: 'INVALID_ACTION' });
    await expect(adapterWith(http).playback(0, 'play')).rejects.toMatchObject({ code: 'INVALID_SLOT' });
    expect(http.calls).toHaveLength(0);
  });
});

describe('HttpPlaybackHubAdapter.getQueue', () => {
  it('maps items on the short read timeout', async () => {
    const http = client(() => ({ status: 200, body: { ok: true, slot: 5, current: 1, items: [
      { index: 0, plex_id: '111', title: 'One' }, { index: 1, plex_id: null, title: null }, { bogus: true },
    ] } }));
    const out = await adapterWith(http).getQueue(5);
    expect(out).toEqual({ ok: true, current: 1, items: [
      { index: 0, plexId: '111', title: 'One' }, { index: 1, plexId: null, title: null },
    ] });
    expect(http.calls[0]).toMatchObject({ method: 'GET', url: 'http://hub:8080/api/queue/5', timeout: 2000 });
  });

  it('answers not playing / unknown slot, throws on transport', async () => {
    expect(await adapterWith(client(() => ({ status: 409, body: { ok: false, error: 'not playing' } }))).getQueue(5))
      .toMatchObject({ ok: false, reason: 'not_playing' });
    expect(await adapterWith(client(() => ({ status: 404, body: { ok: false } }))).getQueue(9))
      .toMatchObject({ ok: false, reason: 'unknown_slot' });
    await expect(adapterWith(client(() => { throw quietErr('TIMEOUT'); })).getQueue(5)).rejects.toMatchObject({ code: 'HUB_TIMEOUT' });
  });
});
