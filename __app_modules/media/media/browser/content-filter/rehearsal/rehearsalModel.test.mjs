import { describe, it, expect } from 'vitest';
import {
  LEAD_SEC, rehearsalRows, jumpTarget, nextRow, passedOut,
  copyState, flagBlock, rowFlag, shouldShow,
} from './rehearsalModel.mjs';

const fresh = { audit: { fresh: true }, job: null, copyPart: 'a' };

describe('rehearsalModel', () => {
  it('LEAD_SEC is 4', () => { expect(LEAD_SEC).toBe(4); });

  it('rehearsalRows drops acts:false and sorts by in then out', () => {
    const rows = rehearsalRows({ rows: [
      { id: 'c', in: 20, out: 30 },
      { id: 'x', in: 1, out: 2, acts: false },
      { id: 'b', in: 10, out: 15, acts: true },
      { id: 'a', in: 10, out: 12 },
    ] });
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(rehearsalRows({})).toEqual([]);
  });

  it('jumpTarget leads by 4s', () => { expect(jumpTarget({ in: 30 })).toBe(26); });
  it('jumpTarget clamps at 0', () => { expect(jumpTarget({ in: 2.5 })).toBe(0); });

  it('nextRow walks the list', () => {
    const rows = [{ id: 'a' }, { id: 'b' }];
    expect(nextRow(rows, null).id).toBe('a');
    expect(nextRow(rows, 'a').id).toBe('b');
    expect(nextRow(rows, 'b')).toBeNull();
  });

  it('passedOut is true at or after out', () => {
    expect(passedOut({ out: 10 }, 9.9)).toBe(false);
    expect(passedOut({ out: 10 }, 10)).toBe(true);
  });

  it('copyState covers match, mismatch, unconfirmed', () => {
    expect(copyState({ copyPart: 'a' }, { part: 'a' })).toBe('match');
    expect(copyState({ copyPart: 'a' }, { part: 'b' })).toBe('mismatch');
    expect(copyState({ copyPart: 'a' }, { part: null })).toBe('unconfirmed');
    expect(copyState({ copyPart: 'a' }, undefined)).toBe('unconfirmed');
    expect(copyState({ copyPart: null }, { part: 'b' })).toBe('match');
  });

  it('flagBlock reports the first applicable reason', () => {
    expect(flagBlock(fresh, { signedIn: true, copy: 'match' })).toBeNull();
    expect(flagBlock({ ...fresh, audit: { fresh: false } }, { signedIn: false, copy: 'match' }))
      .toBe('The list is being rebuilt');
    expect(flagBlock({ ...fresh, audit: null }, { signedIn: true, copy: 'match' }))
      .toBe('The list is being rebuilt');
    expect(flagBlock({ ...fresh, job: { status: 'queued' } }, { signedIn: false, copy: 'mismatch' }))
      .toBe('A refine is running');
    expect(flagBlock({ ...fresh, job: { status: 'running' } }, { signedIn: true, copy: 'match' }))
      .toBe('A refine is running');
    expect(flagBlock(fresh, { signedIn: false, copy: 'mismatch' }))
      .toBe('This screen is playing a different copy; times may not line up');
    expect(flagBlock(fresh, { signedIn: false, copy: 'match' })).toBe('Sign in to flag');
  });

  it('rowFlag distinguishes tv from workshop redo', () => {
    expect(rowFlag({ verdict: { verdict: 'redo', source: 'rehearsal' } })).toBe('tv');
    expect(rowFlag({ verdict: { verdict: 'redo', source: 'workshop' } })).toBe('redo');
    expect(rowFlag({ verdict: { verdict: 'ok', source: 'rehearsal' } })).toBeNull();
    expect(rowFlag({ verdict: null })).toBeNull();
  });

  it('shouldShow requires on and matching contentId', () => {
    const cur = { contentId: 'plex:42' };
    expect(shouldShow({ currentItem: cur, filter: { on: true, contentId: 'plex:42' } })).toBe(true);
    expect(shouldShow({ currentItem: cur, filter: { on: true, contentId: '42' } })).toBe(true);
    expect(shouldShow({ currentItem: { contentId: '42' }, filter: { on: true, contentId: 'plex:42' } })).toBe(true);
    expect(shouldShow({ currentItem: cur, filter: { on: true, contentId: 'plex:43' } })).toBe(false);
    expect(shouldShow({ currentItem: cur, filter: { on: false, contentId: 'plex:42' } })).toBe(false);
    expect(shouldShow({ currentItem: cur })).toBe(false);
    expect(shouldShow({ filter: { on: true, contentId: 'plex:42' } })).toBe(false);
  });
});
