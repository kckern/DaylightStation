import { describe, it, expect, vi } from 'vitest';
import {
  createIntent, createIntentStore, seekMatches, rateMatches, showsIntent,
  INTENT_SENT_MS, INTENT_TIMEOUT_MS, INTENT_BUFFERING_TIMEOUT_MS, INTENT_WORDS_MS,
} from './intent.js';

const seek = (onEvent = vi.fn()) => ({ onEvent, i: createIntent({ kind: 'seek', matches: seekMatches, onEvent }) });
const rate = (onEvent = vi.fn()) => ({ onEvent, i: createIntent({ kind: 'rate', matches: rateMatches, onEvent }) });
const types = (onEvent) => onEvent.mock.calls.map(([e]) => e.type);
// The screen's clock runs 1 h ahead of ours: stamps are only ever compared with stamps.
const SCREEN = 3_600_000;

describe('intent state machine', () => {
  it('is idle until a control is used, showing the actual', () => {
    const { i } = seek();
    i.report({ actual: 100, at: 0 });
    expect(i.view(0)).toMatchObject({ phase: 'idle', actual: 100, showIntent: false });
  });

  it('idle → sent (no cue) → pending after 300 ms, showing the intent', () => {
    const { i, onEvent } = seek();
    i.report({ actual: 100, at: 0 });
    i.open(600, 1000);
    expect(i.view(1000)).toMatchObject({ phase: 'sent', target: 600, showIntent: true });
    expect(i.view(1000 + INTENT_SENT_MS - 1).phase).toBe('sent');
    expect(i.view(1000 + INTENT_SENT_MS).phase).toBe('pending');
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'opened', control: 'seek', target: 600, actual: 100 }));
  });

  it('a fresh report within tolerance closes the gap (seek ±3 s)', () => {
    const { i, onEvent } = seek();
    i.open(600, 0);
    i.acknowledged(20, { appliedAt: SCREEN + 10 });
    i.report({ actual: 597.5, at: 1000, stamp: SCREEN + 900 });
    expect(i.view(1000)).toMatchObject({ phase: 'idle', actual: 597.5 });
    expect(onEvent).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'closed', target: 600, actual: 597.5, ms: 1000, outcome: 'matched' }));
  });

  it('a seek also closes on a report past the target by no more than the play since', () => {
    const { i } = seek();
    i.open(600, 0);
    i.acknowledged(20, { appliedAt: SCREEN });
    i.report({ actual: 609, at: 6000, stamp: SCREEN + 6000, ctx: { playing: true, rate: 1 } });
    expect(i.view(6000).phase).toBe('idle');
  });

  it('a report stamped before appliedAt neither closes nor contradicts it', () => {
    const { i, onEvent } = rate();
    i.open(1.5, 1000);
    i.acknowledged(1020, { appliedAt: SCREEN + 1010 });
    // The heartbeat already in flight when the command landed, arriving late.
    i.report({ actual: 1.5, at: 1100, stamp: SCREEN + 1000 });
    expect(i.view(1100).showIntent).toBe(true);
    i.report({ actual: 1, at: 9000, stamp: SCREEN + 1005 });
    expect(i.view(9000).phase).toBe('pending');
    expect(types(onEvent)).toEqual(['opened']);
  });

  it('a report before the ack arrives decides nothing', () => {
    const { i } = rate();
    i.open(1.5, 0);
    i.report({ actual: 1.5, at: 10, stamp: SCREEN + 10 });
    expect(i.view(10).showIntent).toBe(true);
  });

  it('a reconnect replay decides nothing', () => {
    const { i } = rate();
    i.open(1.5, 0);
    i.acknowledged(20, { appliedAt: SCREEN });
    i.report({ actual: 1.5, at: 100, stamp: SCREEN + 50, replay: true });
    expect(i.view(100).showIntent).toBe(true);
  });

  it('without appliedAt (an older screen), reports received after the ack count', () => {
    const { i } = rate();
    i.open(1.5, 0);
    i.acknowledged(20);
    i.report({ actual: 1.5, at: 15, stamp: SCREEN });
    expect(i.view(15).showIntent).toBe(true);
    i.report({ actual: 1.5, at: 600, stamp: SCREEN });
    expect(i.view(600).phase).toBe('idle');
  });

  it('the newest intent replaces the older one silently', () => {
    const { i, onEvent } = rate();
    i.open(1.25, 0);
    i.open(1.5, 200);
    expect(i.view(200)).toMatchObject({ phase: 'sent', target: 1.5 });
    i.acknowledged(220, { appliedAt: SCREEN });
    i.report({ actual: 1.25, at: 300, stamp: SCREEN + 100 }); // the older target: does not close the newer
    expect(i.view(300).showIntent).toBe(true);
    expect(types(onEvent)).toEqual(['opened', 'superseded', 'opened']);
    expect(onEvent.mock.calls[1][0]).toMatchObject({ target: 1.25, by: 1.5 });
  });

  it('a late answer to an older command does not land on the newer intent', () => {
    const { i } = rate();
    const first = i.open(1.25, 0);
    i.open(1.5, 100);
    i.refused(200, first);
    expect(i.view(200)).toMatchObject({ phase: 'sent', target: 1.5 });
    i.acknowledged(200, { token: first, appliedAt: SCREEN });
    i.report({ actual: 1, at: 9000, stamp: SCREEN + 9000 }); // would contradict had the old ack counted
    expect(i.view(9000).phase).toBe('pending');
  });

  it('buffering → catching-up, then closes when the screen settles on the target', () => {
    const { i } = seek();
    i.open(600, 0);
    i.acknowledged(20, { appliedAt: SCREEN });
    i.report({ actual: 100, at: 500, stamp: SCREEN + 500, buffering: true });
    expect(i.view(600).phase).toBe('catching-up');
    i.report({ actual: 600, at: 2000, stamp: SCREEN + 2000 });
    expect(i.view(2000).phase).toBe('idle');
  });

  it('times out after 15 s: shows the actual with words for 4 s, then idle', () => {
    const { i, onEvent } = seek();
    i.report({ actual: 100, at: 0 });
    i.open(600, 0);
    expect(i.view(INTENT_TIMEOUT_MS - 1).showIntent).toBe(true);
    expect(i.view(INTENT_TIMEOUT_MS)).toMatchObject({ phase: 'contradicted', reason: 'timeout', actual: 100, target: 600, showIntent: false });
    expect(i.view(INTENT_TIMEOUT_MS + INTENT_WORDS_MS - 1).phase).toBe('contradicted');
    expect(i.view(INTENT_TIMEOUT_MS + INTENT_WORDS_MS).phase).toBe('idle');
    expect(types(onEvent)).toEqual(['opened', 'timeout']);
  });

  it('times out after 30 s while buffering', () => {
    const { i } = seek();
    i.open(600, 0);
    i.acknowledged(20, { appliedAt: SCREEN });
    i.report({ actual: 100, at: 100, stamp: SCREEN + 100, buffering: true });
    expect(i.view(INTENT_TIMEOUT_MS + 1000).phase).toBe('catching-up');
    expect(i.view(INTENT_BUFFERING_TIMEOUT_MS - 1).phase).toBe('catching-up');
    expect(i.view(INTENT_BUFFERING_TIMEOUT_MS).phase).toBe('contradicted');
  });

  it('a fresh report that still differs 4 s after the ack contradicts', () => {
    const { i, onEvent } = rate();
    i.open(1.5, 0);
    i.acknowledged(20, { appliedAt: SCREEN });
    i.report({ actual: 1, at: 2000, stamp: SCREEN + 2000 }); // too soon to judge
    expect(i.view(2000).phase).toBe('pending');
    i.report({ actual: 1, at: 4020, stamp: SCREEN + 4000 });
    expect(i.view(4020)).toMatchObject({ phase: 'contradicted', reason: 'differs', actual: 1, target: 1.5 });
    expect(types(onEvent)).toEqual(['opened', 'contradicted']);
  });

  it('a refused ack contradicts at once', () => {
    const { i } = seek();
    i.report({ actual: 100, at: 0 });
    i.open(600, 0);
    i.refused(50);
    expect(i.view(50)).toMatchObject({ phase: 'contradicted', reason: 'refused', actual: 100 });
  });

  it('no ack: lost while the screen is unreachable, contradicted while it is reachable', () => {
    const a = seek().i;
    a.open(600, 0);
    a.unanswered(5000, { reachable: false });
    expect(a.view(5000)).toMatchObject({ phase: 'lost', showIntent: true });
    const b = seek().i;
    b.open(600, 0);
    b.unanswered(5000, { reachable: true });
    expect(b.view(5000)).toMatchObject({ phase: 'contradicted', reason: 'no-answer' });
  });

  it('lost while the screen cannot be reached: the clock waits for contact', () => {
    const { i } = seek();
    i.open(600, 0);
    i.connection(false, 1000);
    expect(i.view(1000)).toMatchObject({ phase: 'lost', target: 600, showIntent: true });
    expect(i.view(60_000).phase).toBe('lost'); // no timeout while lost
    i.connection(true, 60_000);
    expect(i.view(60_000).phase).toBe('pending');
    // 1 s spent before contact was lost; 14 s remain
    expect(i.view(60_000 + INTENT_TIMEOUT_MS - 1000 - 1).phase).toBe('pending');
    expect(i.view(60_000 + INTENT_TIMEOUT_MS - 1000).phase).toBe('contradicted');
  });

  it('changed elsewhere: shows the actual and who, for 4 s', () => {
    const { i, onEvent } = rate();
    i.open(1.5, 0);
    i.changedElsewhere({ actual: 2, origin: { kind: 'remote', name: 'the TV remote' }, at: 500 });
    expect(i.view(500)).toMatchObject({ phase: 'changed-elsewhere', actual: 2, origin: { name: 'the TV remote' }, showIntent: false });
    expect(i.view(4500).phase).toBe('idle');
    expect(onEvent).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'closed', outcome: 'changed-elsewhere' }));
  });

  it('a new intent ends the words of an old one', () => {
    const { i } = rate();
    i.open(1.5, 0);
    i.view(INTENT_TIMEOUT_MS);
    i.open(2, INTENT_TIMEOUT_MS + 100);
    expect(i.view(INTENT_TIMEOUT_MS + 100)).toMatchObject({ phase: 'sent', target: 2 });
  });

  it('showsIntent names the phases that draw the intent', () => {
    expect(['sent', 'pending', 'catching-up', 'lost'].every(showsIntent)).toBe(true);
    expect(['idle', 'contradicted', 'changed-elsewhere'].some(showsIntent)).toBe(false);
  });
});

describe('tolerances', () => {
  it('seek: ±3 s, plus the play since the intent while playing', () => {
    expect(seekMatches(603, 600)).toBe(true);
    expect(seekMatches(603.1, 600)).toBe(false);
    expect(seekMatches(596.9, 600)).toBe(false);
    expect(seekMatches(610, 600, { elapsedMs: 5000, rate: 1.5, playing: true })).toBe(true);
    expect(seekMatches(610, 600, { elapsedMs: 5000, rate: 1.5, playing: false })).toBe(false);
  });
  it('speed: equal', () => {
    expect(rateMatches(1.5, 1.5)).toBe(true);
    expect(rateMatches(1.25, 1.5)).toBe(false);
  });
});

describe('intent store', () => {
  function fakeFleet() {
    const subs = new Map();
    const entries = new Map();
    return {
      getEntry: (id) => entries.get(id) ?? null,
      subscribeDevice: (id, fn) => {
        if (!subs.has(id)) subs.set(id, new Set());
        subs.get(id).add(fn);
        return () => subs.get(id).delete(fn);
      },
      push(id, entry) {
        entries.set(id, entry);
        for (const fn of subs.get(id) ?? []) fn(entry);
      },
    };
  }
  const rateSpec = (value, send) => ({
    value, send, read: (s) => s.config?.playbackRate, matches: rateMatches,
    words: {
      pending: ({ value: v }) => `Setting speed to ${v}×…`,
      contradicted: ({ screen }) => `${screen} didn't change speed`,
    },
  });

  it('shows the intent across every reader of a device, closes on a fresh matching report, and logs', async () => {
    let now = 0;
    const log = vi.fn();
    const fleet = fakeFleet();
    fleet.push('tv', { snapshot: { config: { playbackRate: 1 } }, reportedAt: SCREEN });
    const store = createIntentStore({ fleetStore: fleet, nameOf: () => 'Office', log, nowFn: () => now, setIntervalFn: () => 1, clearIntervalFn: () => {} });
    const seen = vi.fn();
    store.subscribe('tv', seen);
    await store.open('tv', 'rate', rateSpec(1.5, async () => ({ ok: true, appliedAt: new Date(SCREEN + 5).toISOString() })));
    expect(store.view('tv', 'rate')).toMatchObject({ state: 'sent', value: 1.5, cue: null });
    now = 400; store.refresh('tv');
    expect(store.view('tv', 'rate')).toMatchObject({ state: 'pending', value: 1.5, cue: 'Setting speed to 1.5×…' });
    expect(store.valueOr('tv', 'rate', 1)).toBe(1.5);
    fleet.push('tv', { snapshot: { config: { playbackRate: 1 } }, reportedAt: new Date(SCREEN + 2).toISOString() }); // stale
    expect(store.view('tv', 'rate').value).toBe(1.5);
    fleet.push('tv', { snapshot: { config: { playbackRate: 1.5 } }, reportedAt: new Date(SCREEN + 600).toISOString() });
    expect(store.view('tv', 'rate')).toMatchObject({ state: 'idle', value: 1.5, showIntent: false });
    expect(seen).toHaveBeenCalled();
    expect(log.mock.calls.map(([e]) => e.type)).toEqual(['opened', 'closed']);
    expect(log.mock.calls[1][0]).toMatchObject({ deviceId: 'tv', control: 'rate', target: 1.5, actual: 1.5 });
  });

  it('a refused command shows the actual with words, then the actual', async () => {
    let now = 0;
    const fleet = fakeFleet();
    fleet.push('tv', { snapshot: { config: { playbackRate: 1 } }, reportedAt: SCREEN });
    const store = createIntentStore({ fleetStore: fleet, nameOf: () => 'Office', nowFn: () => now, setIntervalFn: () => 1, clearIntervalFn: () => {} });
    await expect(store.open('tv', 'rate', rateSpec(1.5, async () => { throw new Error('RATE_UNSUPPORTED'); }))).rejects.toThrow();
    expect(store.view('tv', 'rate')).toMatchObject({ state: 'contradicted', value: 1, cue: "Office didn't change speed" });
    now = INTENT_WORDS_MS; store.refresh('tv');
    expect(store.view('tv', 'rate')).toMatchObject({ state: 'idle', value: 1 });
  });

  it('a missing ack while the screen is offline is lost, not a failure', async () => {
    const fleet = fakeFleet();
    fleet.push('tv', { snapshot: { config: { playbackRate: 1 } }, offline: true });
    const store = createIntentStore({ fleetStore: fleet, nameOf: () => 'Office', nowFn: () => 0, setIntervalFn: () => 1, clearIntervalFn: () => {} });
    await expect(store.open('tv', 'rate', rateSpec(1.5, async () => { throw new Error('ack-timeout:c1'); }))).rejects.toThrow();
    expect(store.view('tv', 'rate')).toMatchObject({ state: 'lost', value: 1.5, cue: "Can't reach Office · trying" });
  });

  it('reads idle for a control nobody used', () => {
    const store = createIntentStore({ fleetStore: fakeFleet() });
    expect(store.view('tv', 'volume')).toMatchObject({ state: 'idle', showIntent: false });
  });
});
