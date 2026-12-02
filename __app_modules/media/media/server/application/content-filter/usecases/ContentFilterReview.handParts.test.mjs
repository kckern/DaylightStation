import { describe, it, expect } from 'vitest';
import { REVIEW_ROWS_VERSION } from '../../../domain/content-filter/reviewRowsVersion.mjs';
import { ContentFilterReview } from './ContentFilterReview.mjs';
import { ContentFilterScenes } from './ContentFilterScenes.mjs';

// Hand-added parts (ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md).
const vidangel = () => ({
  raw: { title: 'Film', sourceRef: { workId: 1, tagSetId: 2 }, cues: [] },
  refined: { timebase: { clock: 'vidangel' }, certification: { level: 'machine', machine: { at: 'x' } }, cues: [{ id: 'va1', type: 'mute', category: 'language/x', label: 'damn', in: 100.2, out: 100.6, precision: 'ms' }], scenes: [] },
  override: { contentId: 'plex:9', sync: { scale: 1, offsetSec: 10 } },
});
const household = () => ({
  raw: { contentId: 'plex:9', title: 'Home Film', year: 2001, source: 'household', sourceRef: { ratingKey: '9' }, precision: 'ms', cues: [] },
  refined: null,
  override: { contentId: 'plex:9' },
});
const setup = ({ state = vidangel(), audit = { ok: true, digest: 'D', rowsVersion: REVIEW_ROWS_VERSION, rows: [] } } = {}) => {
  const repo = {
    getEdl: async () => state.raw, getRefinedEdl: async () => state.refined,
    saveRefinedEdl: async (_r, e) => { state.refined = e; },
    getOverride: async () => state.override, saveOverride: async (_rk, o) => { state.override = o; },
    getProfile: async () => ({}),
    appendReviewHistory: async (_rk, e) => { state.history = [...(state.history || []), e]; },
  };
  const jobs = { record: async () => ({ runs: [], audit }), isAuditing: () => false };
  const opts = { contentFilterRepository: repo, logger: { info() {}, warn() {} }, clock: () => new Date('2026-11-30T12:00:00Z') };
  return { review: new ContentFilterReview({ ...opts, jobs, digestOf: async () => 'D' }), scenes: new ContentFilterScenes(opts), state, audit };
};
const word = { kind: 'speech', category: 'language/profanity', label: 'damn', in: 50, out: 50.6, effect: 'mute' };

describe('ContentFilterReview: adding a hand part', () => {
  it('writes an addCues entry in local seconds and marks it approved by who added it', async () => {
    const { review, state } = setup();
    const { part, row } = await review.addPart({ ratingKey: '9', part: word, by: 'parent' });
    expect(row).toBeUndefined(); // the page builds the row (browser resolver; never loaded on the server)
    expect(part.id).toMatch(/^hand-[a-z0-9]+$/);
    expect(part).toMatchObject({ source: 'household', kind: 'speech', category: 'language/profanity', label: 'damn', in: 50, out: 50.6, precision: 'ms', effect: 'mute', by: 'parent', at: '2026-11-30' });
    expect(state.override.addCues).toEqual([part]);
    expect(state.override.sync).toEqual({ scale: 1, offsetSec: 10 });
    expect(state.override.review[`cue:${part.id}`]).toMatchObject({ by: 'parent', verdict: 'approve', span: [50, 50.6] });
  });

  it('refuses a part with no category, no label, or under 0.05 s, in plain words', async () => {
    const { review, state } = setup();
    await expect(review.addPart({ ratingKey: '9', part: { ...word, category: '' } })).rejects.toMatchObject({ status: 400, message: 'Choose a category for this part.' });
    await expect(review.addPart({ ratingKey: '9', part: { ...word, label: '  ' } })).rejects.toMatchObject({ status: 400, message: 'Say what this part is (a word or a few words).' });
    await expect(review.addPart({ ratingKey: '9', part: { ...word, out: 50.04 } })).rejects.toMatchObject({ status: 400, message: 'A part must be at least 0.05 seconds long.' });
    await expect(review.addPart({ ratingKey: '9', part: { ...word, kind: 'smell' } })).rejects.toMatchObject({ status: 400 });
    await expect(review.addPart({ ratingKey: '9', part: { ...word, effect: 'explode' } })).rejects.toMatchObject({ status: 400 });
    expect(state.override.addCues).toBeUndefined();
  });

  it('adds to a film started from scratch (no refined list)', async () => {
    const { review, state } = setup({ state: household() });
    await review.addPart({ ratingKey: '9', part: word, by: 'parent' });
    expect(state.override.addCues).toHaveLength(1);
  });
});

describe('ContentFilterReview: editing and removing a hand part', () => {
  const added = async (s = vidangel()) => { const t = setup({ state: s }); const { part } = await t.review.addPart({ ratingKey: '9', part: word, by: 'parent' }); return { ...t, id: part.id }; };

  it('a nudge writes the part\'s own local in/out, not a source-clock startMs', async () => {
    const { review, state, id } = await added();
    await review.nudgeCue({ ratingKey: '9', cueId: id, nudge: { in: 49.9, out: 50.75 } });
    expect(state.override.addCues[0]).toMatchObject({ in: 49.9, out: 50.75 });
    expect(state.override.cueOverrides?.[id]).toBeUndefined();
  });

  it('a nudge on a film from scratch works (no refined list to 404 on)', async () => {
    const { review, state, id } = await added(household());
    await review.nudgeCue({ ratingKey: '9', cueId: id, nudge: { in: 60, out: 61 } });
    expect(state.override.addCues[0]).toMatchObject({ in: 60, out: 61 });
  });

  it('refuses "back to the measured timing" and a too-short span', async () => {
    const { review, id } = await added();
    await expect(review.nudgeCue({ ratingKey: '9', cueId: id, nudge: null })).rejects.toMatchObject({ status: 400, message: 'A part you added has no measured timing to go back to.' });
    await expect(review.nudgeCue({ ratingKey: '9', cueId: id, nudge: { in: 50, out: 50.01 } })).rejects.toMatchObject({ status: 400 });
  });

  it('rulings (handling, card, bleep level) go to cueOverrides like any cue', async () => {
    const { scenes, state, id } = await added(household());
    expect(await scenes.ruleCue({ ratingKey: '9', cueId: id, effect: 'bleep' })).toEqual({ effect: 'bleep' });
    expect(state.override.cueOverrides[id]).toEqual({ effect: 'bleep' });
  });

  it('a card can be drafted for a hand part (a whole scene skipped behind a card)', async () => {
    const state = vidangel();
    const t = setup({ state });
    const { part } = await t.review.addPart({ ratingKey: '9', part: { ...word, kind: 'visual', category: 'violence_blood_gore/graphic', label: 'the fight', effect: 'skip' } });
    const scenes = new ContentFilterScenes({ contentFilterRepository: { getEdl: async () => state.raw, getRefinedEdl: async () => state.refined, getOverride: async () => state.override,
      saveOverride: async (_rk, o) => { state.override = o; }, getProfile: async () => ({}), getTranscript: async () => null },
    aiGateway: { chat: async () => 'They fight and make up.' }, logger: { info() {}, warn() {} }, clock: () => new Date('2026-11-30T12:00:00Z') });
    expect(await scenes.draftCueCard({ ratingKey: '9', cueId: part.id })).toEqual({ cardDraft: { text: 'They fight and make up.', at: '2026-11-30' } });
  });

  it('details edit what it is, its category and label', async () => {
    const { review, state, id } = await added();
    const part = await review.editPart({ ratingKey: '9', id, kind: 'sound', category: 'human_functions/bodily_functions', label: 'burp' });
    expect(part).toMatchObject({ id, kind: 'sound', category: 'human_functions/bodily_functions', label: 'burp', in: 50 });
    expect(state.override.addCues[0]).toEqual(part);
    await expect(review.editPart({ ratingKey: '9', id: 'hand-nope', label: 'x' })).rejects.toMatchObject({ status: 404 });
    await expect(review.editPart({ ratingKey: '9', id, label: '' })).rejects.toMatchObject({ status: 400 });
  });

  it('remove drops the part, its rulings and its review mark', async () => {
    const { review, scenes, state, id } = await added();
    await scenes.ruleCue({ ratingKey: '9', cueId: id, effect: 'bleep' });
    expect(await review.removePart({ ratingKey: '9', id })).toEqual({ removed: id });
    expect(state.override.addCues).toBeUndefined();
    expect(state.override.cueOverrides?.[id]).toBeUndefined();
    expect(state.override.review?.[`cue:${id}`]).toBeUndefined();
    await expect(review.removePart({ ratingKey: '9', id })).rejects.toMatchObject({ status: 404 });
  });
});

describe('ContentFilterReview: a film started from scratch', () => {
  it('with no parts: add-parts, no "refine first", not ready', async () => {
    const { review } = setup({ state: household() });
    const r = await review.get({ ratingKey: '9' });
    expect(r.household).toBe(true);
    expect(r.status.next).toBe('add-parts');
    expect(r.certification.level).toBe('none');
    expect(r.signOff.missing.join(' ')).not.toMatch(/Refine/);
  });

  it('with a reviewed part: machine-certified, ready to approve, and sign-off lives in the override', async () => {
    const state = household();
    const { review } = setup({ state });
    const { part } = await review.addPart({ ratingKey: '9', part: word, by: 'parent' });
    const audit = { ok: true, digest: 'D', rowsVersion: REVIEW_ROWS_VERSION, rows: [{ id: `cue:${part.id}`, in: 50, out: 50.6, acts: true, members: [part.id], label: 'damn' }] };
    const t = setup({ state, audit });
    const r = await t.review.get({ ratingKey: '9' });
    expect(r.certification.level).toBe('machine');
    expect(r.signOff).toMatchObject({ ready: true, missing: [] });
    expect(r.status.next).toBe('approve');
    await t.review.approve({ ratingKey: '9', by: 'parent' });
    expect(state.override.certification.parent).toEqual({ by: 'parent', at: '2026-11-30T12:00:00.000Z' });
    expect((await t.review.get({ ratingKey: '9' })).signOff.parent).toEqual({ by: 'parent', at: '2026-11-30T12:00:00.000Z' });
    await t.review.withdraw({ ratingKey: '9', by: 'parent' });
    expect(state.override.certification).toBeUndefined();
  });

  it('knows a household film for the run guard', async () => {
    expect(await setup({ state: household() }).review.isHouseholdFilm('9')).toBe(true);
    expect(await setup().review.isHouseholdFilm('9')).toBe(false);
  });
});

describe('ContentFilterReview: a film started from its subtitles', () => {
  it('carries the EDL\'s subtitles note, so the page can say nothing was flagged and name the unread minutes', async () => {
    const subtitles = { streamId: 3, language: 'eng', lines: 1200, stretches: { total: 12, read: 11, failed: 1 }, unread: [{ in: 600, out: 900, reason: 'timeout' }] };
    const { review } = setup({ state: { ...household(), raw: { ...household().raw, subtitles } } });
    const got = await review.get({ ratingKey: '9' });
    expect(got.household).toBe(true);
    expect(got.subtitles).toEqual(subtitles);
  });
  it('a film with no subtitles note carries none', async () => {
    const { review } = setup({ state: household() });
    expect(await review.get({ ratingKey: '9' })).not.toHaveProperty('subtitles');
  });
  it('sign-off says the subtitles had nothing to flag, not "No parts yet", when a subtitles film has no parts', async () => {
    const subtitles = { streamId: 3, language: 'eng', lines: 1200, stretches: { total: 12, read: 12, failed: 0 }, unread: [] };
    const { review } = setup({ state: { ...household(), raw: { ...household().raw, subtitles } } });
    const { signOff } = await review.get({ ratingKey: '9' });
    expect(signOff.missing).toContain('Its subtitles had nothing to flag. Press / at a moment to add a part.');
    expect(signOff.missing.join('|')).not.toContain('No parts yet');
  });
  it('a subtitles film whose listed words were not read says it was read for situations only', async () => {
    const subtitles = { streamId: 3, language: 'fra', lines: 900, stretches: { total: 9, read: 9, failed: 0 }, unread: [], words: { read: false, why: 'fra subtitles' } };
    const { review } = setup({ state: { ...household(), raw: { ...household().raw, subtitles } } });
    const { signOff } = await review.get({ ratingKey: '9' });
    expect(signOff.missing).toContain('Its subtitles were read for situations only (fra subtitles). Press / at a moment to add a part.');
    expect(signOff.missing.join('|')).not.toContain('nothing to flag');
  });
  it('a scratch film with no parts keeps the "No parts yet" line', async () => {
    const { review } = setup({ state: household() });
    const { signOff } = await review.get({ ratingKey: '9' });
    expect(signOff.missing).toContain('No parts yet: press / at a moment to add one');
  });
});
