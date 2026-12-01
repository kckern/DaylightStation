import { describe, it, expect } from 'vitest';
import {
  SUBTITLES_SOURCE, SUBTITLE_PASS_DEFAULTS, isSubtitlesFilm, passConfig, stretchesOf,
  wordCue, situationCue, mergeSituations, subtitleEdl,
} from './subtitleCues.mjs';
import { isHouseholdFilm } from './householdFilm.mjs';

const hit = { cueId: 'srt3000_2', token: 'hell', leaf: 'hell', group: 'profanity', category: 'language/profanity/hell',
  severity: 'low', in: 3.66, out: 3.71, lineIndex: 0 };
const line = { start: 3, end: 5, text: 'what the hell is that' };
const opts = { minConfidence: 0.75 };
const L = (start, end, text = `line at ${start}`) => ({ start, end, text });

describe('the subtitles source', () => {
  it('is a source and a clock', () => {
    expect(SUBTITLES_SOURCE).toBe('subtitles');
    expect(isSubtitlesFilm({ source: 'subtitles' })).toBe(true);
    expect(isSubtitlesFilm({ source: 'vidangel', timebase: { clock: 'subtitles' } })).toBe(true);
    expect(isSubtitlesFilm({ source: 'household' })).toBe(false);
    expect(isSubtitlesFilm(null)).toBe(false);
  });
});

describe('passConfig', () => {
  it('has the plan defaults', () => {
    expect(SUBTITLE_PASS_DEFAULTS).toEqual({
      linesPerBatch: 12, overlap: 2, maxBatches: 150, maxLinesPerBatch: 40, minPresent: 0.6, minConfidence: 0.75,
      maxWordChecks: 300, timeoutMs: 20000, retries: 1, maxUnreadShare: 0.5, mergeGapSec: 5,
    });
  });
  it('lays finite numbers from the household file over the defaults, nothing else', () => {
    const c = passConfig({ linesPerBatch: 8, minPresent: '0.9', retries: NaN, mergeGapSec: Infinity, extra: 3 });
    expect(c).toEqual({ ...SUBTITLE_PASS_DEFAULTS, linesPerBatch: 8 });
    expect(passConfig(null)).toEqual(SUBTITLE_PASS_DEFAULTS);
  });
  it('clamps the spend knobs to their ceilings', () => {
    expect(passConfig({ retries: 9, maxBatches: 5000, maxWordChecks: 99999, maxLinesPerBatch: 400 }))
      .toMatchObject({ retries: 3, maxBatches: 300, maxWordChecks: 500, maxLinesPerBatch: 60 });
    expect(passConfig({ retries: 3, maxBatches: 300, maxWordChecks: 500, maxLinesPerBatch: 60 }))
      .toMatchObject({ retries: 3, maxBatches: 300, maxWordChecks: 500, maxLinesPerBatch: 60 });
  });
});

describe('stretchesOf', () => {
  const lines = (n) => Array.from({ length: n }, (_, i) => L(i * 3, i * 3 + 2));
  it('cuts overlapping stretches of 12 by default', () => {
    expect(stretchesOf(lines(30), SUBTITLE_PASS_DEFAULTS)).toEqual([
      { index: 0, from: 0, to: 12 }, { index: 1, from: 10, to: 22 }, { index: 2, from: 20, to: 30 },
    ]);
  });
  it('grows the stretch for a long film and never passes maxBatches', () => {
    const s = stretchesOf(lines(3000), { ...SUBTITLE_PASS_DEFAULTS, maxBatches: 150 });
    expect(s).toHaveLength(150);
    expect(s.every((x) => x.to - x.from === 20)).toBe(true);
    expect(s[0].from).toBe(0);
    expect(s.at(-1).to).toBe(3000);
  });
  it('refuses a film whose stretches would pass maxLinesPerBatch', () => {
    expect(() => stretchesOf(lines(7000), SUBTITLE_PASS_DEFAULTS)).toThrow('too many subtitle lines');
  });
  it('stretchesOf with partial options uses the defaults', () => {
    expect(stretchesOf(lines(30), { maxBatches: 150 })).toEqual(stretchesOf(lines(30), SUBTITLE_PASS_DEFAULTS));
    expect(stretchesOf(lines(30))).toEqual(stretchesOf(lines(30), SUBTITLE_PASS_DEFAULTS));
  });
  it('a non-integer linesPerBatch is rejected or floored', () => {
    expect(passConfig({ linesPerBatch: 12.7, overlap: -1, maxBatches: 0, maxLinesPerBatch: 40.2, maxWordChecks: -5, retries: 1.5 }))
      .toEqual({ ...SUBTITLE_PASS_DEFAULTS, linesPerBatch: 12, maxLinesPerBatch: 40, retries: 1 });
    expect(passConfig({ overlap: 0, retries: 0 })).toMatchObject({ overlap: 0, retries: 0 });
    // Floored to 0, below the minimum of 1: the default stands.
    expect(stretchesOf(lines(30), { linesPerBatch: 0.5 })).toEqual(stretchesOf(lines(30), SUBTITLE_PASS_DEFAULTS));
    expect(stretchesOf(lines(30), { linesPerBatch: 10.9, overlap: 0 })[0]).toEqual({ index: 0, from: 0, to: 10 });
  });
  it('stretchesOf never loops forever', () => {
    for (const opts of [{ linesPerBatch: NaN }, { linesPerBatch: 'x' }, { maxBatches: 0 }, { overlap: 12 }, { overlap: NaN }, { linesPerBatch: 1, overlap: 5 }]) {
      let s = null;
      try { s = stretchesOf(lines(30), opts); } catch (e) { expect(e).toBeInstanceOf(Error); continue; }
      expect(s.length).toBeLessThanOrEqual(30);
      expect(s.at(-1).to).toBe(30);
    }
  });
  it('has no stretches for no lines, one for a few', () => {
    expect(stretchesOf([], SUBTITLE_PASS_DEFAULTS)).toEqual([]);
    expect(stretchesOf(lines(5), SUBTITLE_PASS_DEFAULTS)).toEqual([{ index: 0, from: 0, to: 5 }]);
  });
});

describe('wordCue', () => {
  it('is a subtitles mute at srt-line precision with its line as evidence', () => {
    const c = wordCue(hit, line, { category: 'profanity', categoryConfidence: 0.91, severity: 'medium' }, opts);
    expect(c).toMatchObject({
      id: 'srt3000_2', type: 'mute', channel: 'audio', source: 'subtitles', precision: 'srt-line', label: 'hell',
      category: 'language/profanity/hell', severity: 'medium', in: 3.66, out: 3.71, confidence: 0.91,
      subtitles: { pass: 'words', judged: 'agree' },
    });
    expect(c.evidence).toEqual([{ at: 3, text: 'what the hell is that' }]);
  });
  it('keeps a word Jev calls innocent, marked innocent, with the list category', () => {
    const c = wordCue(hit, line, { category: 'none', categoryConfidence: 0.95 }, opts);
    expect(c.subtitles.judged).toBe('innocent');
    expect(c.category).toBe('language/profanity/hell');
    expect(c.severity).toBe('low');
    expect(c.confidence).toBe(0.95);
  });
  it('a word Jev could not judge is unjudged with no confidence', () => {
    const c = wordCue(hit, line, null, opts);
    expect(c.confidence).toBeNull();
    expect(c.subtitles.judged).toBe('unjudged');
    expect(c.category).toBe('language/profanity/hell');
    expect(c.severity).toBe('low');
  });
  it("Jev's other group is noted at minConfidence or above, and never replaces the list's", () => {
    const sure = wordCue(hit, line, { category: 'blasphemy', categoryConfidence: 0.8, severity: 'low' }, opts);
    expect(sure.subtitles).toEqual({ pass: 'words', judged: 'differs', jevGroup: 'blasphemy' });
    // The household list decides the effect: a regrouped word can never be let play by Jev.
    expect(sure.category).toBe('language/profanity/hell');
    const unsure = wordCue(hit, line, { category: 'blasphemy', categoryConfidence: 0.5, severity: 'low' }, opts);
    expect(unsure.subtitles.judged).toBe('agree');
    expect(unsure.category).toBe('language/profanity/hell');
  });
});

describe('situationCue', () => {
  const lines = [L(10, 12, 'put the knife down'), L(13, 15, 'he hit him again'), L(30, 32, 'later that night')];
  it('spans the anchor line and its neighbours within 4 s', () => {
    const c = situationCue({ group: 'violence', leaf: 'violence_blood_gore/implied', anchor: 1, lines, probability: 0.82 });
    expect(c).toMatchObject({
      id: 'sit13000-violence', source: 'subtitles', type: 'skip', channel: 'both', precision: 'srt-line',
      category: 'violence_blood_gore/implied', label: 'Implied violence', in: 10, out: 15, confidence: 0.82,
      subtitles: { pass: 'situations' },
    });
    expect(c.evidence).toEqual([{ at: 10, text: 'put the knife down' }, { at: 13, text: 'he hit him again' }]);
  });
  it('a group with no leaves takes its own path and label', () => {
    const c = situationCue({ group: 'frightening', leaf: null, anchor: 2, lines, probability: 0.7 });
    expect(c).toMatchObject({ id: 'sit30000-frightening', category: 'frightening_intense', label: 'Frightening, intense', in: 30, out: 32 });
  });
  it('an unknown leaf falls back to the group', () => {
    const c = situationCue({ group: 'sex', leaf: 'kissing/kissing_normal', anchor: 0, lines, probability: 0.9 });
    expect(c).toMatchObject({ category: 'sex_any', label: 'Sex' });
  });
});

describe('mergeSituations', () => {
  const lines = [L(10, 12, 'a'), L(13, 15, 'b'), L(18, 20, 'c'), L(20.5, 22, 'd')];
  it('merges same-group cues that overlap or sit within mergeGapSec; another group stays apart', () => {
    const a = situationCue({ group: 'violence', leaf: 'violence_blood_gore/implied', anchor: 1, lines: lines.slice(0, 2), probability: 0.7 });
    const b = situationCue({ group: 'violence', leaf: 'violence_blood_gore/graphic', anchor: 0, lines: lines.slice(2), probability: 0.9 });
    const f = { ...situationCue({ group: 'frightening', anchor: 0, lines: [L(12, 14, 'e')], probability: 0.8 }) };
    expect([a.in, a.out, b.in, b.out]).toEqual([10, 15, 18, 22]);
    const out = mergeSituations([b, f, a], { mergeGapSec: 5 });
    expect(out).toHaveLength(2);
    const v = out.find((c) => c.category.startsWith('violence'));
    expect(v).toMatchObject({ id: a.id, in: 10, out: 22, confidence: 0.9, category: 'violence_blood_gore/graphic', label: 'Graphic violence' });
    expect(v.evidence.map((e) => e.at)).toEqual([10, 13, 18, 20.5]);
    expect(out.find((c) => c.category === 'frightening_intense')).toMatchObject({ in: 12, out: 14 });
  });
  it('keeps same-group cues apart past the gap, and leaves word cues alone', () => {
    const a = situationCue({ group: 'drugs', leaf: 'alcohol_or_drug_use/drugs_legal', anchor: 0, lines: [L(10, 12)], probability: 0.8 });
    const b = situationCue({ group: 'drugs', leaf: 'alcohol_or_drug_use/drugs_legal', anchor: 0, lines: [L(17.5, 19)], probability: 0.8 });
    const w = wordCue(hit, line, null, opts);
    const out = mergeSituations([a, b, w], { mergeGapSec: 5 });
    expect(out.map((c) => c.id)).toEqual([w.id, a.id, b.id]);
  });
  it('a merged confidence ignores missing ones, and stays null when none is known', () => {
    const a = { ...situationCue({ group: 'violence', anchor: 0, lines: [L(10, 12)], probability: 0.8 }), confidence: null };
    const b = { ...situationCue({ group: 'violence', anchor: 0, lines: [L(13, 15)], probability: 0.8 }), confidence: 0.4 };
    expect(mergeSituations([a, b], { mergeGapSec: 5 })[0].confidence).toBe(0.4);
    expect(mergeSituations([a, { ...b, confidence: null }], { mergeGapSec: 5 })[0].confidence).toBeNull();
  });
  it('dedupes evidence by time when overlapping stretches anchor the same line', () => {
    const a = situationCue({ group: 'violence', leaf: 'violence_blood_gore/implied', anchor: 1, lines: lines.slice(0, 2), probability: 0.8 });
    const b = situationCue({ group: 'violence', leaf: 'violence_blood_gore/implied', anchor: 0, lines: lines.slice(1, 2), probability: 0.8 });
    const [m] = mergeSituations([a, b], { mergeGapSec: 5 });
    expect(m.evidence.map((e) => e.at)).toEqual([10, 13]);
  });
});

describe('subtitleEdl', () => {
  const stream = { id: 77, language: 'en', codec: 'srt', label: 'English', forced: false, hearingImpaired: false };
  const base = { ratingKey: '123', title: 'Film A', year: 2001, runtimeSec: 5400, stream, lines: [L(1, 2), L(3, 4), L(5, 6)],
    stretches: { total: 1, read: 1, failed: 0 }, unread: [], linesPerBatch: 12, model: 'jev-test', at: '2026-12-01' };
  it('an empty result starts the film from scratch, with a subtitles note', () => {
    const edl = subtitleEdl({ ...base, cues: [] });
    expect(edl).toMatchObject({ contentId: 'plex:123', title: 'Film A', year: 2001, source: 'household', precision: 'ms',
      cues: [], sourceRef: { ratingKey: '123' }, runtimeUnalteredSec: 5400 });
    expect(edl.subtitles.lines).toBe(3);
    expect(isHouseholdFilm(edl)).toBe(true);
    expect(isSubtitlesFilm(edl)).toBe(false);
  });
  it('a result is a subtitles cue list with the full header and cues in time order', () => {
    const late = situationCue({ group: 'violence', leaf: 'violence_blood_gore/implied', anchor: 0, lines: [L(40, 42)], probability: 0.8 });
    const early = wordCue(hit, line, null, opts);
    const edl = subtitleEdl({ ...base, cues: [late, early], stretches: { total: 4, read: 3, failed: 1 }, unread: [{ in: 20, out: 30 }] });
    expect(edl).toMatchObject({ contentId: 'plex:123', source: 'subtitles', precision: 'srt-line', sourceRef: { ratingKey: '123' },
      runtimeUnalteredSec: 5400 });
    expect(edl.subtitles).toEqual({ streamId: 77, language: 'en', codec: 'srt', label: 'English', forced: false, hearingImpaired: false,
      lines: 3, stretches: { total: 4, read: 3, failed: 1 }, unread: [{ in: 20, out: 30 }], words: { read: true, why: null }, linesPerBatch: 12, model: 'jev-test', at: '2026-12-01' });
    expect(edl.cues.map((c) => c.id)).toEqual([early.id, late.id]);
    expect(isSubtitlesFilm(edl)).toBe(true);
  });
  it('an unread span keeps the reason the pass gave for it', () => {
    const edl = subtitleEdl({ ...base, cues: [wordCue(hit, line, null, opts)], unread: [{ in: 20, out: 30, reason: 'timeout' }, { in: 50, out: 60 }] });
    expect(edl.subtitles.unread).toEqual([{ in: 20, out: 30, reason: 'timeout' }, { in: 50, out: 60 }]);
  });
});

describe('subtitleEdl: the word pass in the header', () => {
  it('records whether the listed words were read, and why not', () => {
    expect(subtitleEdl({ ratingKey: '5', cues: [] }).subtitles.words).toEqual({ read: true, why: null });
    expect(subtitleEdl({ ratingKey: '5', cues: [], words: { read: false, why: 'fra subtitles' } }).subtitles.words).toEqual({ read: false, why: 'fra subtitles' });
  });
});

describe('passConfig: shares and times are range-checked', () => {
  it('keeps the default for a share outside 0..1 or a timeout outside 1-120 s', () => {
    const d = SUBTITLE_PASS_DEFAULTS;
    expect(passConfig({ minPresent: 1.5, minConfidence: -0.1, maxUnreadShare: 2, timeoutMs: 0 })).toMatchObject({
      minPresent: d.minPresent, minConfidence: d.minConfidence, maxUnreadShare: d.maxUnreadShare, timeoutMs: d.timeoutMs });
    expect(passConfig({ timeoutMs: 600000 }).timeoutMs).toBe(d.timeoutMs);
    expect(passConfig({ minPresent: 0.5, minConfidence: 0.9, maxUnreadShare: 0, timeoutMs: 30000 })).toMatchObject({
      minPresent: 0.5, minConfidence: 0.9, maxUnreadShare: 0, timeoutMs: 30000 });
  });
});
