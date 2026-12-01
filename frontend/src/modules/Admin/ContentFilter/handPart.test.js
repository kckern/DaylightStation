import { describe, it, expect } from 'vitest';
import { draftAt, withWhat, checkDraft, toPart, handlingFor, categoriesFor, whatOfRow, previewCue, withHandEdits, provisionalRow } from './handPart.js';

describe('provisionalRow: the row the next audit will list for a saved part', () => {
  it('is the marked span, hand, approved, built by the player resolver', () => {
    const part = { id: 'hand-a', source: 'household', kind: 'speech', category: 'language/profanity', label: 'damn', in: 50, out: 50.6, precision: 'ms', effect: 'mute', by: 'admin' };
    expect(provisionalRow(part)).toMatchObject({ id: 'cue:hand-a', peekId: 'hand-a', hand: true, handFixed: true, acts: true, timing: 'refined', in: 50, out: 50.6,
      core: [50, 50.6], members: ['hand-a'], effect: 'mute', modality: 'said', verdict: { verdict: 'approve' } });
    expect(provisionalRow(null)).toBeNull();
  });
});

describe('withHandEdits: the page holds its own adds and removes until the audit lists them', () => {
  const data = { rows: [{ id: 'cue:a' }, { id: 'cue:hand-old' }], total: 2 };
  it('adds a saved row the audit has not listed, once', () => {
    expect(withHandEdits(data, [{ id: 'cue:hand-new' }], []).rows.map((r) => r.id)).toEqual(['cue:a', 'cue:hand-old', 'cue:hand-new']);
    expect(withHandEdits(data, [{ id: 'cue:a', label: 'held' }], []).rows).toEqual(data.rows);
  });
  it('hides a removed part the audit still lists; no edits returns the same object', () => {
    expect(withHandEdits(data, [], ['cue:hand-old']).rows.map((r) => r.id)).toEqual(['cue:a']);
    expect(withHandEdits(data, [], [])).toBe(data);
    expect(withHandEdits(null, [{ id: 'x' }], [])).toBeNull();
  });
});

describe('a hand part draft', () => {
  it('opens at the playhead with the length and handling of what it is (ruling 3)', () => {
    expect(draftAt(100, 'word')).toMatchObject({ kind: 'speech', effect: 'mute', span: [99.9, 100.5] });
    expect(draftAt(100, 'screen')).toMatchObject({ kind: 'visual', effect: 'blur', span: [100, 103] });
    expect(draftAt(100, 'sound')).toMatchObject({ kind: 'sound', effect: 'mute', span: [100, 101] });
    expect(draftAt(100, 'scene')).toMatchObject({ kind: 'visual', effect: 'skip', span: [100, 110] });
    expect(draftAt(0.05, 'word').span).toEqual([0, 0.6]);
  });

  it('changing what it is resizes an untouched span and resets the handling', () => {
    const d = withWhat(draftAt(100, 'word'), 'scene');
    expect(d).toMatchObject({ what: 'scene', kind: 'visual', effect: 'skip', span: [100, 110] });
    const touched = withWhat({ ...draftAt(100, 'word'), span: [99, 99.4], touched: true }, 'sound');
    expect(touched.span).toEqual([99, 99.4]);
  });

  it('keeps a category offered for the new kind and drops one that is not', () => {
    expect(withWhat({ ...draftAt(1, 'screen'), category: 'kissing/kissing_normal' }, 'sound').category).toBe('kissing/kissing_normal');
    expect(withWhat({ ...draftAt(1, 'word'), category: 'language/profanity' }, 'screen').category).toBe('');
  });

  it('refuses a save in plain words', () => {
    const d = draftAt(100, 'word');
    expect(checkDraft(d)).toBe('Choose a category for this part.');
    expect(checkDraft({ ...d, category: 'language/profanity', label: ' ' })).toBe('Say what this part is (a word or a few words).');
    expect(checkDraft({ ...d, category: 'language/profanity', label: 'damn', span: [1, 1.03] })).toBe('A part must be at least 0.05 seconds long.');
    expect(checkDraft({ ...d, category: 'language/profanity', label: 'damn' })).toBeNull();
  });

  it('offers language for words and the rest for anything else; handling fits the channel', () => {
    expect(categoriesFor('word')[0].items.every((i) => i.value.startsWith('language/'))).toBe(true);
    expect(categoriesFor('screen').flatMap((g) => g.items).some((i) => i.value.startsWith('language/'))).toBe(false);
    expect(handlingFor('word').map((o) => o.value)).toEqual(['mute', 'bleep', 'skip']);
    expect(handlingFor('screen').map((o) => o.value)).toEqual(['blur', 'full-blur', 'blackout', 'skip']);
  });

  it('saves and previews as the server stores it', () => {
    const d = { ...draftAt(100, 'word'), category: 'language/profanity', label: ' damn ' };
    expect(toPart(d)).toEqual({ kind: 'speech', category: 'language/profanity', label: 'damn', in: 99.9, out: 100.5, effect: 'mute' });
    expect(previewCue(d)).toMatchObject({ id: 'hand-draft', source: 'household', precision: 'ms', in: 99.9 });
    expect(whatOfRow({ modality: 'shown', effect: 'skip' })).toBe('scene');
    expect(whatOfRow({ modality: 'said' })).toBe('word');
  });
});

describe('draftSpan and overlapsOf: a new part marked with I and O', () => {
  it('orders the two marks, rounds to ms and counts as touched', async () => {
    const { draftSpan } = await import('./handPart.js');
    expect(draftSpan(62.40001, 60)).toMatchObject({ what: 'word', kind: 'speech', effect: 'mute', span: [60, 62.4], touched: true, label: '', category: '' });
    expect(draftSpan(5, 9, 'screen')).toMatchObject({ what: 'screen', effect: 'blur', span: [5, 9], touched: true });
  });
  it('lists the rows whose span intersects, not ones that only touch', async () => {
    const { overlapsOf } = await import('./handPart.js');
    const rows = [{ id: 'a', in: 10, out: 12 }, { id: 'b', in: 12, out: 13 }, { id: 'c', in: 11.5, out: 20 }, { id: 'd', in: 1, out: 2 }];
    expect(overlapsOf([11, 12], rows).map((r) => r.id)).toEqual(['a', 'c']);
    expect(overlapsOf([30, 31], rows)).toEqual([]);
  });
  it('with a channel, counts only rows on that channel (audio with audio, picture with picture)', async () => {
    const { overlapsOf, channelOf } = await import('./handPart.js');
    const rows = [{ id: 'w', in: 10, out: 12, modality: 'said' }, { id: 's', in: 10, out: 12, modality: 'heard' }, { id: 'p', in: 9, out: 20, modality: 'shown' }];
    expect(overlapsOf([11, 12], rows, 'audio').map((r) => r.id)).toEqual(['w', 's']);
    expect(overlapsOf([11, 12], rows, 'picture').map((r) => r.id)).toEqual(['p']);
    expect(channelOf({ kind: 'speech' })).toBe('audio');
    expect(channelOf({ kind: 'visual' })).toBe('picture');
    expect(channelOf({ kind: 'sound' })).toBe('audio');
    expect(channelOf({ modality: 'shown' })).toBe('picture');
    expect(channelOf({})).toBeNull();
  });
});
