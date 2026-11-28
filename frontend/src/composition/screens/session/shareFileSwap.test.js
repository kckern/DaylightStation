import { describe, it, expect, vi } from 'vitest';
import { swapShareToFile } from './shareFileSwap.js';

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
