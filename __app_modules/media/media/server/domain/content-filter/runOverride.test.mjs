import { describe, expect, it } from 'vitest';
import { mergeRunOverride } from './runOverride.mjs';
import { mergeRefine } from './refine/refineOutput.mjs';
import { snapTargets } from '../../../cli/contentfilter/snapTargets.mjs';

const hand = (id, extra = {}) => ({ id, source: 'household', kind: 'speech', category: 'language/profanity', label: 'damn', in: 10, out: 10.6, precision: 'ms', effect: 'mute', ...extra });
const srt = { id: 'srt-1', source: 'srt', category: 'language/profanity/damn', label: 'damn', in: 40, out: 40.5, effect: 'mute' };

describe('mergeRunOverride: a run finishing never loses what was added meanwhile', () => {
  // The worker's override is the one it took at claim time.
  const worker = { contentId: 'plex:1', sync: { offsetSec: 2 }, addCues: [hand('hand-old'), srt], cueOverrides: { va1: { in: 1, out: 2, refine: { v: 1 } }, 'hand-old': { effect: 'bleep' } }, review: { 'cue:va1': { verdict: 'approve' } } };

  it('keeps a hand part added after the claim', () => {
    const current = { ...worker, addCues: [hand('hand-old'), srt, hand('hand-new')], review: {} };
    const out = mergeRunOverride(worker, current);
    expect(out.addCues.map((c) => c.id).sort()).toEqual(['hand-new', 'hand-old', 'srt-1']);
    expect(out.cueOverrides.va1.refine).toEqual({ v: 1 });
    expect(out.sync).toEqual({ offsetSec: 2 });
  });
  it('a hand part removed after the claim stays removed', () => {
    const current = { ...worker, addCues: [srt], cueOverrides: { va1: worker.cueOverrides.va1 } };
    const out = mergeRunOverride(worker, current);
    expect(out.addCues.map((c) => c.id)).toEqual(['srt-1']);
    expect(out.cueOverrides['hand-old']).toBeUndefined();
  });
  it('a ruling on a hand part and an edit to it made during the run survive', () => {
    const current = { ...worker, addCues: [hand('hand-old', { in: 11, out: 11.4 }), srt], cueOverrides: { ...worker.cueOverrides, 'hand-old': { effect: 'skip' } } };
    const out = mergeRunOverride(worker, current);
    expect(out.cueOverrides['hand-old']).toEqual({ effect: 'skip' });
    expect(out.addCues.find((c) => c.id === 'hand-old')).toMatchObject({ in: 11, out: 11.4 });
  });
  it('keeps the current review marks and sign-off', () => {
    const current = { ...worker, review: { 'cue:hand-old': { verdict: 'approve' } }, certification: { parent: { by: 'a', at: 't' } } };
    const out = mergeRunOverride(worker, current);
    expect(out.review).toEqual({ 'cue:hand-old': { verdict: 'approve' } });
    expect(out.certification).toEqual({ parent: { by: 'a', at: 't' } });
  });
  it('with no current file, the worker override stands (without its stale marks)', () => {
    const out = mergeRunOverride(worker, null);
    expect(out.review).toBeUndefined();
    expect(out.addCues).toHaveLength(2);
  });
});

describe('snap and refine never touch hand parts', () => {
  it('snapTargets skips a household mute and keeps an srt one', () => {
    const t = snapTargets({ edl: { cues: [] }, override: { addCues: [hand('hand-a'), srt] }, stemsFor: () => ['damn'] });
    expect(t.map((x) => x.id)).toEqual(['srt-1']);
  });
  it('snapTargets maps EDL mutes through the sync', () => {
    const t = snapTargets({ edl: { cues: [{ id: 'v', type: 'mute', category: 'language/profanity/damn', in: 10 }] }, override: { sync: { offsetSec: 2, scale: 1 } }, stemsFor: () => ['damn'] });
    expect(t).toEqual([{ kind: 'edl', id: 'v', sec: 12, stems: ['damn'] }]);
  });
  it('mergeRefine keeps addCues untouched', () => {
    const override = { addCues: [hand('hand-a')], cueOverrides: {} };
    const { override: merged } = mergeRefine(override, [{ id: 'va1', status: 'refined', in: 1, out: 2, precision: 'ms' }], { part: '1', at: 't' });
    expect(merged.addCues).toEqual([hand('hand-a')]);
  });
});
