import { describe, expect, it } from 'vitest';
import { createSettle } from './settle.mjs';

function rig(options = {}) {
  let t = 1000;
  const clock = { now: () => t, advance: (ms) => { t += ms; }, at: () => t };
  const settle = createSettle({ now: clock.now, ...options });
  return { settle, clock };
}
const words = (target, actual, reason) => `MIDI didn't ${target ? 'connect' : 'disconnect'}${reason ? `: ${reason}` : ''}`;

describe('createSettle', () => {
  it('starts idle and shows the actual', () => {
    const { settle, clock } = rig();
    expect(settle.view()).toMatchObject({ phase: 'idle', target: undefined });
    expect(settle.reading({ value: false, startedAt: clock.at() })).toBe('idle');
    expect(settle.view().actual).toBe(false);
  });

  it('shows the target while pending', () => {
    const { settle } = rig();
    settle.open(true, { words });
    expect(settle.view()).toMatchObject({ phase: 'pending', target: true });
  });

  it('ignores a reading that started before the accept, even if it matches', () => {
    const { settle, clock } = rig();
    const token = settle.open(true, { words });
    const startedAt = clock.at();
    clock.advance(200);
    settle.accepted(token, clock.at());
    expect(settle.reading({ value: true, startedAt })).toBe('pending');
    clock.advance(10000);
    // A stale differing reading neither contradicts...
    expect(settle.reading({ value: false, startedAt })).toBe('pending');
    expect(settle.view().phase).toBe('pending');
  });

  it('ignores every reading before the accept arrives', () => {
    const { settle, clock } = rig();
    settle.open(true, { words });
    clock.advance(5000);
    expect(settle.reading({ value: true, startedAt: clock.at() })).toBe('pending');
  });

  it('closes on a fresh matching reading', () => {
    const { settle, clock } = rig();
    const token = settle.open(true, { words });
    settle.accepted(token, clock.at());
    clock.advance(800);
    expect(settle.reading({ value: true, startedAt: clock.at() })).toBe('closed');
    expect(settle.view()).toMatchObject({ phase: 'idle', actual: true });
  });

  it('uses the caller\'s matches predicate (tolerance)', () => {
    const { settle, clock } = rig();
    const token = settle.open(40, { matches: (target, actual) => Math.abs(target - actual) <= 2 });
    settle.accepted(token, clock.at());
    expect(settle.reading({ value: 42, startedAt: clock.at() })).toBe('closed');
  });

  it('keeps a fresh differing reading pending inside the first 4 s after accept', () => {
    const { settle, clock } = rig();
    const token = settle.open(true, { words });
    settle.accepted(token, clock.at());
    clock.advance(3999);
    expect(settle.reading({ value: false, startedAt: clock.at() })).toBe('pending');
  });

  it('contradicts on a fresh differing reading started at accept + 4 s, with words for 4 s', () => {
    const { settle, clock } = rig();
    const token = settle.open(true, { words });
    settle.accepted(token, clock.at());
    clock.advance(4000);
    expect(settle.reading({ value: false, startedAt: clock.at() })).toBe('contradicted');
    expect(settle.view()).toMatchObject({ phase: 'contradicted', target: true, actual: false, words: "MIDI didn't connect" });
    clock.advance(3999);
    expect(settle.view().phase).toBe('contradicted');
    clock.advance(1);
    expect(settle.view()).toMatchObject({ phase: 'idle', actual: false });
    expect(settle.view().words).toBeUndefined();
  });

  it('contradictAfterMs: Infinity keeps a differing reading pending until the window closes', () => {
    const { settle, clock } = rig();
    const token = settle.open(true, { words, contradictAfterMs: Infinity });
    settle.accepted(token, clock.at());
    clock.advance(10000);
    expect(settle.reading({ value: false, startedAt: clock.at() })).toBe('pending');
    clock.advance(5000);
    expect(settle.reading({ value: false, startedAt: clock.at() })).toBe('contradicted');
  });

  it('contradicts at once on an explicit error with the device\'s reason', () => {
    const { settle, clock } = rig();
    const token = settle.open(true, { words });
    settle.accepted(token, clock.at());
    clock.advance(500);
    expect(settle.reading({ value: false, startedAt: clock.at(), error: 'Pair the audio device first' })).toBe('contradicted');
    expect(settle.view().words).toBe("MIDI didn't connect: Pair the audio device first");
    expect(settle.view().reason).toBe('Pair the audio device first');
  });

  it('a stale error reading never contradicts', () => {
    const { settle, clock } = rig();
    const token = settle.open(true, { words });
    const startedAt = clock.at();
    clock.advance(100);
    settle.accepted(token, clock.at());
    expect(settle.reading({ value: false, startedAt, error: 'old' })).toBe('pending');
  });

  it('times out after 15 s with words, even with no reading', () => {
    const { settle, clock } = rig();
    const token = settle.open(true, { words });
    settle.accepted(token, clock.at());
    clock.advance(14999);
    expect(settle.view().phase).toBe('pending');
    clock.advance(1);
    expect(settle.view()).toMatchObject({ phase: 'contradicted', words: "MIDI didn't connect" });
  });

  it('a timeout with a fresh differing reading still contradicts within the window', () => {
    const { settle, clock } = rig();
    settle.open(true, { words });
    clock.advance(15000);
    expect(settle.reading({ value: false, startedAt: clock.at() })).toBe('contradicted');
  });

  it('waits 30 s while the device reports busy', () => {
    const { settle, clock } = rig();
    const token = settle.open(true, { words });
    settle.accepted(token, clock.at());
    clock.advance(1000);
    expect(settle.reading({ value: false, startedAt: clock.at(), busy: true })).toBe('pending');
    clock.advance(15000);
    expect(settle.view().phase).toBe('pending');
    clock.advance(14000);
    expect(settle.view().phase).toBe('contradicted');
  });

  it('a busy differing reading does not contradict', () => {
    const { settle, clock } = rig();
    const token = settle.open(true, { words });
    settle.accepted(token, clock.at());
    clock.advance(6000);
    expect(settle.reading({ value: false, startedAt: clock.at(), busy: true })).toBe('pending');
  });

  it('the newest open supersedes the older one; the older token\'s accept is ignored', () => {
    const { settle, clock } = rig();
    const first = settle.open(true, { words });
    clock.advance(300);
    const second = settle.open(false, { words });
    expect(second).not.toBe(first);
    settle.accepted(first, clock.at());
    expect(settle.view()).toMatchObject({ phase: 'pending', target: false });
    // first was never accepted for the live intent, so a reading cannot settle it yet
    expect(settle.reading({ value: false, startedAt: clock.at() })).toBe('pending');
    settle.accepted(second, clock.at());
    clock.advance(100);
    expect(settle.reading({ value: false, startedAt: clock.at() })).toBe('closed');
  });

  it('a superseding open clears contradiction words', () => {
    const { settle, clock } = rig();
    settle.open(true, { words });
    clock.advance(15000);
    expect(settle.view().phase).toBe('contradicted');
    settle.open(true, { words });
    expect(settle.view().phase).toBe('pending');
    expect(settle.view().words).toBeUndefined();
  });

  it('rejected() contradicts at once with the reason', () => {
    const { settle } = rig();
    const token = settle.open(true, { words });
    settle.rejected(token, 'Bluetooth permission required');
    expect(settle.view()).toMatchObject({ phase: 'contradicted', words: "MIDI didn't connect: Bluetooth permission required" });
  });

  it('reset() drops the intent and its words', () => {
    const { settle, clock } = rig();
    settle.open(true, { words });
    settle.reading({ value: false, startedAt: clock.at() });
    settle.reset();
    expect(settle.view()).toMatchObject({ phase: 'idle', target: undefined, actual: false });
  });

  it('without a words function falls back to a plain sentence', () => {
    const { settle } = rig();
    settle.open(true);
    settle.rejected(settle.open(true), undefined);
    expect(settle.view().words).toBe("That didn't take effect");
  });

  describe('staleMayClose (P2: a target already reached never moves its stamp)', () => {
    it('a stale matching reading closes', () => {
      const { settle, clock } = rig();
      const token = settle.open('on', { staleMayClose: true });
      const startedAt = clock.at() - 60000;
      settle.accepted(token, clock.at());
      expect(settle.reading({ value: 'on', startedAt })).toBe('closed');
    });

    it('closes even before the accept arrives', () => {
      const { settle, clock } = rig();
      settle.open('on', { staleMayClose: true });
      expect(settle.reading({ value: 'on', startedAt: clock.at() - 1 })).toBe('closed');
    });

    it('a stale differing reading still never contradicts', () => {
      const { settle, clock } = rig();
      const token = settle.open('on', { staleMayClose: true });
      settle.accepted(token, clock.at());
      clock.advance(10000);
      expect(settle.reading({ value: 'off', startedAt: clock.at() - 20000 })).toBe('pending');
    });
  });
});
