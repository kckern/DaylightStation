// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { validateSessionSnapshot, createIdleSessionSnapshot } from './shapes.mjs';

const ok = { contentId: 'plex:1', on: true, profile: 'family', level: 'machine', part: '9' };
const snap = () => createIdleSessionSnapshot({ sessionId: 's', ownerId: 'dev' });

describe('snapshot.filter', () => {
  it('accepts a valid filter, null profile/part, and an absent field', () => {
    expect(validateSessionSnapshot(snap()).valid).toBe(true);
    expect(validateSessionSnapshot({ ...snap(), filter: ok }).valid).toBe(true);
    expect(validateSessionSnapshot({ ...snap(), filter: { ...ok, profile: null, part: null, level: 'none' } }).valid).toBe(true);
    expect(validateSessionSnapshot({ ...snap(), filter: null }).valid).toBe(true);
  });

  it('rejects malformed filters', () => {
    for (const bad of [{ contentId: 'plex:1', on: 'yes' }, { ...ok, level: 'gold' }, { ...ok, contentId: 5 }, { ...ok, profile: 3 }, { ...ok, part: 9 }, 'x']) {
      const r = validateSessionSnapshot({ ...snap(), filter: bad });
      expect(r.valid).toBe(false);
      expect(r.errors.join(' ')).toMatch(/filter/);
    }
  });
});
