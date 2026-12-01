import { describe, it, expect } from 'vitest';
import { resolveEffectiveCues } from './contentFilter.js';
import { reviewRows } from '../../cli/contentfilter/reviewRows.mjs';
import { computeAudit } from '../../cli/contentfilter/auditCommand.mjs';
import { REVIEW_ROWS_VERSION } from '../../server/domain/content-filter/reviewRowsVersion.mjs';

// Hand-added parts (ops:docs/superpowers/specs/2026-11-30-content-filter-hand-added-parts-design.md):
// ruling 2, what you mark is what is hidden.
const hand = (o) => ({ id: 'hand-a', source: 'household', kind: 'speech', category: 'language/profanity', label: 'damn', precision: 'ms', effect: 'mute', ...o });
const profile = { categories: { language: { effect: 'mute' }, violence_blood_gore: { effect: 'full-blur' } }, treatments: { 'full-blur': { maxSec: 2 } } };
const edl = { cues: [] };
// A sync that would move a source cue by 5 s: hand parts are local and never move.
const override = (addCues, extra = {}) => ({ contentId: 'plex:1', sync: { offsetSec: 5, scale: 1 }, addCues, ...extra });

describe('hand-added parts in the resolver', () => {
  it('hides exactly the marked span: no pads, not synced', () => {
    const [c] = resolveEffectiveCues({ edl, profile, override: override([hand({ in: 10, out: 10.3 })]) });
    expect([c.in, c.out]).toEqual([10, 10.3]);
    expect([c.coreIn, c.coreOut]).toEqual([10, 10.3]);
    expect(c.hand).toBe(true);
    expect(c.handFixed).toBe(true);
    expect(c.effect).toBe('mute');
  });

  it('a long spoken part keeps the chosen mute (no line/exchange skip-card)', () => {
    const [c] = resolveEffectiveCues({ edl, profile, override: override([hand({ in: 20, out: 26, label: 'a whole line of it' })]) });
    expect(c.effect).toBe('mute');
    expect([c.in, c.out]).toEqual([20, 26]);
  });

  it('a long on-screen blur stays a blur (not turned into a hidden picture)', () => {
    const cues = resolveEffectiveCues({ edl, profile, override: override([hand({ kind: 'visual', category: 'violence_blood_gore/graphic', label: 'fight', effect: 'blur', in: 30, out: 40 })]) });
    expect(cues).toHaveLength(1);
    expect(cues[0].effect).toBe('full-blur');
    expect([cues[0].in, cues[0].out]).toEqual([30, 40]);
  });

  it('a draft part ($add) plays as it will once saved', () => {
    const cues = resolveEffectiveCues({ edl, profile, override: override([]), drafts: { $add: [hand({ id: 'hand-draft', in: 50, out: 50.6 })] } });
    expect(cues.map((c) => [c.id, c.in, c.out])).toEqual([['hand-draft', 50, 50.6]]);
  });

  it('a timing draft on a saved hand part replaces its span exactly', () => {
    const [c] = resolveEffectiveCues({ edl, profile, override: override([hand({ in: 10, out: 10.3 })]), drafts: { 'hand-a': [9.9, 10.5] } });
    expect([c.in, c.out]).toEqual([9.9, 10.5]);
  });
});

describe('a hand part over an existing picture part keeps its own row', () => {
  const va = { cues: [{ id: 'va1', type: 'skip', category: 'violence_blood_gore/graphic', label: 'fight', in: 100, out: 104, precision: 'ms' }] };
  const prof = { categories: { violence_blood_gore: { effect: 'full-blur' } } };
  it.each(['blur', 'full-blur', 'blackout', 'skip'])('%s over a full-blur cue', (effect) => {
    const ov = { addCues: [hand({ id: 'hand-abc', kind: 'visual', category: 'violence_blood_gore/gore', label: 'blood', in: 101, out: 106, effect })] };
    const cues = resolveEffectiveCues({ edl: va, profile: prof, override: ov });
    const rows = reviewRows({ cues, source: [...va.cues, ...ov.addCues], refined: va, override: ov });
    const mine = rows.find((r) => r.id === 'cue:hand-abc');
    expect(mine).toMatchObject({ hand: true, members: ['hand-abc'], in: 101, out: 106 });
    for (const r of rows.filter((x) => x.id !== 'cue:hand-abc')) {
      expect(r.members).not.toContain('hand-abc');
      expect(r.hand).toBe(false);
    }
  });
  it('a hand blur under a stronger cue-list piece stays whole, and the audit reports no stacking', () => {
    const ov = { addCues: [hand({ id: 'hand-abc', kind: 'visual', category: 'violence_blood_gore/gore', label: 'blood', in: 101, out: 103, effect: 'blur' })] };
    const strong = { categories: { violence_blood_gore: { effect: 'skip' } } };
    const cues = resolveEffectiveCues({ edl: va, profile: strong, override: ov });
    const rows = reviewRows({ cues, source: [...va.cues, ...ov.addCues], refined: va, override: ov });
    expect(rows.find((r) => r.id === 'cue:hand-abc')).toMatchObject({ hand: true, in: 101, out: 103 });
    expect(computeAudit({ edl: va, profile: strong, override: ov }).checks.pictureOverlap.ok).toBe(true);
  });
});

describe('hand rows in the review list', () => {
  it('rows version 6 carries hand: true, and the row is the marked span', () => {
    expect(REVIEW_ROWS_VERSION).toBe(6);
    const ov = override([hand({ in: 10, out: 10.3 })]);
    const cues = resolveEffectiveCues({ edl, profile, override: ov });
    const [row] = reviewRows({ cues, source: ov.addCues, refined: edl, override: ov });
    expect(row).toMatchObject({ id: 'cue:hand-a', hand: true, in: 10, out: 10.3, core: [10, 10.3], acts: true, timing: 'refined', members: ['hand-a'] });
  });

  it('a hand part switched off is a plays row, still hand', () => {
    const ov = override([hand({ in: 10, out: 10.3 })], { cueOverrides: { 'hand-a': { disabled: true } } });
    const rows = reviewRows({ cues: resolveEffectiveCues({ edl, profile, override: ov }), source: ov.addCues, refined: edl, override: ov });
    expect(rows[0]).toMatchObject({ id: 'cue:hand-a', acts: false, hand: true, in: 10, out: 10.3 });
  });

  it('the audit of a household film certifies from its parts', () => {
    const household = { contentId: 'plex:1', source: 'household', cues: [] };
    expect(computeAudit({ edl: household, profile, override: override([]) }).certification.level).toBe('none');
    expect(computeAudit({ edl: household, profile, override: override([hand({ in: 1, out: 2 })]) }).certification.level).toBe('machine');
  });
});
