// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { REPLAY_MAX_AGE_MS, maxReplayAgeMs, isStaleReplay } from './scanReplayPolicy.mjs';

const MIN = 60_000;

describe('scan replay age policy', () => {
  it('lets a record-keeping scan act up to ten minutes late', () => {
    for (const ns of ['book', 'worksheet', 'school-record', 'product']) {
      expect(maxReplayAgeMs(ns)).toBe(10 * MIN);
      expect(isStaleReplay(ns, 10 * MIN)).toBe(false);
      expect(isStaleReplay(ns, 10 * MIN + 1)).toBe(true);
    }
  });

  it('refuses a late play/command or live school token after 30 s: nobody is waiting at the screen any more', () => {
    for (const ns of ['content', 'command', 'school']) {
      expect(isStaleReplay(ns, 30_000)).toBe(false);
      expect(isStaleReplay(ns, 30_001)).toBe(true);
    }
  });

  it('gives a bank redemption one minute and a scale composition card two', () => {
    expect(isStaleReplay('economy', MIN)).toBe(false);
    expect(isStaleReplay('economy', MIN + 1)).toBe(true);
    expect(isStaleReplay('nutrition', 2 * MIN)).toBe(false);
    expect(isStaleReplay('nutrition', 2 * MIN + 1)).toBe(true);
  });

  it('treats an unlisted namespace as a live action (30 s)', () => {
    expect(maxReplayAgeMs('something-new')).toBe(30_000);
    expect(isStaleReplay('something-new', 31_000)).toBe(true);
  });

  it('never calls a fresh scan stale, whatever its namespace', () => {
    for (const ns of Object.keys(REPLAY_MAX_AGE_MS)) {
      expect(isStaleReplay(ns, 0)).toBe(false);
      expect(isStaleReplay(ns, undefined)).toBe(false);
      expect(isStaleReplay(ns, null)).toBe(false);
      expect(isStaleReplay(ns, Number.NaN)).toBe(false);
    }
  });
});

describe('replay class', () => {
  it('splits school by prefix: sch:r1: is a record, every other sch: token is live', async () => {
    const { replayClassOf } = await import('./scanReplayPolicy.mjs');
    expect(replayClassOf('school', 'sch:r1:abc')).toBe('school-record');
    expect(replayClassOf('school', 'sch:select_unit:u1')).toBe('school');
    expect(replayClassOf('book', 'sch:r1:abc')).toBe('book');
  });
});
