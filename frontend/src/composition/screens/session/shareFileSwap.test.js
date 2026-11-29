// @vitest-environment daylight-dom
import { describe, it, expect, vi } from 'vitest';
import { swapShareToFile } from './shareFileSwap.js';
import { getPlayerSessionRegistry, __resetPlayerSessionRegistryForTests } from '../../../../../__capabilities/playback/browser/sessions/playerSessionRegistry.js';

const ID = 's000000000001';
const snap = (over = {}) => ({ state: 'playing', position: 1234.5, currentItem: { contentId: `share:${ID}` }, queue: { items: [{ contentId: `share:${ID}` }], currentIndex: 0 }, ...over });
const source = (snapshot, adopt = vi.fn(() => ({ ok: true }))) => ({ capture: () => ({ snapshot }), adopt });

describe('swapShareToFile', () => {
  it('re-adopts the SAME item at its position, playing, as a share-file-ready adopt (not a resilience reload)', () => {
    const s = source(snap());
    expect(swapShareToFile({ source: s, jobId: ID })).toEqual({ swapped: true, fromSrcKind: 'stream', toSrcKind: 'file', position: 1234.5, paused: false });
    const [snapshot, options] = s.adopt.mock.calls[0];
    expect(snapshot.position).toBe(1234.5);
    expect(snapshot.currentItem.contentId).toBe(`share:${ID}`);
    expect(options).toMatchObject({ reason: 'share-file-ready', autoplay: true, operationId: expect.stringContaining('share-file-') });
  });

  it('a paused viewer stays paused and keeps the position', () => {
    const s = source(snap({ state: 'paused' }));
    expect(swapShareToFile({ source: s, jobId: ID })).toMatchObject({ swapped: true, paused: true, position: 1234.5 });
    expect(s.adopt.mock.calls[0][1].autoplay).toBe(false);
  });

  it('waits while seeking, loading or buffering, or when the position cannot be read', () => {
    for (const state of ['seeking', 'loading', 'buffering', 'ended']) {
      const s = source(snap({ state }));
      expect(swapShareToFile({ source: s, jobId: ID })).toMatchObject({ swapped: false, retry: true });
      expect(s.adopt).not.toHaveBeenCalled();
    }
    // Every layer turns an unknown position into 0, so 0 is "unknown" too: never a swap to the start.
    for (const position of [0, NaN, undefined, -1]) {
      const unknown = source(snap({ position }));
      expect(swapShareToFile({ source: unknown, jobId: ID })).toMatchObject({ swapped: false, retry: true, reason: 'position-unknown' });
      expect(unknown.adopt).not.toHaveBeenCalled();
    }
    const noPos = source(snap({ position: NaN }));
    expect(swapShareToFile({ source: noPos, jobId: ID })).toMatchObject({ swapped: false, retry: true, reason: 'position-unknown' });
    expect(noPos.adopt).not.toHaveBeenCalled();
  });

  it('anything but a plain success is tried again', () => {
    expect(swapShareToFile({ source: source(snap(), vi.fn(() => ({ ok: false, code: 'BUSY' }))), jobId: ID })).toEqual({ swapped: false, retry: true, reason: 'BUSY' });
    expect(swapShareToFile({ source: source(snap(), vi.fn(() => null)), jobId: ID })).toMatchObject({ swapped: false, retry: true });
    expect(swapShareToFile({ source: source(snap(), vi.fn(() => ({ ok: 'queued' }))), jobId: ID }).swapped).toBe(false);
  });

  it('does nothing when the screen is not on this share, or the source cannot adopt', () => {
    expect(swapShareToFile({ source: source(snap({ currentItem: { contentId: 'plex:9' } })), jobId: ID })).toMatchObject({ swapped: false, retry: false, reason: 'not-on-share' });
    expect(swapShareToFile({ source: { capture: () => ({ snapshot: snap() }) }, jobId: ID })).toMatchObject({ swapped: false, retry: false });
    expect(swapShareToFile({ source: null, jobId: ID }).swapped).toBe(false);
  });
});

describe('swapShareToFile for a playlist item', () => {
  const PLID = 'share:pl-0a1b2c3d:2';
  it('matches the screen on the item\'s queue id, not only on share:<job>', () => {
    const s = source(snap({ currentItem: { contentId: PLID } }));
    expect(swapShareToFile({ source: s, jobId: ID, contentId: PLID })).toMatchObject({ swapped: true });
    expect(s.adopt).toHaveBeenCalledTimes(1);
  });
  it('another item of the playlist, or a single share of that job id, is not this swap', () => {
    const s = source(snap({ currentItem: { contentId: 'share:pl-0a1b2c3d:3' } }));
    expect(swapShareToFile({ source: s, jobId: ID, contentId: PLID })).toMatchObject({ swapped: false, reason: 'not-on-share' });
    expect(s.adopt).not.toHaveBeenCalled();
  });
});

describe('what the player mounted decides', () => {
  const file = `https://x.example/api/v1/share/jobs/${ID}/media`;
  const stream = 'https://x.example/api/v1/share/jobs/' + ID + '/stream';
  it('a file already mounted is not swapped, and not retried', () => {
    const s = source(snap());
    expect(swapShareToFile({ source: s, jobId: ID, mountedSrc: file })).toEqual({ swapped: false, retry: false, reason: 'already-file' });
    expect(s.adopt).not.toHaveBeenCalled();
  });
  it('a stream (or an unknown mount) is swapped', () => {
    for (const mountedSrc of [stream, null, undefined, '']) {
      const s = source(snap());
      expect(swapShareToFile({ source: s, jobId: ID, mountedSrc })).toMatchObject({ swapped: true });
    }
  });
});

describe('the mounted source is read from the PLAYER, not the first video on the page', () => {
  const file = `https://x.example/api/v1/share/jobs/${ID}/media`;
  const register = (el) => getPlayerSessionRegistry().registerPlayerSession({ player: { getMediaElement: () => el } });
  const page = (...srcs) => srcs.map((currentSrc) => { const v = document.createElement('video'); Object.defineProperty(v, 'currentSrc', { value: currentSrc }); document.body.appendChild(v); return v; });
  const cleanup = () => { document.body.innerHTML = ''; __resetPlayerSessionRegistryForTests(); };

  it('an unrelated first video does not make a streaming player look like the file', () => {
    const [ambient, playing] = page(file, 'https://x.example/stream.mp4');   // the FIRST one happens to carry the file url
    register(playing);
    const s = source(snap());
    expect(swapShareToFile({ source: s, jobId: ID })).toMatchObject({ swapped: true });
    cleanup();
  });

  it('the player\'s own element carrying the file is already-file, whatever else is on the page', () => {
    const [ambient, playing] = page('https://x.example/ambient.mp4', file);
    register(playing);
    const s = source(snap());
    expect(swapShareToFile({ source: s, jobId: ID })).toEqual({ swapped: false, retry: false, reason: 'already-file' });
    cleanup();
  });

  it('a player with no element is unknown: it proceeds to adopt', () => {
    page(file);
    register(null);
    expect(swapShareToFile({ source: source(snap()), jobId: ID })).toMatchObject({ swapped: true });
    cleanup();
  });
});

describe('a playlist item, through the player registry', () => {
  const PLID = 'share:pl-0a1b2c3d:2';
  const register = (src) => { const v = document.createElement('video'); Object.defineProperty(v, 'currentSrc', { value: src }); getPlayerSessionRegistry().registerPlayerSession({ player: { getMediaElement: () => v } }); };
  it('streaming: one swap; once the item\'s file (job media or the item media route) is mounted: already-file', () => {
    register('https://x.example/stream.mp4');
    const s = source(snap({ currentItem: { contentId: PLID } }));
    expect(swapShareToFile({ source: s, jobId: ID, contentId: PLID })).toMatchObject({ swapped: true });
    expect(s.adopt).toHaveBeenCalledTimes(1);
    for (const src of [`https://x.example/api/v1/share/jobs/${ID}/media`, 'https://x.example/api/v1/share/playlists/pl-0a1b2c3d/items/2/media']) {
      __resetPlayerSessionRegistryForTests();
      register(src);
      const t = source(snap({ currentItem: { contentId: PLID } }));
      expect(swapShareToFile({ source: t, jobId: ID, contentId: PLID })).toEqual({ swapped: false, retry: false, reason: 'already-file' });
      expect(t.adopt).not.toHaveBeenCalled();
    }
    __resetPlayerSessionRegistryForTests();
  });
});

describe('swapShareToFile for a share under the video\'s own id', () => {
  const VIDEO = 'youtube:qr0f6t2UbOo';
  const canonical = (share) => snap({ currentItem: { contentId: VIDEO, ...(share ? { share } : {}) }, queue: { items: [{ contentId: VIDEO }], currentIndex: 0 } });

  it('matches the screen by currentItem.share.jobId and re-adopts the same id (which now resolves to the file)', () => {
    const s = source(canonical({ jobId: ID }));
    expect(swapShareToFile({ source: s, jobId: ID, contentId: VIDEO })).toMatchObject({ swapped: true });
    expect(s.adopt.mock.calls[0][0].currentItem.contentId).toBe(VIDEO);
  });

  it('the same video played from a menu (no share, or another job) is not this swap', () => {
    for (const share of [null, { jobId: 's000000000099' }]) {
      const s = source(canonical(share));
      expect(swapShareToFile({ source: s, jobId: ID, contentId: VIDEO })).toMatchObject({ swapped: false, reason: 'not-on-share' });
      expect(s.adopt).not.toHaveBeenCalled();
    }
  });

  it('a file already mounted (the job\'s media route) is already-file', () => {
    const s = source(canonical({ jobId: ID }));
    expect(swapShareToFile({ source: s, jobId: ID, contentId: VIDEO, mountedSrc: `https://x.example/api/v1/share/jobs/${ID}/media` })).toMatchObject({ swapped: false, reason: 'already-file' });
  });
});
