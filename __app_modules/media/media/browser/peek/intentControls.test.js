// The per-control specs the intent store opens (peek/intentControls.js), and
// Ser: one send in flight per screen and control, only the newest queued.
import { describe, it, expect, vi } from 'vitest';
import { CONTROL_SPECS, playStateOf, createSerializer } from "./intentControls.js";
import { createIntentStore, INTENT_SER_DROP_MS } from "./intent.js";

const say = (fn, args) => (typeof fn === 'function' ? fn(args) : fn);

describe('CONTROL_SPECS.playState', () => {
  const spec = CONTROL_SPECS.playState;

  it('reads snap.state', () => {
    expect(spec.read({ state: 'paused' })).toBe('paused');
    expect(spec.read({ state: 'playing' })).toBe('playing');
    expect(spec.read(null)).toBeUndefined();
  });

  it('matches equal, with buffering / stalled / loading counting as playing', () => {
    expect(spec.matches('playing', 'playing')).toBe(true);
    expect(spec.matches('paused', 'paused')).toBe(true);
    expect(spec.matches('paused', 'playing')).toBe(false);
    expect(spec.matches('playing', 'paused')).toBe(false);
    expect(spec.matches('buffering', 'playing')).toBe(true);
    expect(spec.matches('stalled', 'playing')).toBe(true);
    expect(spec.matches('loading', 'playing')).toBe(true);
    expect(spec.matches('buffering', 'paused')).toBe(false);
  });

  it('playStateOf maps the in-between states to playing', () => {
    expect(playStateOf('buffering')).toBe('playing');
    expect(playStateOf('paused')).toBe('paused');
    expect(playStateOf(undefined)).toBeUndefined();
  });

  it('names the screen in its words', () => {
    expect(say(spec.words.pending, { value: 'paused', screen: 'Office' })).toBe('Pausing Office…');
    expect(say(spec.words.pending, { value: 'playing', screen: 'Office' })).toBe('Resuming Office…');
    expect(say(spec.words.contradicted, { value: 'playing', actual: 'paused', screen: 'Office' })).toBe('Office is still paused');
    expect(say(spec.words.contradicted, { value: 'paused', actual: 'playing', screen: 'Office' })).toBe('Office is still playing');
    expect(say(spec.words.contradicted, { value: 'playing', actual: 'idle', screen: 'Office' })).toBe("Office didn't resume");
    expect(say(spec.words.contradicted, { value: 'paused', actual: 'idle', screen: 'Office' })).toBe("Office didn't pause");
  });
});

describe('CONTROL_SPECS.volume', () => {
  const spec = CONTROL_SPECS.volume;
  it('reads snap.config.volume', () => {
    expect(spec.read({ config: { volume: 40 } })).toBe(40);
    expect(spec.read({ state: 'playing' })).toBeUndefined();
    expect(spec.read(null)).toBeUndefined();
  });
  it('matches within ±2', () => {
    expect(spec.matches(40, 40)).toBe(true);
    expect(spec.matches(38, 40)).toBe(true);
    expect(spec.matches(42, 40)).toBe(true);
    expect(spec.matches(37, 40)).toBe(false);
    expect(spec.matches(43, 40)).toBe(false);
    expect(spec.matches(undefined, 40)).toBe(false);
  });
  it('names the screen in its words', () => {
    expect(say(spec.words.pending, { value: 20, screen: 'Office' })).toBe("Setting Office's volume to 20%…");
    expect(say(spec.words.contradicted, { value: 20, actual: 40, screen: 'Office' })).toBe("Office's volume didn't change");
  });
});

describe('CONTROL_SPECS.stop', () => {
  const spec = CONTROL_SPECS.stop;
  it('reads stopped when nothing is current or the state is stopped / idle', () => {
    expect(spec.read({ state: 'playing', currentItem: { contentId: 'a' } })).toBe(false);
    expect(spec.read({ state: 'paused', currentItem: { contentId: 'a' } })).toBe(false);
    expect(spec.read({ state: 'stopped', currentItem: { contentId: 'a' } })).toBe(true);
    expect(spec.read({ state: 'idle', currentItem: { contentId: 'a' } })).toBe(true);
    expect(spec.read({ state: 'playing', currentItem: null })).toBe(true);
  });
  it('matches true, and says the screen did not stop', () => {
    expect(spec.matches(true, true)).toBe(true);
    expect(spec.matches(false, true)).toBe(false);
    expect(say(spec.words.pending, { screen: 'Office' })).toBe('Stopping Office…');
    expect(say(spec.words.contradicted, { screen: 'Office' })).toBe("Office didn't stop");
  });
});

describe('createSerializer (Ser)', () => {
  const deferred = () => {
    let resolve; let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };

  it('sends at once when idle and returns the send itself', async () => {
    const serialize = createSerializer();
    const fn = vi.fn(async () => ({ ok: true, n: 1 }));
    await expect(serialize('tv', 'playState', fn)).resolves.toEqual({ ok: true, n: 1 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('while one is in flight keeps only the newest press, then sends it', async () => {
    const serialize = createSerializer();
    const first = deferred();
    const a = vi.fn(() => first.promise);
    const b = vi.fn(async () => ({ ok: true, which: 'b' }));
    const c = vi.fn(async () => ({ ok: true, which: 'c' }));
    const pa = serialize('tv', 'playState', a);
    const pb = serialize('tv', 'playState', b);
    const pc = serialize('tv', 'playState', c);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    expect(c).not.toHaveBeenCalled();
    await expect(pb).resolves.toMatchObject({ superseded: true });
    first.resolve({ ok: true, which: 'a' });
    await expect(pa).resolves.toMatchObject({ which: 'a' });
    await expect(pc).resolves.toMatchObject({ which: 'c' });
    expect(b).not.toHaveBeenCalled();
    expect(c).toHaveBeenCalledTimes(1);
  });

  it('sends the queued press after a failed one too', async () => {
    const serialize = createSerializer();
    const first = deferred();
    const pa = serialize('tv', 'playState', () => first.promise);
    const b = vi.fn(async () => ({ ok: true }));
    const pb = serialize('tv', 'playState', b);
    first.reject(new Error('DENIED'));
    await expect(pa).rejects.toThrow('DENIED');
    await expect(pb).resolves.toMatchObject({ ok: true });
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('keeps screens and controls apart', () => {
    const serialize = createSerializer();
    const hold = () => new Promise(() => {});
    const x = vi.fn(hold); const y = vi.fn(hold); const z = vi.fn(hold);
    serialize('tv', 'playState', x);
    serialize('office', 'playState', y);
    serialize('tv', 'music', z);
    expect(x).toHaveBeenCalled();
    expect(y).toHaveBeenCalled();
    expect(z).toHaveBeenCalled();
  });

  it('drops a queued press older than 5 s with INTENT_SEND_DROPPED', async () => {
    let now = 0;
    const serialize = createSerializer({ nowFn: () => now });
    const first = deferred();
    serialize('tv', 'playState', () => first.promise);
    const late = vi.fn(async () => ({ ok: true }));
    const pl = serialize('tv', 'playState', late);
    now = INTENT_SER_DROP_MS + 1;
    first.resolve({ ok: true });
    await expect(pl).rejects.toMatchObject({ code: 'INTENT_SEND_DROPPED' });
    expect(late).not.toHaveBeenCalled();
  });

  it('a dropped press reads "Too slow to send; try again" in the intent store', async () => {
    let now = 0;
    const subs = new Set();
    const entry = { snapshot: { state: 'playing', currentItem: { contentId: 'a' } } };
    const fleet = { getEntry: () => entry, subscribeDevice: (_id, fn) => { subs.add(fn); return () => subs.delete(fn); } };
    const store = createIntentStore({ fleetStore: fleet, nameOf: () => 'Office', nowFn: () => now, setIntervalFn: () => 1, clearIntervalFn: () => {} });
    const serialize = createSerializer({ nowFn: () => now });
    const first = deferred();
    store.open('tv', 'playState', { ...CONTROL_SPECS.playState, value: 'paused', send: () => serialize('tv', 'playState', () => first.promise) });
    const second = store.open('tv', 'playState', { ...CONTROL_SPECS.playState, value: 'playing', send: () => serialize('tv', 'playState', async () => ({ ok: true })) });
    now = INTENT_SER_DROP_MS + 1;
    first.resolve({ ok: true });
    await expect(second).rejects.toMatchObject({ code: 'INTENT_SEND_DROPPED' });
    expect(store.view('tv', 'playState')).toMatchObject({ state: 'contradicted', cue: 'Too slow to send; try again' });
  });
});

describe('serialize.cancel', () => {
  it('drops the queued press as superseded and leaves the in-flight one alone', async () => {
    const serialize = createSerializer();
    let finish;
    const first = vi.fn(() => new Promise((r) => { finish = r; }));
    const queued = vi.fn(async () => ({ ok: true }));
    const pa = serialize('tv', 'playState', first);
    const pq = serialize('tv', 'playState', queued);
    serialize.cancel('tv', 'playState');
    await expect(pq).resolves.toMatchObject({ superseded: true });
    finish({ ok: true });
    await expect(pa).resolves.toMatchObject({ ok: true });
    await Promise.resolve();
    expect(queued).not.toHaveBeenCalled();
  });
});
