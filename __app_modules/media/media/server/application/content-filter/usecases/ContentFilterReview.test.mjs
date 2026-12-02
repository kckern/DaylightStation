import { describe, it, expect, vi } from 'vitest';
import { REVIEW_ROWS_VERSION } from '../../../domain/content-filter/reviewRowsVersion.mjs';
import { ContentFilterReview, ReviewError, railCounts } from './ContentFilterReview.mjs';
import { resolveEffectiveCues } from '../../../../browser/content-filter/contentFilter.js';
import { reviewRows } from '../../../../cli/contentfilter/reviewRows.mjs';

const ref = { workId: 1, tagSetId: 2 };
const base = () => ({
  raw: { title: 'Film', sourceRef: ref, cues: [] },
  refined: { timebase: { clock: 'vidangel' }, certification: { level: 'machine', machine: { at: 'x' } },
    cues: [{ id: 'va1', type: 'mute', category: 'language/x', label: 'damn', in: 100.2, out: 100.6, precision: 'ms' },
      { id: 'va2', type: 'skip', category: 'violence/x', in: 200, out: 202, precision: 'frame' }],
    scenes: [{ id: 'sc1', in: 300, out: 360 }] },
  override: { sync: { scale: 1, offsetSec: 10 } },
});
const rowsOf = () => [{ id: 'cue:va1', in: 110.2, out: 110.6 }, { id: 'cue:va2', in: 210, out: 212 }];
const setup = ({ audit = { ok: true, digest: 'D', rowsVersion: REVIEW_ROWS_VERSION, rows: rowsOf() }, digest = 'D', state = base(), auditing = false, profile = {}, runs = [], repoPatch = {} } = {}) => {
  const repo = {
    getEdl: async () => state.raw, getRefinedEdl: async () => state.refined,
    saveRefinedEdl: async (_r, e) => { state.refined = e; },
    getOverride: async () => state.override, saveOverride: async (_rk, o) => { state.override = o; },
    getProfile: async () => profile,
    appendReviewHistory: async (_rk, e) => { state.history = [...(state.history || []), e]; },
    readReviewHistory: async () => state.history || [],
    ...repoPatch,
  };
  const jobs = { record: async () => ({ runs, audit }), isAuditing: () => auditing };
  const review = new ContentFilterReview({ contentFilterRepository: repo, jobs, digestOf: async () => digest,
    logger: { info() {}, warn() {} }, clock: () => new Date('2026-11-08T00:00:00Z') });
  return { review, state };
};

describe('ContentFilterReview row version', () => {
  it('an audit stored before rows carried `hand` (version 5) is out of date', async () => {
    const r = await setup({ audit: { ok: true, digest: 'D', rowsVersion: 5, rows: rowsOf() } }).review.get({ ratingKey: '9' });
    expect(r.audit.fresh).toBe(false);
    expect(REVIEW_ROWS_VERSION).toBe(8);
  });
});

describe('ContentFilterReview maxHideSec', () => {
  it.each([
    ['the profile\'s full-blur limit', { treatments: { 'full-blur': { maxSec: 20 } } }, 20],
    ['the default when the profile sets none', {}, 5],
    ['null when conversion is off', { treatments: { 'full-blur': { maxSec: null } } }, null],
  ])('the review carries %s', async (_n, profile, want) => {
    const { review } = setup({ profile });
    expect((await review.get({ ratingKey: '9' })).maxHideSec).toBe(want);
  });
});

describe('ContentFilterReview nudges', () => {
  it('stores a cue nudge as integer ms on the VidAngel clock', async () => {
    const { review, state } = setup();
    await review.nudgeCue({ ratingKey: '9', cueId: 'va1', nudge: { in: 110.1, out: 110.7 } });
    expect(state.override.cueOverrides.va1).toEqual({ startMs: 100100, endMs: 100700 });
  });
  it.each([
    ['moves more than 30 s', { in: 60, out: 110.7 }],
    ['has in >= out', { in: 110.7, out: 110.7 }],
    ['is outside the sync', { in: 5, out: 110.7 }],
  ])('refuses a nudge that %s', async (_n, nudge) => {
    const { review } = setup();
    const s = { ...base() }; s.override = { sync: { scale: 1, offsetSec: 10, segments: [{ fromVa: 50, scale: 1, offsetSec: 10 }] } };
    await expect(setup({ state: s }).review.nudgeCue({ ratingKey: '9', cueId: 'va1', nudge })).rejects.toMatchObject({ status: 400 });
    void review;
  });
  // A long part trimmed to the moment that matters moves one edge inward by more than 30 s: the
  // limit guards how far a fix reaches past the measured part, not how much of it is let go.
  it.each([
    ['its end', { in: 310, out: 314 }, { startMs: 300000, endMs: 304000 }],
    ['its start', { in: 365, out: 370 }, { startMs: 355000, endMs: 360000 }],
  ])('saves a long part trimmed from %s by more than 30 s', async (_n, nudge, want) => {
    const { review, state } = setup();
    await review.nudgeScene({ ratingKey: '9', sceneId: 'sc1', nudge });
    expect(state.override.sceneOverrides.sc1).toEqual(want);
  });
  it.each([
    ['starts more than 30 s before', { in: 279.9, out: 312 }],
    ['ends more than 30 s after', { in: 360, out: 400.1 }],
  ])('refuses a fix that %s the measured part', async (_n, nudge) => {
    const { review } = setup();
    await expect(review.nudgeScene({ ratingKey: '9', sceneId: 'sc1', nudge }))
      .rejects.toMatchObject({ status: 400, message: 'A hand fix can reach at most 30 seconds past the measured part.' });
  });
  it('clears a nudge with null, and nudges a scene', async () => {
    const { review, state } = setup();
    await review.nudgeCue({ ratingKey: '9', cueId: 'va1', nudge: { in: 110.1, out: 110.7 } });
    await review.nudgeCue({ ratingKey: '9', cueId: 'va1', nudge: null });
    expect(state.override.cueOverrides?.va1).toBeUndefined();
    await review.nudgeScene({ ratingKey: '9', sceneId: 'sc1', nudge: { in: 312, out: 365 } });
    expect(state.override.sceneOverrides.sc1).toEqual({ startMs: 302000, endMs: 355000 });
  });
});

describe('ContentFilterReview marks and sign-off', () => {
  it('a mark with a stale span is refused (409)', async () => {
    const { review } = setup();
    await expect(review.markReviewed({ ratingKey: '9', rowId: 'cue:va1', span: [110.3, 110.6], by: 'p' }))
      .rejects.toMatchObject({ status: 409, message: 'This part moved. Reload the list.' });
  });
  it('approve is refused with the exact missing lines, then accepted when all hold; withdraw removes parent', async () => {
    const { review, state } = setup();
    let r = await review.get({ ratingKey: '9' });
    expect(r.signOff).toMatchObject({ ready: false, missing: ['2 parts have no verdict'] });
    await expect(review.approve({ ratingKey: '9', by: 'p' })).rejects.toBeInstanceOf(ReviewError);
    await review.markReviewed({ ratingKey: '9', rowId: 'cue:va1', span: [110.2, 110.6], by: 'p' });
    await review.markReviewed({ ratingKey: '9', rowId: 'cue:va2', span: [210, 212], by: 'p' });
    r = await review.get({ ratingKey: '9' });
    expect(r).toMatchObject({ reviewed: 2, total: 2, signOff: { ready: true, missing: [] } });
    await review.approve({ ratingKey: '9', by: 'p' });
    expect(state.refined.certification).toMatchObject({ level: 'parent', parent: { by: 'p' } });
    await review.withdraw({ ratingKey: '9', by: 'p' });
    expect(state.refined.certification.parent).toBeUndefined();
    expect(state.refined.certification.level).toBe('machine');
  });
  it('a moved row stops counting and stays named as changed; a mark whose row is gone is pruned', async () => {
    const s = base(); s.override.review = { 'cue:va1': { by: 'p', at: 'x', span: [110.2, 110.6] }, 'cue:gone': { by: 'p', at: 'x', span: [1, 2] } };
    const moved = [{ id: 'cue:va1', in: 110.25, out: 110.6 }, { id: 'cue:va2', in: 210, out: 212 }];
    const { review, state } = setup({ state: s, audit: { ok: true, digest: 'D', rowsVersion: REVIEW_ROWS_VERSION, rows: moved } });
    const r = await review.get({ ratingKey: '9' });
    expect(r.reviewed).toBe(0);
    expect(r.signOff.missing).toEqual(['1 part has no verdict', '1 parts changed since you reviewed them']);
    await review.pruneMarks('9');
    expect(Object.keys(state.override.review)).toEqual(['cue:va1']);
    expect((await review.get({ ratingKey: '9' })).signOff.missing).toContain('1 parts changed since you reviewed them');
  });
  it('an uncovered nudge, a failed audit and a stale audit are named', async () => {
    // Only a fix with no length leaves a word uncovered since the parent's timing wins (2026-11-30).
    const s = base(); s.override.cueOverrides = { va1: { startMs: 100500, endMs: 100500 } };
    const r = await setup({ state: s, audit: { ok: false, digest: 'OLD', rowsVersion: REVIEW_ROWS_VERSION, rows: [{ id: 'cue:va1', in: 110.2, out: 110.6, label: 'damn', members: ['va1'] }] }, digest: 'NEW' }).review.get({ ratingKey: '9' });
    expect(r.audit.fresh).toBe(false);
    expect(r.signOff.missing).toEqual(['Not machine-certified: 1 mutes do not cover their word (damn)', 'The final check found a problem', 'The check is out of date. It runs again when this page is open.', '1 part has no verdict']);
  });
  it('sets and clears a word ruling for this film', async () => {
    const { review, state } = setup();
    await review.setTitleWord({ ratingKey: '9', word: 'Damn', value: 'bleep' });
    expect(state.override.profilePatch.languageWords).toEqual({ damn: 'bleep' });
    await review.setTitleWord({ ratingKey: '9', word: 'damn', value: null });
    expect(state.override.profilePatch?.languageWords?.damn).toBeUndefined();
    await expect(review.setTitleWord({ ratingKey: '9', word: 'damn', value: 'loud' })).rejects.toMatchObject({ status: 400 });
  });
  it('while an audit is queued or running, it says so', async () => {
    const r = await setup({ audit: { ok: true, digest: 'OLD', rowsVersion: REVIEW_ROWS_VERSION, rows: rowsOf() }, digest: 'NEW', auditing: true }).review.get({ ratingKey: '9' });
    expect(r.signOff.missing).toContain('The check is still running');
    expect(r.audit.running).toBe(true);
  });
  it('a row carries its cue\'s own bleep level, or none', async () => {
    const s = base(); s.override.cueOverrides = { va1: { effect: 'bleep', bleepLevel: 0.6 } };
    const audit = { ok: true, digest: 'D', rowsVersion: REVIEW_ROWS_VERSION, rows: [
      { id: 'cue:va1', in: 110.2, out: 110.6, members: ['va1'] }, { id: 'cue:va2', in: 210, out: 212, members: ['va2'] }] };
    const r = await setup({ state: s, audit }).review.get({ ratingKey: '9' });
    expect(r.rows[0].bleepLevel).toBe(0.6);
    expect(r.rows[1].bleepLevel).toBeNull();
  });
  it('returns this film\'s word rulings', async () => {
    const s = base(); s.override.profilePatch = { languageWords: { damn: 'bleep' } };
    expect((await setup({ state: s }).review.get({ ratingKey: '9' })).wordRulings).toEqual({ damn: 'bleep' });
  });
});

describe('ContentFilterReview verdicts', () => {
  const rows = () => [
    { id: 'cue:va1', kind: 'words', category: 'language/x', modality: 'heard', in: 110.2, out: 110.6, effect: 'mute', handFixed: false, unsure: ['safe-window'], members: ['va1'] },
    { id: 'cue:va2', kind: 'picture', category: 'violence/x', modality: 'shown', in: 210, out: 212, effect: 'skip', handFixed: true, unsure: [], members: ['va2'] },
  ];
  const run = () => setup({ audit: { ok: true, digest: 'D', rowsVersion: REVIEW_ROWS_VERSION, rows: rows() } });
  const span1 = [110.2, 110.6];

  it('stores each verdict, reads a plain mark as approve, and appends history with machine provenance', async () => {
    const { review, state } = run();
    await review.setVerdict('9', 'cue:va1', { verdict: 'redo', reason: 'edges', span: span1, by: 'p', dwellMs: 1500, replays: 2 });
    await review.markReviewed({ ratingKey: '9', rowId: 'cue:va2', span: [210, 212], by: 'p' });
    const r = await review.get({ ratingKey: '9' });
    expect(r.rows[0].verdict).toMatchObject({ verdict: 'redo', reason: 'edges', by: 'p' });
    expect(r.rows[1].verdict).toMatchObject({ verdict: 'approve' });
    expect(state.history[0]).toMatchObject({
      by: 'p', rowId: 'cue:va1', kind: 'words', category: 'language/x', modality: 'heard', effect: 'mute', span: [110.2, 110.6],
      verdict: 'redo', reason: 'edges', dwellMs: 1500, replays: 2,
      machine: { unsure: ['safe-window'], handFixed: false }, film: { stage: 'machine' },
    });
    expect(typeof state.history[0].at).toBe('string');
    expect(state.history).toHaveLength(2);
  });
  it('rejects an unknown verdict or redo reason', async () => {
    const { review } = run();
    await expect(review.setVerdict('9', 'cue:va1', { verdict: 'maybe', span: span1 })).rejects.toMatchObject({ status: 400 });
    await expect(review.setVerdict('9', 'cue:va1', { verdict: 'redo', reason: 'vibes', span: span1 })).rejects.toMatchObject({ status: 400 });
  });
  it('remove disables the cue and undo re-enables it, each appending history', async () => {
    const { review, state } = run();
    await review.setVerdict('9', 'cue:va1', { verdict: 'remove', span: span1, by: 'p' });
    expect(state.override.cueOverrides.va1.disabled).toBe(true);
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1', by: 'p' });
    expect(state.override.cueOverrides?.va1?.disabled).toBeUndefined();
    expect(state.override.review['cue:va1']).toBeUndefined();
    expect(state.history.map((h) => h.verdict)).toEqual(['remove', 'undo']);
    expect(state.history[1]).toMatchObject({ rowId: 'cue:va1', undid: 'remove' });
  });
  it('undo leaves a cue that was already disabled disabled', async () => {
    const s = base(); s.override.cueOverrides = { va1: { disabled: true } };
    const { review, state } = setup({ state: s, audit: { ok: true, digest: 'D', rowsVersion: REVIEW_ROWS_VERSION, rows: rows() } });
    await review.setVerdict('9', 'cue:va1', { verdict: 'remove', span: span1 });
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1' });
    expect(state.override.cueOverrides.va1.disabled).toBe(true);
  });
  it('an in-place action change is recorded and undo restores the previous effect', async () => {
    const { review, state } = run();
    state.override.cueOverrides = { va1: { effect: 'bleep' } }; // the client already applied mute -> bleep
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', change: { from: 'mute', to: 'bleep' }, span: span1, by: 'p' });
    expect(state.history[0].change).toEqual({ from: 'mute', to: 'bleep' });
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1' });
    expect(state.override.cueOverrides.va1.effect).toBe('mute');
  });
  it('a verdict on a moved row is refused, and a stored one stops counting', async () => {
    const s = base(); s.override.review = { 'cue:va1': { by: 'p', at: 'x', span: [110.2, 110.6], verdict: 'approve' } };
    const moved = rows(); moved[0].in = 110.25;
    const { review } = setup({ state: s, audit: { ok: true, digest: 'D', rowsVersion: REVIEW_ROWS_VERSION, rows: moved } });
    const r = await review.get({ ratingKey: '9' });
    expect(r.rows[0].verdict).toBeNull();
    await expect(review.setVerdict('9', 'cue:va1', { verdict: 'approve', span: span1 })).rejects.toMatchObject({ status: 409 });
  });
  it('sign-off is blocked by rows without a verdict and by redo rows', async () => {
    const { review } = run();
    await review.setVerdict('9', 'cue:va1', { verdict: 'redo', span: span1, by: 'p' });
    let r = await review.get({ ratingKey: '9' });
    expect(r.signOff.missing).toEqual(['1 part has no verdict', '1 part waits for redo']);
    await review.setVerdict('9', 'cue:va1', { verdict: 'ignore', span: span1, by: 'p' });
    await review.setVerdict('9', 'cue:va2', { verdict: 'approve', span: [210, 212], by: 'p' });
    r = await review.get({ ratingKey: '9' });
    expect(r.signOff).toMatchObject({ ready: true, missing: [] });
  });
});

describe('ContentFilterReview verdicts: review round 1', () => {
  const rows = () => [
    { id: 'cue:va1', kind: 'words', category: 'language/x', modality: 'heard', in: 110.2, out: 110.6, effect: 'mute', handFixed: false, unsure: [], members: ['va1'] },
    { id: 'scene:sc1', kind: 'scenes', category: null, modality: null, in: 310, out: 370, effect: 'skip', handFixed: false, unsure: [], members: [] },
    { id: 'cue:ghost', kind: 'words', category: 'language/x', modality: 'heard', in: 50, out: 51, effect: 'mute', handFixed: false, unsure: [], members: ['ghost'] },
  ];
  const mkr = (extra = {}) => setup({ audit: { ok: true, digest: 'D', rowsVersion: REVIEW_ROWS_VERSION, rows: rows() }, ...extra });
  const va1 = [110.2, 110.6]; const sc1 = [310, 370];

  it('a scene change undoes with scene semantics: effect only, disabled untouched', async () => {
    const s = base(); s.override.sceneOverrides = { sc1: { effect: 'off', disabled: true, card: { text: 't' } } };
    const { review, state } = mkr({ state: s });
    const before = JSON.parse(JSON.stringify(state.override.sceneOverrides));
    state.override.sceneOverrides.sc1.effect = 'skip'; // client applied off -> skip
    await review.setVerdict('9', 'scene:sc1', { verdict: 'approve', change: { from: 'off', to: 'skip' }, span: sc1 });
    await review.clearVerdict({ ratingKey: '9', rowId: 'scene:sc1' });
    expect(state.override.sceneOverrides).toEqual(before);
  });
  it('a plain re-approve over an approve-with-change keeps the change, and undo still restores it', async () => {
    const { review, state } = mkr();
    state.override.cueOverrides = { va1: { effect: 'bleep' } };
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', change: { from: 'mute', to: 'bleep' }, span: va1 });
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', span: va1 });
    expect(state.override.cueOverrides.va1.effect).toBe('bleep');
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1' });
    expect(state.override.cueOverrides.va1.effect).toBe('mute');
  });
  it('approve then remove then approve re-enables the cue', async () => {
    const { review, state } = mkr();
    await review.setVerdict('9', 'cue:va1', { verdict: 'remove', span: va1 });
    expect(state.override.cueOverrides.va1.disabled).toBe(true);
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', span: va1 });
    expect(state.override.cueOverrides?.va1?.disabled).toBeUndefined();
  });
  it('a widen (edges change) undoes to the prior edges, or clears the nudge when there were none', async () => {
    const { review, state } = mkr();
    state.override.cueOverrides = { va1: { startMs: 100000, endMs: 100800 } }; // widened (sync offset 10 s)
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', change: { from: { in: 110.1, out: 110.7 }, to: { in: 110, out: 110.8 } }, span: va1 });
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1' });
    expect(state.override.cueOverrides.va1).toEqual({ startMs: 100100, endMs: 100700 });
    state.override.cueOverrides = { va1: { startMs: 100000, endMs: 100800 } };
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', change: { from: { in: null, out: null }, to: { in: 110, out: 110.8 } }, span: va1 });
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1' });
    expect(state.override.cueOverrides?.va1).toBeUndefined();
  });
  it('machine.stage and film.stage come from filmStage; no jev field', async () => {
    const s = base(); s.refined.certification = { level: 'parent', machine: { at: 'x' }, parent: { by: 'p' } };
    const { review, state } = mkr({ state: s });
    await review.setVerdict('9', 'cue:va1', { verdict: 'ignore', span: va1 });
    expect(state.history[0].machine).toEqual({ stage: 'machine', unsure: [], handFixed: false });
    expect(state.history[0].film.stage).toBe('parent');
  });
  it('remove on an id missing from the refined EDL is refused and writes nothing', async () => {
    const { review, state } = mkr();
    const before = JSON.stringify(state.override);
    await expect(review.setVerdict('9', 'cue:ghost', { verdict: 'remove', span: [50, 51] })).rejects.toMatchObject({ status: 404 });
    expect(JSON.stringify(state.override)).toBe(before);
    expect(state.history).toBeUndefined();
  });
});

describe('ContentFilterReview verdicts: review round 2', () => {
  const rows = () => [
    { id: 'cue:va1', kind: 'words', category: 'language/x', modality: 'heard', in: 110.2, out: 110.6, effect: 'mute', unsure: [], members: ['va1'] },
    { id: 'scene:sc1', kind: 'scenes', in: 310, out: 370, effect: 'skip', unsure: [], members: [] },
  ];
  const va1 = [110.2, 110.6];
  it.each([['effect then widen', 0], ['widen then effect', 1]])('%s: undo restores both the original effect and the original edges', async (_n, order) => {
    const { review, state } = setup({ audit: { ok: true, digest: 'D', rowsVersion: REVIEW_ROWS_VERSION, rows: rows() } });
    state.override.cueOverrides = { va1: { effect: 'mute', startMs: 100100, endMs: 100700 } };
    const eff = { from: 'mute', to: 'bleep' };
    const edge = { from: { in: 110.1, out: 110.7 }, to: { in: 110, out: 110.8 } };
    const steps = order === 0 ? [eff, edge] : [edge, eff];
    for (const c of steps) await review.setVerdict('9', 'cue:va1', { verdict: 'approve', change: c, span: va1 });
    state.override.cueOverrides.va1 = { effect: 'bleep', startMs: 100000, endMs: 100800 };
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1' });
    expect(state.override.cueOverrides.va1).toEqual({ effect: 'mute', startMs: 100100, endMs: 100700 });
  });
  it('warns when an edge restore is skipped (partial edges)', async () => {
    const warn = vi.fn();
    const s = base();
    const repo = { getEdl: async () => s.raw, getRefinedEdl: async () => s.refined, saveRefinedEdl: async () => {}, getOverride: async () => s.override,
      saveOverride: async (_k, o) => { s.override = o; }, appendReviewHistory: async () => {}, getProfile: async () => ({}) };
    const jobs = { record: async () => ({ runs: [], audit: { ok: true, digest: 'D', rowsVersion: REVIEW_ROWS_VERSION, rows: rows() } }), isAuditing: () => false };
    const review = new ContentFilterReview({ contentFilterRepository: repo, jobs, digestOf: async () => 'D', logger: { info() {}, warn }, clock: () => new Date('2026-11-08T00:00:00Z') });
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', change: { from: { in: 110.1 }, to: { in: 110, out: 110.8 } }, span: va1 });
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1' });
    expect(warn).toHaveBeenCalledWith('content-filter.review.undo.edges-skipped', expect.objectContaining({ rowId: 'cue:va1' }));
  });
  it('a widen keeps its approve once the re-audit shifts the row to the widened span', async () => {
    const audit = { ok: true, digest: 'D', rows: rows() };
    const { review } = setup({ audit });
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', change: { from: { in: 110.2, out: 110.6 }, to: { in: 109.7, out: 111.1 } }, span: va1 });
    audit.rows = [{ ...audit.rows[0], in: 109.7, out: 111.1 }, audit.rows[1]];
    const r = await review.get({ ratingKey: '9' });
    expect(r.reviewed).toBe(1);
    expect(r.rows[0].verdict).toMatchObject({ verdict: 'approve' });
    expect(r.signOff.missing.join('|')).not.toMatch(/changed since/);
  });
  it('a mark whose row moved somewhere other than its recorded change still reads as changed', async () => {
    const audit = { ok: true, digest: 'D', rows: rows() };
    const { review } = setup({ audit });
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', change: { from: { in: 110.2, out: 110.6 }, to: { in: 109.7, out: 111.1 } }, span: va1 });
    audit.rows = [{ ...audit.rows[0], in: 109, out: 111.1 }, audit.rows[1]];
    expect((await review.get({ ratingKey: '9' })).reviewed).toBe(0);
  });
  it('re-verdict over a remove reports that the cue was re-enabled', async () => {
    const { review } = setup({ audit: { ok: true, digest: 'D', rowsVersion: REVIEW_ROWS_VERSION, rows: rows() } });
    await review.setVerdict('9', 'cue:va1', { verdict: 'remove', span: va1 });
    const m = await review.setVerdict('9', 'cue:va1', { verdict: 'approve', span: va1 });
    expect(m.reenabled).toBe(true);
  });
  it('a scene target on a refined EDL with no scenes array is a 404, not a TypeError', async () => {
    const s = base(); delete s.refined.scenes;
    const { review } = setup({ state: s, audit: { ok: true, digest: 'D', rowsVersion: REVIEW_ROWS_VERSION, rows: rows() } });
    await expect(review.setVerdict('9', 'scene:sc1', { verdict: 'remove', span: [310, 370] })).rejects.toMatchObject({ status: 404 });
  });
});

// Audit rows are padded by the player's own widenCue, so the re-audited span after a change is
// not the span the change reported. These run the real resolver -> reviewRows.
describe('ContentFilterReview: a mark survives the padding of the re-audit', () => {
  const edl = { timebase: { clock: 'vidangel' }, cues: [{ id: 'va1', category: 'violence/graphic', type: 'skip', in: 100, out: 104, precision: 'frame', label: 'fight' }] };
  const profile = { categories: { 'violence/graphic': { effect: 'blur' } } };
  const sync = { scale: 1, offsetSec: 0 };
  const rowsFor = (cueOverrides) => {
    const override = { sync, cueOverrides };
    return reviewRows({ cues: resolveEffectiveCues({ edl, profile, override }), refined: edl, override });
  };
  const start = () => {
    const audit = { ok: true, digest: 'D', rows: rowsFor({}) };
    const { review, state } = setup({ audit });
    state.refined = { ...edl, certification: { level: 'machine', machine: { at: 'x' } }, scenes: [] };
    state.override = { sync, cueOverrides: {} };
    return { audit, review, state, row: audit.rows[0] };
  };
  const record = (review, row, change) => review.setVerdict('9', 'cue:va1', { verdict: 'approve', change, span: [row.in, row.out] });

  it('blur -> skip (the pads differ per effect)', async () => {
    const { audit, review, row } = start();
    expect(row.effect).toBe('full-blur');
    await record(review, row, { from: 'full-blur', to: 'skip' });
    audit.rows = rowsFor({ va1: { effect: 'skip' } });
    expect(audit.rows[0].effect).toBe('skip');
    expect(audit.rows[0].in).not.toBe(row.in);
    expect((await review.get({ ratingKey: '9' })).reviewed).toBe(1);
  });
  // A hand fix is never padded (2026-11-30): the re-audited row sits exactly where the change put it.
  it('widen +0.5 s each edge (a hand nudge lands unpadded)', async () => {
    const { audit, review, row } = start();
    const to = { in: row.in - 0.5, out: row.out + 0.5 };
    await record(review, row, { from: { in: row.in, out: row.out }, to });
    audit.rows = rowsFor({ va1: { startMs: Math.round(to.in * 1000), endMs: Math.round(to.out * 1000) } });
    expect(Math.abs(audit.rows[0].in - to.in)).toBeLessThan(0.002);
    expect((await review.get({ ratingKey: '9' })).reviewed).toBe(1);
  });
  it('a row re-timed by more than the tolerance, or to another effect, reopens', async () => {
    const { audit, review, row } = start();
    const to = { in: row.in - 0.5, out: row.out + 0.5 };
    await record(review, row, { from: { in: row.in, out: row.out }, to });
    audit.rows = [{ ...row, in: to.in - 1, out: to.out }];
    expect((await review.get({ ratingKey: '9' })).reviewed).toBe(0);
    const b = start();
    await record(b.review, b.row, { from: 'full-blur', to: 'skip' });
    b.audit.rows = [{ ...b.row, effect: 'mute', in: b.row.in - 0.25 }];
    expect((await b.review.get({ ratingKey: '9' })).reviewed).toBe(0);
    b.audit.rows = [{ ...b.row, effect: 'skip', in: b.row.in - 5 }];
    expect((await b.review.get({ ratingKey: '9' })).reviewed).toBe(0);
  });
});

describe('ContentFilterReview.get for every film with a filter (2026-11-12, T2 empty list)', () => {
  it('reads a film with only a rough EDL: no certification, rows from the audit', async () => {
    const state = base(); state.refined = null;
    const { review } = setup({ state, audit: null });
    const r = await review.get({ ratingKey: '9' });
    expect(r.hasRefined).toBe(false);
    expect(r.certification.level).toBe('none');
    expect(r.rows).toEqual([]);
    expect(r.signOff.parent).toBeNull();
  });
  it('a rough film shows the rough rows once an audit of the raw EDL lands', async () => {
    const state = base(); state.refined = null;
    const { review } = setup({ state });
    expect((await review.get({ ratingKey: '9' })).rows.map((x) => x.id)).toEqual(['cue:va1', 'cue:va2']);
  });
  it('a refined film reports hasRefined: true', async () => {
    const { review } = setup();
    expect((await review.get({ ratingKey: '9' })).hasRefined).toBe(true);
  });
  it('other actions still need a refined filter (404)', async () => {
    const state = base(); state.refined = null;
    const { review } = setup({ state });
    await expect(review.nudgeCue({ ratingKey: '9', cueId: 'va1', nudge: { in: 110.1, out: 110.7 } })).rejects.toMatchObject({ status: 404 });
  });
});

describe('ContentFilterReview.get status', () => {
  it('refined, machine-certified, no audit: checking', async () => {
    const { review } = setup({ audit: null });
    expect((await review.get({ ratingKey: '9' })).status).toMatchObject({ refined: { present: true, of: 2 }, certified: 'machine', next: 'checking' });
  });
  it('rough only: refine, with the rough parts counted', async () => {
    const state = base(); state.refined = null; state.raw.cues = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const { review } = setup({ state, audit: null });
    expect((await review.get({ ratingKey: '9' })).status).toMatchObject({ filters: { present: true, parts: 3 }, refined: { present: false }, next: 'refine' });
  });
  it('a fresh audit with rows to review: review', async () => {
    const { review } = setup();
    expect((await review.get({ ratingKey: '9' })).status.next).toBe('review');
  });
  it('a failed audit: auditError and auditRunning on the payload, status check-failed', async () => {
    const s = base();
    const repo = { getEdl: async () => s.raw, getRefinedEdl: async () => s.refined, getOverride: async () => s.override, getProfile: async () => ({}) };
    const make = (auditing) => new ContentFilterReview({ contentFilterRepository: repo, digestOf: async () => 'D', logger: { info() {}, warn() {} },
      jobs: { record: async () => ({ runs: [], audit: null, auditError: { at: 't', error: 'bad override' } }), isAuditing: () => auditing } });
    const r = await make(false).get({ ratingKey: '9' });
    expect(r).toMatchObject({ auditRunning: false, auditError: { at: 't', error: 'bad override' } });
    expect(r.status.next).toBe('check-failed');
    const busy = await make(true).get({ ratingKey: '9' });
    expect(busy.auditRunning).toBe(true);
    expect(busy.status.next).toBe('checking');
  });
  it('carries the filter worker\'s status', async () => {
    const s = base();
    const repo = { getEdl: async () => s.raw, getRefinedEdl: async () => s.refined, getOverride: async () => s.override, getProfile: async () => ({}) };
    const review = new ContentFilterReview({ contentFilterRepository: repo, digestOf: async () => 'D', logger: { info() {}, warn() {} },
      jobs: { record: async () => ({ runs: [] }), isAuditing: () => false, workerStatus: () => ({ alive: false, owner: null, seenAt: null }) } });
    expect((await review.get({ ratingKey: '9' })).worker).toEqual({ alive: false, owner: null, seenAt: null });
  });
});

describe('railCounts (the library card says the film page rail\'s next step)', () => {
  const r = (id, o = {}) => ({ id, in: 1, out: 2, kind: 'words', members: [id.slice(4)], unsure: [], timing: 'refined', ...o });
  it('counts rough parts refine has not tried, parts refine left unsure without a look, and redo marks', () => {
    const rows = [
      r('cue:a', { timing: 'rough' }),
      r('cue:b', { timing: 'rough', unsure: ['refine-coarse-edges'] }),
      r('cue:c', { timing: 'safe-window', unsure: ['refine-giveup', 'safe-window'] }),
      r('cue:d', { timing: 'safe-window', unsure: ['refine-giveup'] }),
      r('cue:e', { timing: 'rough', unsure: ['refine-giveup'], handFixed: true }),
      r('cue:f', { timing: 'rough', acts: false }),
      { id: 'scene:s', in: 1, out: 2, kind: 'scenes', members: [], unsure: [], timing: 'rough' },
      r('cue:g'),
    ];
    const marks = { 'cue:d': { span: [1, 2], verdict: 'approve' }, 'cue:g': { span: [1, 2], verdict: 'redo' }, 'cue:c': { span: [9, 9], verdict: 'approve' } };
    // a: to refine. b, c (its mark no longer holds): to check. d: looked at. e: hand-fixed. f plays. The scene is rebuilt, not refined.
    expect(railCounts(rows, marks)).toEqual({ toRefine: 1, toCheck: 2, redo: 1 });
    expect(railCounts()).toEqual({ toRefine: 0, toCheck: 0, redo: 0 });
  });
});

describe('ContentFilterReview.pendingSubtitles', () => {
  const make = ({ edl = null, runs = [] } = {}) => new ContentFilterReview({
    contentFilterRepository: { getEdl: async () => edl },
    jobs: { record: async () => ({ runs }) },
    digestOf: async () => 'D', logger: { info() {}, warn() {} },
  });
  const failed = { id: 'r2', kind: 'subtitles', status: 'failed', step: 'subtitles', steps: [{ name: 'subtitles', status: 'failed', error: 'No word list' }] };
  it('pendingSubtitles returns the latest subtitles run for a film with no EDL', async () => {
    expect(await make({ runs: [{ id: 'r1', kind: 'subtitles', status: 'running', step: 'subtitles', steps: [] }] }).pendingSubtitles('5'))
      .toEqual({ job: { id: 'r1', kind: 'subtitles', status: 'running', step: 'subtitles', steps: [], error: null } });
    expect((await make({ runs: [{ id: 'r1', kind: 'subtitles', status: 'cancelled' }, failed] }).pendingSubtitles('5')).job)
      .toMatchObject({ id: 'r2', status: 'failed', error: 'No word list' });
  });
  it('is null once an EDL exists, for a cancelled run, or for another kind', async () => {
    expect(await make({ edl: { source: 'subtitles', cues: [] }, runs: [failed] }).pendingSubtitles('5')).toBeNull();
    expect(await make({ runs: [{ id: 'r1', kind: 'subtitles', status: 'cancelled' }] }).pendingSubtitles('5')).toBeNull();
    expect(await make({ runs: [{ id: 'r1', kind: 'make', status: 'running' }] }).pendingSubtitles('5')).toBeNull();
    expect(await make().pendingSubtitles('5')).toBeNull();
  });
});

describe('ContentFilterReview rehearsal flags', () => {
  const flag = (review, extra = {}) => review.setVerdict('9', 'cue:va1', { verdict: 'redo', reason: 'timing', source: 'rehearsal', deviceId: 'tv-1', span: [110.2, 110.6], by: 'grownup', ...extra });
  const approved = () => { const s = base(); s.refined.certification = { level: 'parent', machine: { at: 'x' }, parent: { by: 'grownup', at: 'y' } }; return s; };

  it('stores source/deviceId/prior and withdraws a parent sign-off', async () => {
    const { review, state } = setup({ state: approved() });
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', span: [110.2, 110.6], by: 'grownup' });
    await flag(review);
    const m = state.override.review['cue:va1'];
    expect(m).toMatchObject({ verdict: 'redo', reason: 'timing', source: 'rehearsal', deviceId: 'tv-1', prior: { verdict: 'approve' }, withdrew: { parent: { by: 'grownup', at: 'y' } } });
    expect(state.refined.certification.parent).toBeUndefined();
    expect(state.refined.certification.level).toBe('machine');
    expect(state.history.at(-1)).toMatchObject({ source: 'rehearsal', deviceId: 'tv-1' });
  });
  it('a workshop redo leaves the sign-off alone', async () => {
    const { review, state } = setup({ state: approved() });
    await review.setVerdict('9', 'cue:va1', { verdict: 'redo', reason: 'timing', span: [110.2, 110.6] });
    expect(state.refined.certification.parent).toBeTruthy();
  });
  it('undo restores the prior mark and the approval', async () => {
    const { review, state } = setup({ state: approved() });
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', span: [110.2, 110.6], by: 'grownup' });
    await flag(review);
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1', by: 'grownup' });
    expect(state.override.review['cue:va1'].verdict).toBe('approve');
    expect(state.refined.certification).toMatchObject({ level: 'parent', parent: { by: 'grownup', at: 'y' } });
  });
  it('undo of one flag keeps the approval withdrawn while another flag is open', async () => {
    const { review, state } = setup({ state: approved() });
    await flag(review);
    await review.setVerdict('9', 'cue:va2', { verdict: 'redo', reason: 'timing', source: 'rehearsal', deviceId: 'tv-1', span: [210, 212], by: 'grownup' });
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1', by: 'grownup' });
    expect(state.refined.certification.parent).toBeUndefined();
    expect(state.override.review['cue:va2'].withdrew).toMatchObject({ parent: { by: 'grownup', at: 'y' } });
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va2', by: 'grownup' });
    expect(state.refined.certification).toMatchObject({ level: 'parent', parent: { by: 'grownup', at: 'y' } });
  });
  it('a remote undo (source rehearsal) refuses a mark that is no longer a TV flag, writing nothing', async () => {
    const { review, state } = setup();
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', span: [110.2, 110.6], by: 'p' });
    await expect(review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1', by: 'grownup', source: 'rehearsal' }))
      .rejects.toMatchObject({ status: 409, message: 'This part was changed in the workshop. Reload the list.' });
    expect(state.override.review['cue:va1'].verdict).toBe('approve');
    await expect(review.clearVerdict({ ratingKey: '9', rowId: 'cue:va2', by: 'grownup', source: 'rehearsal' })).rejects.toMatchObject({ status: 409 });
  });
  it('undo does not restore an approval onto a filter re-certified after the flag', async () => {
    const { review, state } = setup({ state: approved() });
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', span: [110.2, 110.6], by: 'grownup' });
    await flag(review);
    state.refined.certification = { level: 'machine', machine: { at: 'later' } };
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1', by: 'grownup' });
    expect(state.override.review['cue:va1'].verdict).toBe('approve');
    expect(state.refined.certification.parent).toBeUndefined();
    expect(state.refined.certification.level).toBe('machine');
  });
  it('re-flag keeps the first prior', async () => {
    const { review, state } = setup({ state: approved() });
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', span: [110.2, 110.6] });
    await flag(review); await flag(review);
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1' });
    expect(state.override.review['cue:va1'].verdict).toBe('approve');
    expect(state.refined.certification.level).toBe('parent');
  });
  it('undo of a flag over a changed row keeps the change', async () => {
    const { review, state } = setup();
    await review.setVerdict('9', 'cue:va1', { verdict: 'approve', change: { from: 'mute', to: 'bleep' }, span: [110.2, 110.6] });
    await flag(review);
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1' });
    expect(state.override.review['cue:va1'].change).toEqual({ from: 'mute', to: 'bleep' });
  });
  it('refuses on a stale list, during a run, on a playing part, or with another verdict', async () => {
    await expect(flag(setup({ digest: 'OTHER' }).review)).rejects.toMatchObject({ status: 409, message: 'The list is being rebuilt.' });
    await expect(flag(setup({ runs: [{ status: 'running' }] }).review)).rejects.toMatchObject({ status: 409, message: 'A refine is running.' });
    await expect(flag(setup({ audit: { ok: true, digest: 'D', rowsVersion: REVIEW_ROWS_VERSION, rows: [{ id: 'cue:va1', in: 110.2, out: 110.6, acts: false }] } }).review)).rejects.toMatchObject({ status: 400 });
    await expect(flag(setup().review, { reason: 'edges' })).rejects.toMatchObject({ status: 400 });
  });
  it('undo does not restore when machine.at is absent on both sides', async () => {
    const s = base(); s.refined.certification = { level: 'parent', machine: {}, parent: { by: 'grownup', at: 'y' } };
    const { review, state } = setup({ state: s });
    await flag(review);
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1', by: 'grownup' });
    expect(state.refined.certification.parent).toBeUndefined();
    expect(state.refined.certification.level).toBe('machine');
  });
  it('a queued run refuses a flag', async () => {
    await expect(flag(setup({ runs: [{ status: 'queued' }] }).review)).rejects.toMatchObject({ status: 409, message: 'A refine is running.' });
  });
  it('a flag on a film with no parent sign-off records no withdrew and undo leaves the certification alone', async () => {
    const { review, state } = setup();
    await flag(review);
    expect(state.override.review['cue:va1'].withdrew).toBeUndefined();
    const before = JSON.stringify(state.refined.certification);
    await review.clearVerdict({ ratingKey: '9', rowId: 'cue:va1', by: 'grownup' });
    expect(JSON.stringify(state.refined.certification)).toBe(before);
  });
  it('a flag without deviceId stores deviceId null on mark and history', async () => {
    const { review, state } = setup();
    await flag(review, { deviceId: undefined });
    expect(state.override.review['cue:va1'].deviceId).toBeNull();
    expect(state.history.at(-1).deviceId).toBeNull();
  });
  it('with one TV flag and one workshop redo, TV flags are named first and the redo follows', async () => {
    const { review } = setup();
    await flag(review);
    await review.setVerdict('9', 'cue:va2', { verdict: 'redo', reason: 'timing', span: [210, 212], by: 'grownup' });
    const r = await review.get({ ratingKey: '9' });
    expect(r.signOff.missing[0]).toBe('1 part flagged on TV');
    expect(r.signOff.missing.slice(1)).toContain('1 part waits for redo');
  });
  it('saveOverride throwing after saveRefinedEdl leaves the approval withdrawn', async () => {
    const { review, state } = setup({ state: approved(), repoPatch: { saveOverride: async () => { throw new Error('disk'); } } });
    await expect(flag(review)).rejects.toThrow('disk');
    expect(state.refined.certification.parent).toBeUndefined();
    const r = await setup({ state }).review.get({ ratingKey: '9' });
    expect(r.signOff.parent).toBeNull();
  });
  it('undo: saveOverride throwing leaves the approval withdrawn (flag removed first, approval second)', async () => {
    const { review, state } = setup({ state: approved() });
    await flag(review);
    expect(state.refined.certification.parent).toBeUndefined();
    const { review: r2 } = setup({ state, repoPatch: { saveOverride: async () => { throw new Error('disk'); } } });
    await expect(r2.clearVerdict({ ratingKey: '9', rowId: 'cue:va1', by: 'grownup' })).rejects.toThrow('disk');
    expect(state.refined.certification.parent).toBeUndefined();
  });
  it('a carried-forward re-flag withdraws a parent that is still there and keeps the original approver', async () => {
    const { review, state } = setup({ state: approved() });
    await flag(review);
    state.refined.certification = { level: 'parent', machine: { at: 'x' }, parent: { by: 'other', at: 'z' } };
    await flag(review);
    expect(state.refined.certification.parent).toBeUndefined();
    expect(state.override.review['cue:va1'].withdrew.parent).toMatchObject({ by: 'grownup', at: 'y' });
  });
  it('get names TV flags first and carries source, deviceId and copyPart', async () => {
    const s = base(); s.override.sync.part = '777';
    const { review } = setup({ state: s });
    await flag(review);
    const r = await review.get({ ratingKey: '9' });
    expect(r.tvFlags).toBe(1);
    expect(r.copyPart).toBe('777');
    expect(r.signOff.missing[0]).toBe('1 part flagged on TV');
    expect(r.signOff.missing.some((l) => /wait for redo|waits for redo/.test(l))).toBe(false);
    expect(r.rows.find((x) => x.id === 'cue:va1').verdict).toMatchObject({ verdict: 'redo', source: 'rehearsal', deviceId: 'tv-1' });
  });
});
