import { describe, expect, it } from 'vitest';
import { isHouseholdFilm, isHandPart, handPartsOf, householdCertification, HAND_SOURCE } from './householdFilm.mjs';
import { readiness } from '../../application/content-filter/readiness.mjs';
import { filmStage } from './filmStage.mjs';
import { filmStatus, NEXT_ACTIONS } from './filmStatus.mjs';
import { filterDigest } from './filterDigest.mjs';

const part = (id = 'hand-a', extra = {}) => ({ id, source: HAND_SOURCE, kind: 'speech', category: 'language/profanity', label: 'damn', in: 10, out: 10.6, precision: 'ms', effect: 'mute', ...extra });
const householdEdl = { contentId: 'plex:1', source: 'household', cues: [] };

describe('household films (hand-added parts)', () => {
  it('knows a household film and its hand parts', () => {
    expect(isHouseholdFilm(householdEdl)).toBe(true);
    expect(isHouseholdFilm({ source: 'vidangel' })).toBe(false);
    expect(isHandPart(part())).toBe(true);
    expect(isHandPart({ source: 'srt' })).toBe(false);
    expect(handPartsOf({ addCues: [part(), { id: 'srt-1', source: 'srt' }] }).map((c) => c.id)).toEqual(['hand-a']);
    expect(handPartsOf(null)).toEqual([]);
  });

  it('a household film with no hand parts certifies none (an empty certify would pass)', () => {
    expect(householdCertification({}, { at: null }).level).toBe('none');
    expect(householdCertification({ addCues: [{ id: 'srt-1', source: 'srt', in: 1, out: 2 }] }, { at: null }).level).toBe('none');
  });

  it('one hand part makes it machine-certified; a stored sign-off makes it parent', () => {
    expect(householdCertification({ addCues: [part()] }, { at: '2026-11-30' }).level).toBe('machine');
    const signed = householdCertification({ addCues: [part()], certification: { parent: { by: 'admin', at: 't' } } }, { at: null });
    expect(signed.level).toBe('parent');
    expect(signed.parent).toEqual({ by: 'admin', at: 't' });
  });

  it('readiness: a household film filters once it has a part (ruling 1)', () => {
    expect(readiness(householdEdl, {}, { addCues: [part()] }).ready).toBe(true);
    expect(readiness(householdEdl, {}, {}).ready).toBe(false);
    expect(readiness(householdEdl, {}, null).level).toBe('none');
  });

  it('stage: a household film skips the refined and scenes gates', () => {
    expect(filmStage({ household: true, audit: { ok: true, fresh: true }, certificationLevel: 'machine' })).toBe('machine');
    expect(filmStage({ household: true })).toBe('audited');
    expect(filmStage({ household: true, job: { status: 'running' } })).toBe('running');
  });

  it('status: add-parts while it has none, then the review path', () => {
    expect(NEXT_ACTIONS).toContain('add-parts');
    const empty = filmStatus({ household: true, handParts: 0 });
    expect(empty.next).toBe('add-parts');
    expect(empty.filters).toEqual({ present: true, parts: 0 });
    expect(empty.household).toBe(true);
    expect(filmStatus({ household: true, handParts: 2, audit: { fresh: true }, certificationLevel: 'machine', rowsOpen: 1 }).next).toBe('review');
    expect(filmStatus({ household: true, handParts: 2, audit: null }).next).toBe('checking');
  });

  it('a household sign-off does not make the audit stale', () => {
    const ov = { contentId: 'plex:1', addCues: [part()] };
    expect(filterDigest({ refined: null, override: { ...ov, certification: { parent: { by: 'a', at: 't' } } } }))
      .toBe(filterDigest({ refined: null, override: ov }));
  });
});
