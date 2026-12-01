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
});
