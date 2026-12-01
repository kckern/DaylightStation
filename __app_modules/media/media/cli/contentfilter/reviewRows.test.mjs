import { describe, it, expect } from 'vitest';
import { reviewRows, REVIEW_ROWS_VERSION } from './reviewRows.mjs';

const piece = (o) => ({ precision: 'ms', ...o });
const cues = [
  piece({ id: 'w1', category: 'language/profanity/damn', label: 'damn', type: 'mute', effect: 'mute', in: 10.1234, out: 10.5 }),
  piece({ id: 'w2', category: 'language/profanity/hell', label: 'hell', type: 'mute', effect: 'mute', in: 30, out: 36, precision: 'safe-window' }),
  piece({ id: 'b1#0@1', subject: 'subject-b1', category: 'language/language_sexual/x', label: 'Billboard', type: 'skip', effect: 'blur', in: 50, out: 55, regions: [{ in: 50, cells: [3] }] }),
  piece({ id: 'b2#0@1', subject: 'subject-b1', category: 'language/language_sexual/x', label: 'Crude word', type: 'skip', effect: 'blur', in: 51, out: 58 }),
  piece({ id: 'v1', category: 'violence/gore', label: 'Gore', type: 'skip', effect: 'full-blur', in: 70, out: 72 }),
  piece({ id: 'sc-1', scene: 'sc-1', category: 'scene/violence_blood_gore', effect: 'skip-card', in: 100, out: 160 }),
  piece({ id: 'w3', category: 'language/profanity/x', label: 'shut up', type: 'mute', effect: 'skip-card', in: 200, out: 206 }),
  piece({ id: 'h1', category: 'language/profanity/damn', label: 'damn', type: 'mute', effect: 'mute', in: 300, out: 300.4, handFixed: true }),
];
const refined = { scenes: [{ id: 'sc-1', in: 90, out: 150, groups: ['violence_blood_gore'], cues: ['v9'], reviewNote: 'check levels', card: { text: 'Draft card' } }] };
const override = { sceneOverrides: { 'sc-1': { card: { text: 'They fight.' } } }, cueOverrides: { w3: { cardDraft: { text: 'An argument.' } } } };
const refineReview = { items: [{ id: 'w1', status: 'giveup' }], subjectsUnsure: [['v1', 'zz']] };

describe('reviewRows', () => {
  const rows = reviewRows({ cues, refined, override, refineReview });
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  it('is one row per moment: a subject is one row, a scene is one row', () => {
    expect(rows.map((r) => r.id).sort()).toEqual(['cue:h1', 'cue:v1', 'cue:w1', 'cue:w2', 'cue:w3', 'scene:sc-1', 'subject:subject-b1'].sort());
    expect(byId['subject:subject-b1'].out).toBe(58);
    expect(byId['scene:sc-1'].peekId).toBe('sc-1');
    expect(byId['subject:subject-b1'].members).toEqual(['b1', 'b2']);
    expect(byId['cue:w1'].members).toEqual(['w1']);
    expect(byId['scene:sc-1'].members).toEqual([]);
  });
  it('says whether a part is tracked (has regions)', () => {
    expect(byId['subject:subject-b1'].tracked).toBe(true);
    expect(byId['cue:v1'].tracked).toBe(false);
    const letPlay = reviewRows({ cues: [], source: [piece({ id: 'k9', category: 'violence/gore', label: 'x', type: 'skip', effect: 'blur', in: 5, out: 9, regions: [{ in: 5, cells: [3] }] }), piece({ id: 'k8', category: 'violence/gore', label: 'y', type: 'skip', effect: 'blur', in: 15, out: 19 })] });
    expect(letPlay.find((r) => r.id === 'cue:k9')).toMatchObject({ acts: false, tracked: true });
    expect(letPlay.find((r) => r.id === 'cue:k8')).toMatchObject({ acts: false, tracked: false });
    const viaOverride = reviewRows({ cues: [], source: [piece({ id: 'k7', category: 'violence/gore', label: 'z', type: 'skip', effect: 'blur', in: 25, out: 29 })], override: { cueOverrides: { k7: { regions: [{ in: 25, whole: true }] } } } });
    expect(viaOverride.find((r) => r.id === 'cue:k7')).toMatchObject({ acts: false, tracked: true }); // regions stored only in the override
  });
  // The source cue's track decides `tracked`, not the resolved pieces: a profile that withholds the
  // track, or an effect that draws no regions (blackout, skip), drops them from the pieces, yet a
  // Blur on that part would follow the track (review 2026-11-23: a 38 s refined cue under full-blur).
  const shown = (o) => piece({ category: 'violence/gore', label: 'Gore', type: 'skip', in: 40, out: 78, ...o });
  const track = [{ in: 40, cells: [], box: null }, { in: 41, cells: [5, 6] }];
  it('a part with a track is tracked even when its effect draws no regions', () => {
    const viaEdl = reviewRows({ cues: [shown({ id: 'r1', effect: 'blackout' })], source: [shown({ id: 'r1', regions: track })] });
    expect(viaEdl.find((r) => r.id === 'cue:r1')).toMatchObject({ acts: true, effect: 'blackout', tracked: true });
    const viaOverride = reviewRows({ cues: [shown({ id: 'r2', effect: 'skip' })], source: [shown({ id: 'r2' })], override: { cueOverrides: { r2: { regions: track } } } });
    expect(viaOverride.find((r) => r.id === 'cue:r2')).toMatchObject({ tracked: true });
    const subject = reviewRows({ cues: [shown({ id: 'r3#0@1', subject: 's3', cues: ['r3', 'r4'], effect: 'full-blur' })], source: [shown({ id: 'r3' }), shown({ id: 'r4', regions: track })] });
    expect(subject.find((r) => r.id === 'subject:s3')).toMatchObject({ tracked: true });
    // The flag for an overlay drawn without a track still reads the pieces: this one plays whole-frame.
    expect(subject.find((r) => r.id === 'subject:s3').unsure).toContain('untracked-visual');
  });
  it('a part with no track, or only empty sightings, is not tracked', () => {
    const empty = [{ in: 40, cells: [], box: null }, { in: 42, cells: [] }];
    const none = reviewRows({ cues: [shown({ id: 'n1', effect: 'blackout' })], source: [shown({ id: 'n1' })] });
    expect(none.find((r) => r.id === 'cue:n1').tracked).toBe(false);
    const gaps = reviewRows({ cues: [shown({ id: 'n2', effect: 'full-blur', regions: empty })], source: [shown({ id: 'n2', regions: empty })], override: { cueOverrides: { n2: { regions: empty } } } });
    expect(gaps.find((r) => r.id === 'cue:n2').tracked).toBe(false);
    const letPlay = reviewRows({ cues: [], source: [shown({ id: 'n3', regions: empty })], override: { cueOverrides: { n3: { regions: empty } } } });
    expect(letPlay.find((r) => r.id === 'cue:n3')).toMatchObject({ acts: false, tracked: false });
  });
  it('carries kind, group, modality, effect, card and hand-fixed, with times rounded to ms', () => {
    expect(byId['cue:w1']).toMatchObject({ kind: 'words', group: 'profanity', modality: 'said', effect: 'mute', in: 10.123 });
    expect(byId['scene:sc-1']).toMatchObject({ kind: 'scenes', group: 'violence_blood_gore', card: { text: 'They fight.', approved: true } });
    expect(byId['cue:w3'].card).toEqual({ text: 'An argument.', approved: false });
    expect(byId['cue:h1'].handFixed).toBe(true);
    expect(byId['cue:w2'].card).toBeNull();
  });
  it('names each unsure reason', () => {
    expect(byId['cue:w1'].unsure).toEqual(['refine-giveup']);
    expect(byId['cue:w2'].unsure).toEqual(['safe-window']);
    expect(byId['scene:sc-1'].unsure).toEqual(['check-levels']);
    expect(byId['cue:w3'].unsure).toEqual(['exchange-by-length']);
    expect(byId['cue:v1'].unsure).toEqual(['untracked-visual', 'subject-unsure']);
    expect(byId['subject:subject-b1'].unsure).toEqual([]);
    expect(byId['cue:h1'].unsure).toEqual([]);
  });
  it('sorts unsure rows first, then by time', () => {
    expect(rows.map((r) => r.id)).toEqual(['cue:w1', 'cue:w2', 'cue:v1', 'scene:sc-1', 'cue:w3', 'subject:subject-b1', 'cue:h1']);
  });
  it('a moment the profile turned off is not a row (it is not in the resolved cues)', () => {
    expect(reviewRows({ cues: [], refined, override, refineReview })).toEqual([]);
  });
});

describe('reviewRows: every part is a row (owner, 2026-11-21)', () => {
  const source = [
    { id: 'w1', category: 'language/profanity/damn', label: 'damn', in: 10, out: 11 },
    { id: 'v9', category: 'violence_blood_gore/non_graphic', label: 'A punch inside the scene', in: 120, out: 125 },
    { id: 'k1', category: 'kissing/kiss', label: 'A couple kisses.', in: 400, out: 404 },
    { id: 'gone', category: 'violence_blood_gore/x', label: 'Cut from this copy', in: 9000, out: 9001 },
  ];
  const sync = { segments: [{ fromVa: 0, toVa: 1000, scale: 1, offsetSec: 0 }] };
  const rows = reviewRows({ cues, source, refined, override: { ...override, sync }, refineReview });
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));

  it('a part the household lets play is a row that says so, after the parts the filter acts on', () => {
    expect(byId['cue:k1']).toMatchObject({ acts: false, effect: 'off', timing: 'rough', members: ['k1'], in: 400, out: 404 });
    expect(rows.at(-1).id).toBe('cue:k1');
    expect(rows.filter((r) => r.acts).every((r) => r.effect !== 'off')).toBe(true);
  });
  it('a part a hidden scene covers is the scene row, not a part that plays', () => {
    expect(byId['cue:v9']).toBeUndefined();
  });
  it('a part outside this copy\'s cut is left out', () => {
    expect(byId['cue:gone']).toBeUndefined();
  });
  it('timing: refined for ms/frame, safe-window, rough otherwise', () => {
    expect(byId['cue:w1'].timing).toBe('refined');
    expect(byId['cue:w2'].timing).toBe('safe-window');
  });
});

describe('reviewRows: what the resolver stands for is filtered, not playing (review 2026-11-21)', () => {
  const resolved = [
    // a subject piece: its id is the subject, its members in `cues`
    { id: 'sub-a', subject: 'sub-a', cues: ['s1', 's2'], category: 'sex_nudity_immodesty/x', label: 'Billboard', effect: 'blur', in: 50, out: 58, precision: 'ms' },
    // two bleeps merged into one tone keep the first id; mergedFrom names both
    { id: 'w2', category: 'language/profanity/damn', label: 'damn', effect: 'bleep', in: 80, out: 81, merged: true, mergedFrom: ['w2', 'w3'], precision: 'ms' },
    { id: 'v1', category: 'violence/gore', label: 'Gore', effect: 'full-blur', in: 70, out: 75, precision: 'ms' },
  ];
  const source = [
    { id: 's1', category: 'sex_nudity_immodesty/x', label: 'Billboard', in: 50, out: 55 },
    { id: 's2', category: 'sex_nudity_immodesty/x', label: 'Poster', in: 52, out: 58 },
    { id: 'w2', category: 'language/profanity/damn', label: 'damn', in: 80, out: 80.4 },
    { id: 'w3', category: 'language/profanity/damn', label: 'damn', in: 80.6, out: 81 },
    { id: 'v2', kind: 'visual', category: 'violence/mild', label: 'A shove under the gore blur', in: 71, out: 73 },
    { id: 'gone', category: 'language/profanity/hell', label: 'hell', in: 90, out: 90.5 },
    { id: 'k1', category: 'kissing/kiss', label: 'A kiss.', in: 95, out: 97 },
  ];
  const rows = reviewRows({ cues: resolved, source, override: { cueOverrides: { gone: { disabled: true } } } });
  const ids = rows.map((r) => r.id);
  it('subject members, merged tones and a covered picture cue are not "Plays" rows', () => {
    for (const id of ['cue:s1', 'cue:s2', 'cue:w3', 'cue:v2']) expect(ids).not.toContain(id);
    expect(rows.find((r) => r.id === 'subject:sub-a').members).toEqual(['s1', 's2']);
  });
  it('a playing part says why: removed by a verdict, or the settings', () => {
    expect(rows.find((r) => r.id === 'cue:gone')).toMatchObject({ acts: false, why: 'removed' });
    expect(rows.find((r) => r.id === 'cue:k1')).toMatchObject({ acts: false, why: 'settings' });
  });
});

describe('reviewRows: one moment tagged twice is one row (review 2026-11-21)', () => {
  it('merges same label, same span, same effect cue rows; members keep both', () => {
    const twin = (id) => ({ id, category: 'language/blasphemy/god', label: 'G*d', type: 'mute', effect: 'mute', in: 629.35, out: 630.6, precision: 'second-approx' });
    const rows = reviewRows({ cues: [twin('va1'), twin('va2')], source: [] });
    expect(rows).toHaveLength(1);
    expect(rows[0].members.sort()).toEqual(['va1', 'va2']);
  });
});

describe('reviewRows core: the edges a hand fix sets, inside the pads the row shows', () => {
  it('a saved nudge comes back exactly: a hand fix is never padded (owner, 2026-11-30)', async () => {
    const { resolveEffectiveCues } = await import('../../browser/content-filter/contentFilter.js');
    const edl = { timebase: { clock: 'vidangel' }, cues: [{ id: 'w1', in: 10, out: 10.5, precision: 'ms', category: 'language/profanity/damn', label: 'damn', effect: 'mute' }] };
    const override = { sync: { scale: 1, offsetSec: 0 }, cueOverrides: { w1: { startMs: 10000, endMs: 10500 } } };
    const resolved = resolveEffectiveCues({ edl, profile: {}, override });
    const [row] = reviewRows({ cues: resolved, source: edl.cues, override });
    expect(row.core).toEqual([10, 10.5]);
    expect(row.in).toBeCloseTo(10, 3);
    expect(row.out).toBeCloseTo(10.5, 3);
  });
});

describe('reviewRows: subtitle cues', () => {
  const sub = (o) => piece({
    source: 'subtitles', precision: 'srt-line', category: 'language/profanity/damn', label: 'damn', type: 'mute', effect: 'mute',
    in: 10, out: 12, confidence: 0.9, evidence: [{ at: 10, text: 'Well, damn.' }], subtitles: { pass: 'words', judged: 'agree' }, ...o,
  });
  const rowOf = (c) => reviewRows({ cues: [c], source: [c] }).find((r) => r.id === `cue:${c.id}`);
  it('a subtitle word Jev called innocent is unsure first', () => {
    const rows = reviewRows({ cues: [piece({ id: 'a', category: 'language/profanity/x', label: 'x', type: 'mute', effect: 'mute', in: 1, out: 2 }), sub({ id: 's1', in: 50, out: 51, subtitles: { pass: 'words', judged: 'innocent' } })], source: [] });
    expect(rows[0].id).toBe('cue:s1');
    expect(rows[0].unsure).toContain('subtitles-innocent');
  });
  it('an unjudged word is unsure', () => {
    expect(rowOf(sub({ id: 's2', subtitles: { pass: 'words', judged: 'unjudged' } })).unsure).toContain('subtitles-unjudged');
  });
  it('a 0.65 situation is unsure, a 0.9 one is not', () => {
    const sit = { pass: 'situations', judged: 'agree' };
    expect(rowOf(sub({ id: 's3', confidence: 0.65, subtitles: sit })).unsure).toContain('subtitles-unsure');
    expect(rowOf(sub({ id: 's4', confidence: 0.9, subtitles: sit })).unsure).toEqual([]);
  });
  it('subtitle rows carry their evidence; VidAngel rows carry none', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ at: i, text: `l${i}` })).concat([{ at: 0, text: 'dup' }]);
    expect(rowOf(sub({ id: 's5', evidence: many })).evidence).toEqual(many.slice(0, 6));
    expect(rowOf(sub({ id: 's6' })).evidence).toEqual([{ at: 10, text: 'Well, damn.' }]);
    const plain = reviewRows({ cues, refined, override, refineReview }).find((r) => r.id === 'cue:w1');
    expect('evidence' in plain).toBe(false);
  });
  it('REVIEW_ROWS_VERSION is 8', () => { expect(REVIEW_ROWS_VERSION).toBe(8); });
  it('a listed word Jev calls childish still resolves to the list\'s group, stays muted, and its row is unsure', async () => {
    const { resolveEffectiveCues } = await import('../../browser/content-filter/contentFilter.js');
    const { wordCue } = await import('../../server/domain/content-filter/subtitleCues.mjs');
    const hit = { cueId: 'srt10000_0', token: 'damn', leaf: 'damn', group: 'profanity', category: 'language/profanity/damn', severity: 'medium', in: 10, out: 10.4 };
    const cue = wordCue(hit, { start: 10, end: 12, text: 'Well, damn.' }, { category: 'childish', categoryConfidence: 0.95, severity: 'low' }, { minConfidence: 0.75 });
    const edl = { source: 'subtitles', cues: [cue] };
    // The family profile lets childish words play and mutes profanity.
    const profile = { categories: { 'language/profanity': { effect: 'mute' }, 'language/childish': { effect: 'off' } } };
    const resolved = resolveEffectiveCues({ edl, profile, override: {} });
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({ category: 'language/profanity/damn', effect: 'mute' });
    const [row] = reviewRows({ cues: resolved, source: edl.cues });
    expect(row).toMatchObject({ group: 'profanity', acts: true, jevGroup: 'childish' });
    expect(row.unsure).toContain('subtitles-differs');
  });
  it('the unsure line follows the household minConfidence', () => {
    const c = sub({ id: 's7', confidence: 0.8, subtitles: { pass: 'situations' } });
    expect(rowOf(c).unsure).toEqual([]);
    expect(reviewRows({ cues: [c], source: [c], minConfidence: 0.85 }).find((r) => r.id === 'cue:s7').unsure).toContain('subtitles-unsure');
  });
});
