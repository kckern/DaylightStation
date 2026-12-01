import { describe, it, expect } from 'vitest';
import { normalizePlayContext } from './playContext.mjs';

describe('normalizePlayContext', () => {
  it('keeps the known facts and nothing else', () => {
    expect(normalizePlayContext({
      surface: 'media', initiation: 'picked',
      entry: { point: 'home', section: 'carry-on', position: 2 },
      launchedFrom: { kind: 'list', id: 'menu:fhe', name: 'Family Home Evening' },
      tags: ['development'], junk: 1,
    })).toEqual({
      surface: 'media', initiation: 'picked',
      entry: { point: 'home', section: 'carry-on', position: 2 },
      launchedFrom: { kind: 'list', id: 'menu:fhe', name: 'Family Home Evening' },
      tags: ['development'],
    });
  });

  it('drops an unknown surface or initiation instead of storing a guess', () => {
    expect(normalizePlayContext({ surface: 'netflix', initiation: 'vibes', tags: ['ok'] })).toEqual({ tags: ['ok'] });
  });

  it('bounds strings, de-duplicates tags and rejects malformed ones', () => {
    const out = normalizePlayContext({
      surface: 'fitness',
      launchedFrom: { kind: 'workout', name: 'x'.repeat(200) },
      tags: ['development', 'development', 'Has Space', '', 7],
    });
    expect(out.launchedFrom.name).toHaveLength(64);
    expect(out.tags).toEqual(['development']);
  });

  it('is null for nothing usable', () => {
    for (const v of [null, undefined, 'media', [], {}, { surface: 'nope' }]) expect(normalizePlayContext(v)).toBeNull();
  });

  it('needs an id or a name for launchedFrom, and a known point for entry', () => {
    expect(normalizePlayContext({ surface: 'media', launchedFrom: { kind: 'list' }, entry: { point: 'moon' } })).toEqual({ surface: 'media' });
  });

  it('keeps the audience as de-duplicated household user ids, at most 8', () => {
    expect(normalizePlayContext({ surface: 'piano', audience: ['test-learner', 'test-learner', 'learner_2'] })).toEqual({ surface: 'piano', audience: ['test-learner', 'learner_2'] });
    const many = Array.from({ length: 12 }, (_, i) => `kid${i}`);
    expect(normalizePlayContext({ audience: many }).audience).toEqual(many.slice(0, 8));
  });

  it('drops malformed audience entries and omits an empty audience', () => {
    expect(normalizePlayContext({ surface: 'fitness', audience: ['Pupil', '', ' test-learner', 'x'.repeat(33), 7, null, '-a', 'ok'] })).toEqual({ surface: 'fitness', audience: ['ok'] });
    expect(normalizePlayContext({ surface: 'fitness', audience: ['Bad Id'] })).toEqual({ surface: 'fitness' });
    expect(normalizePlayContext({ surface: 'fitness', audience: 'test-learner' })).toEqual({ surface: 'fitness' });
  });

  it('drops a whitespace-only audience entry', () => {
    expect(normalizePlayContext({ surface: 'piano', audience: ['   ', 'test-learner'] })).toEqual({ surface: 'piano', audience: ['test-learner'] });
  });

  it('a context holding only an audience is not null', () => {
    expect(normalizePlayContext({ audience: ['test-learner'] })).toEqual({ audience: ['test-learner'] });
  });

  describe('boundaries', () => {
    it('entry.position: 999 kept; 1000, -1 and 2.5 become null', () => {
      const pos = (position) => normalizePlayContext({ entry: { point: 'home', position } }).entry.position;
      expect(pos(999)).toBe(999);
      expect(pos(1000)).toBeNull();
      expect(pos(-1)).toBeNull();
      expect(pos(2.5)).toBeNull();
    });

    it('tags: 9 distinct give the first 8; a duplicate is removed before the cap', () => {
      const nine = Array.from({ length: 9 }, (_, i) => `t${i}`);
      expect(normalizePlayContext({ tags: nine }).tags).toEqual(nine.slice(0, 8));
      const eight = nine.slice(0, 8);
      expect(normalizePlayContext({ tags: [...eight.slice(0, 1), ...eight.slice(0, 1), ...eight.slice(1)] }).tags).toEqual(eight);
    });

    it('tags: 32 characters kept, 33 rejected', () => {
      const t32 = 'a'.repeat(32);
      expect(normalizePlayContext({ tags: [t32, 'a'.repeat(33)] }).tags).toEqual([t32]);
    });

    it('launchedFrom: a 64-character name is kept whole; a 97-character id is cut to 96', () => {
      const name = 'n'.repeat(64);
      const out = normalizePlayContext({ launchedFrom: { kind: 'list', id: 'i'.repeat(97), name } });
      expect(out.launchedFrom.name).toBe(name);
      expect(out.launchedFrom.id).toBe('i'.repeat(96));
    });

    it('a whitespace-only entry.section or launchedFrom.kind becomes null', () => {
      const out = normalizePlayContext({ entry: { point: 'home', section: '   ' }, launchedFrom: { kind: '  ', id: 'menu:fhe' } });
      expect(out.entry.section).toBeNull();
      expect(out.launchedFrom.kind).toBeNull();
    });

    it('audience: 9 distinct ids give the first 8; a duplicate is removed before the cap', () => {
      const nine = Array.from({ length: 9 }, (_, i) => `u${i}`);
      expect(normalizePlayContext({ audience: nine }).audience).toEqual(nine.slice(0, 8));
      const eight = nine.slice(0, 8);
      expect(normalizePlayContext({ audience: [eight[0], ...eight] }).audience).toEqual(eight);
    });

    it('a 10,000-entry tags array still yields 8 tags', () => {
      const many = Array.from({ length: 10_000 }, (_, i) => `t${i}`);
      expect(normalizePlayContext({ tags: many }).tags).toEqual(many.slice(0, 8));
    });

    it('only the first 64 entries of tags and audience are considered', () => {
      const junk = Array.from({ length: 64 }, () => 'NOT A TAG');
      expect(normalizePlayContext({ tags: [...junk, 'late'], audience: [...junk, 'late'] })).toBeNull();
    });

    it('audience: a 32-character id kept, 33 rejected', () => {
      const u32 = 'u'.repeat(32);
      expect(normalizePlayContext({ audience: [u32, 'u'.repeat(33)] }).audience).toEqual([u32]);
    });
  });
});

