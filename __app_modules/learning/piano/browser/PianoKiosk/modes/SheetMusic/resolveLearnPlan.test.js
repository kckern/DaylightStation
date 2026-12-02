import { describe, expect, it } from 'vitest';
import { SHEET_MUSIC_DEFAULTS } from './sheetMusicConfig.js';
import { learnUserLayer, resolveLearnPlan } from './resolveLearnPlan.js';

const score = (count = 8, extra = {}) => {
  const measures = Array.from({ length: count }, (_, index) => ({
    index,
    number: index === 0 ? 'P' : String(index + 1),
    firstStep: index,
    lastStep: index,
  }));
  const steps = measures.map(({ index }) => ({ notes: [
    { midi: 60 + index, staff: 0 }, { midi: 48 + index, staff: 1 },
  ] }));
  return { id: 'piece', measures, steps, sections: [], tempoMap: [{ onsetQuarter: 0, bpm: 100 }, { onsetQuarter: 8, bpm: 120 }], ...extra };
};

const resolve = (over = {}) => resolveLearnPlan({ defaults: SHEET_MUSIC_DEFAULTS.learn, score: score(), ...over });

describe('resolveLearnPlan', () => {
  it('distinguishes explicit teaching ladders from default repetition quotas for coaching', () => {
    expect(resolve().authoredLadder).toBe(false);
    const custom = resolve({ piece: { ladder: [{ id: 'one', label: 'One', parts: ['rh'], mode: 'free', sets: 1, reps: 4 }] } });
    expect(custom.authoredLadder).toBe(true);
  });
  it('deep-merges layers in defaults → category → piece → user → user-piece order', () => {
    const plan = resolve({
      category: { passages: { targetMeasures: 3 }, navigation: { sequential: true }, tempo: { fallbackBpm: 70 }, feedback: { successReturnMs: 1200 } },
      piece: { passages: { maxMeasures: 6 }, navigation: { sequential: false } },
      user: { passages: { minMeasures: 2 }, tempo: { fallbackBpm: 75 } },
      userPiece: { passages: { targetMeasures: 5 }, tempo: { fallbackBpm: 80 } },
    });
    expect(plan.navigation.sequential).toBe(false);
    expect(plan.settings.passages).toEqual({ targetMeasures: 5, minMeasures: 2, maxMeasures: 6 });
    expect(plan.settings.tempo.fallbackBpm).toBe(80);
    expect(plan.settings.feedback.successReturnMs).toBe(1200);
  });

  it('defaults segment navigation to open and labels generated segments by number before bars', () => {
    const plan = resolve();
    expect(plan.navigation).toEqual({ sequential: false });
    expect(plan.segments[0]).toMatchObject({ id: 'm0-3', number: 1, label: 'Segment 1', barLabel: 'Bars P–4' });
    expect(plan.segments[1]).toMatchObject({ number: 2, label: 'Segment 2', barLabel: 'Bars 5–8' });
  });

  it('prefers valid authored boundaries and preserves stable ids through a name change', () => {
    const piece = { segments: [
      { id: 'opening', start: 0, end: 2, name: 'Opening' },
      { id: 'answer', start: 3, end: 7, name: 'Answer' },
    ] };
    const first = resolve({ piece });
    const renamed = resolve({ piece: { segments: [{ ...piece.segments[0], name: 'First idea' }, piece.segments[1]] } });
    expect(first.segments.map(({ id, label, name, barLabel }) => ({ id, label, name, barLabel }))).toEqual([
      { id: 'opening', label: 'Segment 1', name: 'Opening', barLabel: 'Bars P–3' },
      { id: 'answer', label: 'Segment 2', name: 'Answer', barLabel: 'Bars 4–8' },
    ]);
    expect(renamed.revision).toBe(first.revision);
  });

  it('falls back atomically to generated segments when authored enrichment is invalid', () => {
    const plan = resolve({ piece: { segments: [{ id: 'bad', start: 4, end: 99 }] } });
    expect(plan.configFallback).toBe(true);
    expect(plan.segments.map((segment) => segment.id)).toEqual(['m0-3', 'm4-7']);
  });

  it('omits hand-specific rungs for a single-staff score but retains together/mastery work', () => {
    const oneStaff = score(4);
    oneStaff.steps = oneStaff.steps.map((step) => ({ notes: step.notes.filter((note) => note.staff === 0) }));
    const plan = resolveLearnPlan({ defaults: SHEET_MUSIC_DEFAULTS.learn, score: oneStaff });
    expect(plan.segments[0].ladder.map((rung) => rung.id)).not.toContain('right');
    expect(plan.segments[0].ladder.map((rung) => rung.id)).not.toContain('left');
    expect(plan.segments[0].ladder.map((rung) => rung.id)).toContain('mastery');
  });

  it('uses the complete MusicXML tempo map and forces mastery and Test Out to 100%', () => {
    const plan = resolve({
      piece: {
        ladder: [
          { id: 'slow', label: 'Slow', parts: ['rh', 'lh'], scope: 'all-parts', mode: 'cued', sets: 1, reps: 2, tempoPercent: 60 },
          { id: 'mastery', label: 'Mastery', parts: ['rh', 'lh'], scope: 'all-parts', mode: 'cued', sets: 1, reps: 1, tempoPercent: 75, mastery: true },
        ],
        testOut: { tempoPercent: 40, reps: 2 },
      },
    });
    expect(plan.tempoMap).toEqual([{ onsetQuarter: 0, bpm: 100 }, { onsetQuarter: 8, bpm: 120 }]);
    expect(plan.tempoSource).toBe('musicxml');
    expect(plan.ladder.map(({ id, tempoPercent }) => [id, tempoPercent])).toEqual([['slow', 60], ['mastery', 100]]);
    expect(plan.testOut).toMatchObject({ tempoPercent: 100, reps: 2, mastery: true });
  });

  it('uses and identifies a configurable inferred tempo only when MusicXML has none', () => {
    const noTempo = score(4, { tempoMap: [], tempo: null });
    const plan = resolveLearnPlan({ defaults: SHEET_MUSIC_DEFAULTS.learn, category: { tempo: { fallbackBpm: 72 } }, score: noTempo });
    expect(plan.tempoMap).toEqual([{ onsetQuarter: 0, bpm: 72 }]);
    expect(plan.tempoSource).toBe('inferred');
  });

  it('changes revision for boundaries or ladder meaning, not names or prototype keys', () => {
    const base = resolve({ piece: { segments: [{ id: 'a', start: 0, end: 7, name: 'A' }] } });
    const renamed = resolve({ piece: { segments: [{ id: 'a', start: 0, end: 7, name: 'Renamed', __proto__: { sequential: true } }] } });
    const moved = resolve({ piece: { segments: [{ id: 'a', start: 0, end: 6, name: 'A' }] } });
    const changedRung = resolve({ piece: { segments: [{ id: 'a', start: 0, end: 7 }], ladder: [{ id: 'x', label: 'X', parts: ['rh', 'lh'], scope: 'all-parts', mode: 'free', sets: 1, reps: 1 }] } });
    const changedTestOut = resolve({ piece: { segments: [{ id: 'a', start: 0, end: 7 }], testOut: { reps: 4 } } });
    const changedTempo = resolveLearnPlan({ defaults: SHEET_MUSIC_DEFAULTS.learn, piece: { segments: [{ id: 'a', start: 0, end: 7 }] }, score: score(8, { tempoMap: [{ onsetQuarter: 0, bpm: 144 }] }) });
    expect(renamed.revision).toBe(base.revision);
    expect(renamed.segments[0].fingerprint).toBe(base.segments[0].fingerprint);
    expect(moved.revision).not.toBe(base.revision);
    expect(moved.segments[0].fingerprint).not.toBe(base.segments[0].fingerprint);
    expect(changedRung.revision).not.toBe(base.revision);
    expect(changedRung.segments[0].fingerprint).not.toBe(base.segments[0].fingerprint);
    expect(changedTestOut.segments[0].fingerprint).not.toBe(base.segments[0].fingerprint);
    expect(changedTempo.segments[0].fingerprint).not.toBe(base.segments[0].fingerprint);
    expect({}.sequential).toBeUndefined();
  });
});

describe('freshness policy', () => {
  it('is household-only: a category or piece layer never moves the rollout day', () => {
    expect(resolveLearnPlan({ score: score() }).freshness).toEqual({ rolloutDay: '2026-12-08' });
    const plan = resolveLearnPlan({ score: score(), defaults: { freshness: { rolloutDay: '2026-12-20' } },
      category: { freshness: { rolloutDay: '2027-01-01' } }, piece: { freshness: { rolloutDay: '2027-02-01' } } });
    expect(plan.freshness).toEqual({ rolloutDay: '2026-12-20' });
  });
});

describe('skipping policy', () => {
  it('reads the household policy only, so a category or piece layer cannot open steps the server refuses', () => {
    expect(resolveLearnPlan({ score: score() }).skipping).toEqual({ default: 'open-to-silver', learners: {}, pieces: {} });
    const plan = resolveLearnPlan({ score: score(), defaults: { skipping: { default: 'strict', learners: { a: 'open', b: 'wide' } } },
      category: { skipping: { default: 'open' } }, piece: { skipping: { default: 'open' } } });
    expect(plan.skipping).toEqual({ default: 'strict', learners: { a: 'open' }, pieces: {} });
  });
});

describe('certification policy', () => {
  it('resolves through the configuration layers without changing the plan revision', () => {
    const base = resolveLearnPlan({ score: score() });
    expect(base.certification.silver).toEqual({ stepPasses: 1, stallSeconds: 30,
      passage: { cleanliness: 1, checkPasses: 2, allowance: { after: 5, cleanliness: 0.95 } },
      pair: { cleanliness: 1, checkPasses: 1, allowance: { after: 5, cleanliness: 0.95 } }, wide: { cleanliness: 0.9, checkPasses: 1, allowance: null } });
    // Nested per-unit overrides merge over the defaults; an old flat `cleanliness` still reaches `wide` after the merge.
    const tuned = resolveLearnPlan({ score: score(),
      category: { certification: { silver: { stepPasses: 2, passage: { checkPasses: 3 } } } }, piece: { certification: { silver: { cleanliness: 0.85 } } } });
    expect(tuned.certification.silver).toMatchObject({ stepPasses: 2, passage: { checkPasses: 3, cleanliness: 1 }, wide: { cleanliness: 0.85, checkPasses: 1 } });
    expect(tuned.revision).toBe(base.revision);
  });
});

describe('Gold ladder speeds', () => {
  it('defaults to 50, 70, 85, 100 with a 60 bpm floor, and a piece overrides the household', () => {
    const base = resolveLearnPlan({ score: score() });
    expect(base.goldLadder).toEqual({ tempos: [50, 70, 85, 100], minBpm: 60 });
    const tuned = resolveLearnPlan({ score: score(), defaults: { ...SHEET_MUSIC_DEFAULTS.learn, goldTempos: [40, 60, 80, 100], minBpm: 50 },
      piece: { goldTempos: [60, 80, 100] } });
    expect(tuned.goldLadder).toEqual({ tempos: [60, 80, 100], minBpm: 50 });
    // Changing the speeds never changes the plan revision (earned progress is kept by the coach).
    expect(tuned.revision).toBe(base.revision);
  });
  it('drops an invalid ladder for the default', () => {
    for (const goldTempos of [[80, 60, 100], [50, 70], [0, 100], 'quick']) {
      expect(resolveLearnPlan({ score: score(), piece: { goldTempos, minBpm: -4 } }).goldLadder).toEqual({ tempos: [50, 70, 85, 100], minBpm: 60 });
    }
  });
});

describe('score-file layer (admin-approved Learn file)', () => {
  const SCORE_4_BARS = score(4);
  it('uses score-file segments when no config piece layer exists', () => {
    const plan = resolveLearnPlan({ scoreFile: { segments: [{ id: 'a', start: 0, end: 1 }, { id: 'b', start: 2, end: 3 }] }, score: SCORE_4_BARS });
    expect(plan.segments.map((s) => s.id)).toEqual(['a', 'b']);
  });
  it('lets a config piece layer override score-file segments', () => {
    const plan = resolveLearnPlan({ scoreFile: { segments: [{ id: 'a', start: 0, end: 3 }] }, piece: { segments: [{ id: 'p', start: 0, end: 1 }] }, score: SCORE_4_BARS });
    expect(plan.segments.map((s) => s.id)).toEqual(['p']);
  });
  it('replaces a longer score-file segment list wholesale rather than merging by index', () => {
    const plan = resolveLearnPlan({
      scoreFile: { segments: [{ id: 'a', start: 0, end: 0, name: 'Intro' }, { id: 'b', start: 1, end: 2 }, { id: 'c', start: 3, end: 3 }] },
      piece: { segments: [{ id: 'p', start: 0, end: 1 }] },
      score: SCORE_4_BARS,
    });
    expect(plan.segments).toHaveLength(1);
    expect(plan.segments[0]).toMatchObject({ id: 'p', inMeasure: 0, outMeasure: 1, name: null });
  });
  it('treats a score-file ladder as authored', () => {
    const plan = resolveLearnPlan({ scoreFile: { ladder: [{ id: 'one', label: 'One', parts: ['rh'], mode: 'free', sets: 1, reps: 4 }] }, score: SCORE_4_BARS });
    expect(plan.authoredLadder).toBe(true);
  });
  it('leaves the plan unchanged when the score file is absent', () => {
    expect(resolveLearnPlan({ scoreFile: undefined, score: SCORE_4_BARS }).revision)
      .toBe(resolveLearnPlan({ score: SCORE_4_BARS }).revision);
  });
});

describe('a pickup is named, never "bar 0"', () => {
  it('barRangeLabel names a pickup', async () => {
    const { barRangeLabel } = await import('./resolveLearnPlan.js');
    expect(barRangeLabel('0', '4')).toBe('Pickup + bars 1–4');
    expect(barRangeLabel('1', '4')).toBe('Bars 1–4');
    expect(barRangeLabel('0', '0')).toBe('Pickup');
    expect(barRangeLabel('0', '1')).toBe('Pickup + bar 1');
    expect(barRangeLabel('5', '5')).toBe('Bar 5');
  });
});

describe('Freshness policy', () => {
  it('defaults the rollout day, takes the household value, and never changes the plan revision', () => {
    const base = resolveLearnPlan({ score: score() });
    expect(base.freshness).toEqual({ rolloutDay: '2026-12-08' });
    const tuned = resolveLearnPlan({ score: score(), defaults: { ...SHEET_MUSIC_DEFAULTS.learn, freshness: { rolloutDay: '2027-01-04' } } });
    expect(tuned.freshness).toEqual({ rolloutDay: '2027-01-04' });
    expect(tuned.revision).toBe(base.revision);
    expect(resolveLearnPlan({ score: score(), defaults: { ...SHEET_MUSIC_DEFAULTS.learn, freshness: { rolloutDay: 'soon' } } }).freshness).toEqual({ rolloutDay: '2026-12-08' });
  });
});

describe('the learner layer (Stage 6, Task 19)', () => {
  it('a learner\'s sheetmusic.learners entry sets certification.testOutFirst over the household and the piece', () => {
    const defaults = { ...SHEET_MUSIC_DEFAULTS.learn, certification: { testOutFirst: true } };
    const piece = { certification: { testOutFirst: true } };
    const learners = { learner1: { testOutFirst: false } };
    expect(resolveLearnPlan({ defaults, piece, score: score(), user: learnUserLayer({ learners, userId: 'learner1' }) }).certification.testOutFirst).toBe(false);
    // Another learner, or none: the household (and piece) value stands.
    expect(resolveLearnPlan({ defaults, piece, score: score(), user: learnUserLayer({ learners, userId: 'learner2' }) }).certification.testOutFirst).toBe(true);
    // The old per-user layer still merges under the learner's own entry.
    expect(learnUserLayer({ user: { passages: { maxBars: 2 } }, learners, userId: 'learner1' })).toEqual({ passages: { maxBars: 2 }, certification: { testOutFirst: false } });
    expect(learnUserLayer({ user: undefined, learners, userId: 'nobody' })).toBeUndefined();
  });
});
