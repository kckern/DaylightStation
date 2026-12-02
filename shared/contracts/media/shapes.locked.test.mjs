import { describe, it, expect } from 'vitest';
import { validateSessionSnapshot, createIdleSessionSnapshot, LOCKABLE_CONTROLS } from './shapes.mjs';

const snap = (config) => {
  const s = createIdleSessionSnapshot({ sessionId: 's', ownerId: 'speaker-grey', now: new Date('2026-12-01T00:00:00Z') });
  return { ...s, config: { ...s.config, ...config } };
};

describe('SessionSnapshot config.locked', () => {
  it('is optional: a screen without it stays valid', () => {
    expect(validateSessionSnapshot(snap({})).valid).toBe(true);
  });

  it('accepts any subset of the fixed control names', () => {
    expect(validateSessionSnapshot(snap({ locked: [...LOCKABLE_CONTROLS] })).valid).toBe(true);
    expect(validateSessionSnapshot(snap({ locked: [] })).valid).toBe(true);
    expect(LOCKABLE_CONTROLS).toEqual(['shuffle', 'repeat', 'queueEdit', 'rate', 'subtitles', 'input']);
  });

  it('refuses a non-array or an unknown name', () => {
    expect(validateSessionSnapshot(snap({ locked: 'shuffle' })).errors).toContain('config.locked: array of control names');
    const r = validateSessionSnapshot(snap({ locked: ['shuffle', 'volume'] }));
    expect(r.valid).toBe(false);
    expect(r.errors[0]).toMatch(/^config\.locked\[1\]/);
  });
});
