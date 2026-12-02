import { describe, expect, it } from 'vitest';
import { foldProgress, parseRefineLine } from './refineProgress.mjs';

describe('parseRefineLine', () => {
  it('reads the phases refine announces', () => {
    expect(parseRefineLine('Transcribing (word timestamps)… this runs once per part.')).toEqual({ phase: 'transcribe' });
    expect(parseRefineLine('Sync: local = va x 0.999988 + 1.105 s (70/74 word pairs, median residual 1.483 s)')).toEqual({ phase: 'sync' });
  });
  it('reads a measured cue', () => {
    expect(parseRefineLine('  [3/220] va4929911 visual unknown edge-all-unsure')).toEqual({
      phase: 'measure', done: 3, total: 220, cue: 'va4929911', kind: 'visual', status: 'unknown', detail: 'edge-all-unsure',
    });
    expect(parseRefineLine('  [4/6] va4930062 visual refined 396.897–400.609')).toMatchObject({ status: 'refined', detail: '396.897–400.609' });
  });
  it('reads "Read done/total stretches" as the subtitles read phase with counts', () => {
    expect(parseRefineLine('Read 3/12 stretches')).toEqual({ phase: 'read', done: 3, total: 12 });
  });
  it('ignores everything else', () => {
    for (const l of ['220 cues in 400 s: 5 refined', '', '✓ refined EDL (95 refined', '{"event":"content-filter.source.chosen"}']) expect(parseRefineLine(l)).toBeNull();
  });
});

describe('foldProgress', () => {
  it('keeps the phase, counts, the first measure time and the newest 8 outcomes first', () => {
    let p = foldProgress(null, parseRefineLine('Sync: x'), '2026-11-12T10:00:00.000Z');
    expect(p).toMatchObject({ phase: 'sync', done: 0, total: null, firstAt: null, recent: [] });
    for (let i = 1; i <= 10; i++) p = foldProgress(p, parseRefineLine(`  [${i}/220] va${i} visual unknown x`), `2026-11-12T10:0${i % 10}:00.000Z`);
    expect(p).toMatchObject({ phase: 'measure', done: 10, total: 220, firstAt: '2026-11-12T10:01:00.000Z' });
    expect(p.recent).toHaveLength(8);
    expect(p.recent[0]).toEqual({ cue: 'va10', kind: 'visual', status: 'unknown', detail: 'x' });
  });
  it('a null line changes nothing', () => {
    const p = foldProgress(null, parseRefineLine('Sync: x'), 'a');
    expect(foldProgress(p, null, 'b')).toBe(p);
  });
});

describe('refine progress: the film copy steps (2026-11-22)', () => {
  it('waiting for and making the film copy are phases of their own', () => {
    expect(parseRefineLine('Waiting for the film copy (another run is making it)')).toEqual({ phase: 'copy-wait' });
    expect(parseRefineLine('Waiting for the film copy')).toEqual({ phase: 'copy-wait' });
    expect(parseRefineLine('Making the film copy')).toEqual({ phase: 'copy' });
  });
});

describe('refine progress: transcription (2026-11-23)', () => {
  it('reads "Transcribed done/total s" as the transcribe phase with counts', () => {
    expect(parseRefineLine('Transcribed 1234/5945 s')).toEqual({ phase: 'transcribe', done: 1234, total: 5945 });
  });
  it('foldProgress keeps done/total for the transcribe phase', () => {
    let p = foldProgress(null, parseRefineLine('Transcribing (word timestamps)… x'), 'a');
    p = foldProgress(p, parseRefineLine('Transcribed 60/5945 s'), 'b');
    expect(p).toMatchObject({ phase: 'transcribe', done: 60, total: 5945, at: 'b' });
  });
});
