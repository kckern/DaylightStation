import { describe, it, expect } from 'vitest';
import { timedIndexes, textRev, timingAnswer, mergeAnchor } from './textTiming.mjs';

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
});
