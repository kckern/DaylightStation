import { describe, it, expect } from 'vitest';
import { timedIndexes, textRev, timingAnswer, mergeAnchor, textEtag } from './textTiming.mjs';

const blocks = [{ t: 'heading', text: 'H' }, { t: 'verse', n: '1', chars: 10 }, { t: 'verse', n: '2', chars: 10 }, { t: 'verse', n: '3', chars: 10 }];

describe('textTiming', () => {
  it('only verses, paragraphs and stanzas are timed', () => {
    expect(timedIndexes(blocks)).toEqual([1, 2, 3]);
  });
  it('rev changes with the text and is stable otherwise', () => {
    expect(textRev(blocks)).toBe(textRev(JSON.parse(JSON.stringify(blocks))));
    expect(textRev(blocks)).not.toBe(textRev([...blocks, { t: 'verse', n: '4', chars: 1 }]));
    expect(textRev(blocks)).toMatch(/^[0-9a-f]{12}$/);
  });
  it('no anchors: estimated, no starts', () => {
    expect(timingAnswer({ blocks, anchors: [], leadInMs: 3500, tailMs: 2000 }))
      .toEqual({ source: 'estimated', leadInMs: 3500, tailMs: 2000 });
  });
  it('anchors: anchored, one start per block, null where unknown', () => {
    expect(timingAnswer({ blocks, anchors: [{ block: 2, positionMs: 9000 }], leadInMs: 0, tailMs: 0 }))
      .toEqual({ source: 'anchored', leadInMs: 0, tailMs: 0, starts: [null, null, 9000, null] });
  });
  it('merge keeps one anchor per block, the newest', () => {
    const r = mergeAnchor([{ block: 2, positionMs: 9000, rev: 'r' }], { block: 2, positionMs: 9500, rev: 'r' }, { blocks, rev: 'r' });
    expect(r).toEqual({ ok: true, anchors: [{ block: 2, positionMs: 9500, rev: 'r' }] });
  });
  it('merge drops anchors from an older text', () => {
    const r = mergeAnchor([{ block: 1, positionMs: 1000, rev: 'old' }], { block: 3, positionMs: 20000, rev: 'r' }, { blocks, rev: 'r' });
    expect(r.anchors).toEqual([{ block: 3, positionMs: 20000, rev: 'r' }]);
  });
  it('refuses an anchor for an older rev, an untimed block, or one out of order', () => {
    const ctx = { blocks, rev: 'r' };
    expect(mergeAnchor([], { block: 1, positionMs: 1, rev: 'old' }, ctx)).toEqual({ ok: false, why: 'rev' });
    expect(mergeAnchor([], { block: 0, positionMs: 1, rev: 'r' }, ctx)).toEqual({ ok: false, why: 'not-timed' });
    expect(mergeAnchor([{ block: 2, positionMs: 9000, rev: 'r' }], { block: 3, positionMs: 8000, rev: 'r' }, ctx)).toEqual({ ok: false, why: 'order' });
    expect(mergeAnchor([], { block: 1, positionMs: -5, rev: 'r' }, ctx)).toEqual({ ok: false, why: 'position' });
  });
  it('refuses a missing anchor or a block index that is not an integer, without throwing', () => {
    const ctx = { blocks, rev: 'r' };
    expect(mergeAnchor([], null, ctx)).toEqual({ ok: false, why: 'not-timed' });
    expect(mergeAnchor([], undefined, ctx)).toEqual({ ok: false, why: 'not-timed' });
    expect(mergeAnchor([], { block: '1', positionMs: 1, rev: 'r' }, ctx)).toEqual({ ok: false, why: 'not-timed' });
    expect(mergeAnchor([], { block: 1.5, positionMs: 1, rev: 'r' }, ctx)).toEqual({ ok: false, why: 'not-timed' });
  });
  it('refuses equal neighbouring positions', () => {
    expect(mergeAnchor([{ block: 1, positionMs: 5000, rev: 'r' }], { block: 2, positionMs: 5000, rev: 'r' }, { blocks, rev: 'r' }))
      .toEqual({ ok: false, why: 'order' });
  });
  it('accepts positionMs 0', () => {
    expect(mergeAnchor([], { block: 1, positionMs: 0, rev: 'r' }, { blocks, rev: 'r' }))
      .toEqual({ ok: true, anchors: [{ block: 1, positionMs: 0, rev: 'r' }] });
  });
  it('refuses a replacement that breaks order with a neighbour and leaves the existing set unchanged', () => {
    const existing = [{ block: 1, positionMs: 1000, rev: 'r' }, { block: 2, positionMs: 5000, rev: 'r' }, { block: 3, positionMs: 9000, rev: 'r' }];
    const copy = JSON.parse(JSON.stringify(existing));
    expect(mergeAnchor(existing, { block: 2, positionMs: 9500, rev: 'r' }, { blocks, rev: 'r' })).toEqual({ ok: false, why: 'order' });
    expect(existing).toEqual(copy);
  });
  it('returns anchors sorted by block', () => {
    const r = mergeAnchor([{ block: 3, positionMs: 9000, rev: 'r' }], { block: 1, positionMs: 1000, rev: 'r' }, { blocks, rev: 'r' });
    expect(r.anchors.map(a => a.block)).toEqual([1, 3]);
  });
  it('rounds and clamps lead-in and tail; non-finite values become 0', () => {
    expect(timingAnswer({ blocks, anchors: [], leadInMs: 1234.6, tailMs: -50 })).toEqual({ source: 'estimated', leadInMs: 1235, tailMs: 0 });
    expect(timingAnswer({ blocks, anchors: [], leadInMs: NaN, tailMs: Infinity })).toEqual({ source: 'estimated', leadInMs: 0, tailMs: 0 });
    expect(timingAnswer({ blocks, anchors: [], leadInMs: undefined, tailMs: null })).toEqual({ source: 'estimated', leadInMs: 0, tailMs: 0 });
  });
  it('starts are written only for timed blocks; a stored anchor naming a heading stays null', () => {
    expect(timingAnswer({ blocks, anchors: [{ block: 0, positionMs: 100 }, { block: 3, positionMs: 20000 }] }).starts)
      .toEqual([null, null, null, 20000]);
  });
});

describe('textEtag', () => {
  it('changes with the timing as well as the text', () => {
    const est = timingAnswer({ blocks, anchors: [] });
    const anc = timingAnswer({ blocks, anchors: [{ block: 1, positionMs: 4000 }] });
    expect(textEtag('abc', est)).toMatch(/^[0-9a-f]{16}$/);
    expect(textEtag('abc', est)).toBe(textEtag('abc', { ...est }));
    expect(textEtag('abc', est)).not.toBe(textEtag('abc', anc));
    expect(textEtag('abc', est)).not.toBe(textEtag('abd', est));
  });
});
