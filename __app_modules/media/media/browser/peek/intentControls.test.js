// The per-control specs the intent store opens (peek/intentControls.js), and
// Ser: one send in flight per screen and control, only the newest queued.
import { describe, it, expect, vi } from 'vitest';
import {
  CONTROL_SPECS, playStateOf, createSerializer, stepItemTarget, itemTarget, shownQueueIndex, queueEditTarget, queueOf,
} from "./intentControls.js";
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

describe('CONTROL_SPECS: shuffle, repeat, the session toggles, sleep and end-of-queue', () => {
  const screen = 'Office';

  it('shuffle reads config.shuffle (equal) and names the screen', () => {
    const spec = CONTROL_SPECS.shuffle;
    expect(spec.read({ config: { shuffle: true } })).toBe(true);
    expect(spec.read({ config: {} })).toBeUndefined();
    expect(spec.matches(true, true)).toBe(true);
    expect(spec.matches(false, true)).toBe(false);
    expect(say(spec.words.pending, { value: true, screen })).toBe('Turning shuffle on for Office…');
    expect(say(spec.words.pending, { value: false, screen })).toBe('Turning shuffle off for Office…');
    expect(say(spec.words.contradicted, { value: true, screen })).toBe("Office didn't change shuffle");
  });

  it('repeat reads config.repeat (equal)', () => {
    const spec = CONTROL_SPECS.repeat;
    expect(spec.read({ config: { repeat: 'one' } })).toBe('one');
    expect(spec.read({ config: {} })).toBeUndefined();
    expect(spec.matches('all', 'all')).toBe(true);
    expect(spec.matches('one', 'all')).toBe(false);
    expect(say(spec.words.pending, { value: 'all', screen })).toBe('Setting Office to repeat all…');
    expect(say(spec.words.pending, { value: 'off', screen })).toBe('Turning repeat off for Office…');
    expect(say(spec.words.contradicted, { value: 'one', screen })).toBe("Office didn't change repeat");
  });

  it('the toggles read snapshot.controls (equal)', () => {
    const stopAfter = CONTROL_SPECS['toggle:stopAfterCurrent'];
    const addOnly = CONTROL_SPECS['toggle:addOnly'];
    expect(stopAfter.read({ controls: { stopAfterCurrent: true } })).toBe(true);
    expect(stopAfter.read({})).toBeUndefined();
    expect(addOnly.read({ controls: { addOnly: false } })).toBe(false);
    expect(addOnly.matches(true, true)).toBe(true);
    expect(addOnly.matches(false, true)).toBe(false);
    expect(say(stopAfter.words.contradicted, { screen })).toBe("Office didn't change Stop after this one");
    expect(say(addOnly.words.contradicted, { screen })).toBe("Office didn't change Queue what others send");
  });

  it('sleep reads a minutes timer with neither minutes nor seconds left as unknown', () => {
    expect(CONTROL_SPECS.sleep.read({ controls: { sleepTimer: { mode: 'minutes' } } })).toBeUndefined();
  });

  it('sleep reads mode + minutes and matches them within a minute; off is null', () => {
    const spec = CONTROL_SPECS.sleep;
    expect(spec.read({ controls: { sleepTimer: null } })).toBeNull();
    expect(spec.read({ controls: { sleepTimer: { mode: 'minutes', minutes: 30, remainingSeconds: 1799 } } })).toEqual({ mode: 'minutes', minutes: 30 });
    expect(spec.read({ controls: { sleepTimer: { mode: 'minutes', remainingSeconds: 1790 } } })).toEqual({ mode: 'minutes', minutes: 30 });
    expect(spec.read({ controls: { sleepTimer: { mode: 'atEnd', atEnd: 'item' } } })).toEqual({ mode: 'atEnd' });
    expect(spec.read({})).toBeUndefined();
    expect(spec.matches(null, null)).toBe(true);
    expect(spec.matches({ mode: 'minutes', minutes: 29 }, { mode: 'minutes', minutes: 30 })).toBe(true);
    expect(spec.matches({ mode: 'minutes', minutes: 28 }, { mode: 'minutes', minutes: 30 })).toBe(false);
    expect(spec.matches({ mode: 'atEnd' }, { mode: 'minutes', minutes: 30 })).toBe(false);
    expect(spec.matches({ mode: 'atEnd' }, { mode: 'atEnd' })).toBe(true);
    expect(spec.matches(null, { mode: 'atEnd' })).toBe(false);
    expect(spec.matches(undefined, null)).toBe(false);
    expect(say(spec.words.pending, { value: { mode: 'minutes', minutes: 30 }, screen })).toBe('Setting Office to sleep in 30 minutes…');
    expect(say(spec.words.pending, { value: { mode: 'atEnd' }, screen })).toBe('Setting Office to sleep at the end of this item…');
    expect(say(spec.words.pending, { value: null, screen })).toBe("Turning off Office's sleep timer…");
    expect(say(spec.words.contradicted, { value: null, screen })).toBe("Office's sleep timer didn't change");
  });

  it('endOfQueue reads controls.endOfQueue (equal)', () => {
    const spec = CONTROL_SPECS.endOfQueue;
    expect(spec.read({ controls: { endOfQueue: 'similar' } })).toBe('similar');
    expect(spec.read({})).toBeUndefined();
    expect(spec.matches('similar', 'similar')).toBe(true);
    expect(spec.matches('stop', 'similar')).toBe(false);
    expect(say(spec.words.contradicted, { screen })).toBe("Office didn't change what happens when the queue ends");
  });

  it('a sleep intent with an object target re-renders when the target changes (view key)', () => {
    const listeners = new Map();
    const fleetStore = {
      getEntry: () => ({ snapshot: { controls: { sleepTimer: null } } }),
      subscribeDevice: (id, fn) => { listeners.set(id, fn); return () => {}; },
    };
    const store = createIntentStore({ fleetStore, setIntervalFn: () => 1, clearIntervalFn: () => {} });
    const spec = { ...CONTROL_SPECS.sleep, send: () => new Promise(() => {}) };
    store.open('tv', 'sleep', { ...spec, value: { mode: 'minutes', minutes: 30 } });
    const first = store.view('tv', 'sleep');
    store.open('tv', 'sleep', { ...spec, value: { mode: 'minutes', minutes: 45 } });
    expect(store.view('tv', 'sleep')).not.toBe(first);
    expect(store.view('tv', 'sleep').value).toEqual({ mode: 'minutes', minutes: 45 });
    store.destroy();
  });
});

describe('CONTROL_SPECS.item (Next, Previous, a jump, Play now)', () => {
  const spec = CONTROL_SPECS.item;
  const screen = 'Office';
  const ITEMS = ['One', 'Two', 'Three'].map((title, i) => ({ queueItemId: `q${i + 1}`, contentId: `plex:${i + 1}`, title }));
  const at = (index, extra = {}) => ({
    currentItem: { ...ITEMS[index], duration: 600, ...extra },
    queue: { items: ITEMS, currentIndex: index },
    config: { repeat: 'off', shuffle: false },
  });

  it('reads the queue item from the current row when currentItem carries none (a real screen)', () => {
    const bare = { ...at(1), currentItem: { contentId: 'plex:2', title: 'Two' } };
    expect(spec.read(bare)).toEqual({ queueItemId: 'q2', contentId: 'plex:2', title: 'Two' });
    // A row of other content is not taken for it.
    const other = { ...at(1), currentItem: { contentId: 'plex:9', title: 'Nine' } };
    expect(spec.read(other)).toEqual({ queueItemId: null, contentId: 'plex:9', title: 'Nine' });
  });

  it('reads the current item by queue item, content and title', () => {
    expect(spec.read(at(1))).toEqual({ queueItemId: 'q2', contentId: 'plex:2', title: 'Two' });
    expect(spec.read({ currentItem: null })).toBeNull();
    expect(spec.read(null)).toBeUndefined();
  });

  it('matches the queue item asked for, never a field change on the old one', () => {
    const target = { queueItemId: 'q2', title: 'Two', fromQueueItemId: 'q1' };
    expect(spec.matches(spec.read(at(1)), target)).toBe(true);
    expect(spec.matches(spec.read(at(0, { duration: 615 })), target)).toBe(false);
    expect(spec.matches(spec.read(at(2)), target)).toBe(false);
    expect(spec.matches(null, target)).toBe(false);
  });

  it('with no known target, matches any item but the old one', () => {
    const target = { queueItemId: null, title: null, fromQueueItemId: 'q1' };
    expect(spec.matches(spec.read(at(0)), target)).toBe(false);
    expect(spec.matches(spec.read(at(2)), target)).toBe(true);
  });

  it('says "Starting <title>…" and "<screen> stayed on <title>"', () => {
    expect(say(spec.words.pending, { value: { title: 'Two' }, screen })).toBe('Starting Two…');
    expect(say(spec.words.pending, { value: { title: null }, screen })).toBe('Starting the next item on Office…');
    expect(say(spec.words.contradicted, { value: { title: 'Two' }, actual: { title: 'One' }, screen })).toBe('Office stayed on One');
    expect(say(spec.words.contradicted, { value: { title: 'Two' }, actual: null, screen })).toBe("Office didn't start Two");
  });

  it('steps Next and Previous from a base item, wrapping only under repeat all', () => {
    const snap = at(0);
    expect(stepItemTarget(snap, 'q1', 1)).toMatchObject({ queueItemId: 'q2', title: 'Two', fromQueueItemId: 'q1' });
    expect(stepItemTarget(snap, 'q2', 1)).toMatchObject({ queueItemId: 'q3', fromQueueItemId: 'q2' });
    expect(stepItemTarget(snap, 'q3', 1)).toMatchObject({ queueItemId: null, fromQueueItemId: 'q3' });
    expect(stepItemTarget({ ...snap, config: { repeat: 'all' } }, 'q3', 1)).toMatchObject({ queueItemId: 'q1' });
    expect(stepItemTarget(snap, 'q2', -1)).toMatchObject({ queueItemId: 'q1', fromQueueItemId: 'q2' });
  });

  it('follows the screen plan when it has one, and does not guess a shuffled next', () => {
    const planned = { ...at(0), queue: { ...at(0).queue, executionOrder: ['q1', 'q3', 'q2'] } };
    expect(stepItemTarget(planned, 'q1', 1)).toMatchObject({ queueItemId: 'q3' });
    expect(stepItemTarget(planned, 'q3', 1)).toMatchObject({ queueItemId: 'q2' });
    const shuffled = { ...at(0), config: { repeat: 'off', shuffle: true } };
    expect(stepItemTarget(shuffled, 'q1', 1)).toMatchObject({ queueItemId: null, fromQueueItemId: 'q1' });
  });

  it('itemTarget names a queue entry; shownQueueIndex follows a known target', () => {
    const snap = at(0);
    expect(itemTarget(ITEMS[2], snap)).toEqual({ queueItemId: 'q3', contentId: 'plex:3', title: 'Three', fromQueueItemId: 'q1', fromContentId: 'plex:1' });
    expect(shownQueueIndex(snap, { showIntent: true, value: { queueItemId: 'q3' } })).toBe(2);
    expect(shownQueueIndex(snap, { showIntent: true, value: { queueItemId: null } })).toBe(0);
    expect(shownQueueIndex(snap, { showIntent: false, value: { queueItemId: 'q3' } })).toBe(0);
    expect(shownQueueIndex(snap, null)).toBe(0);
  });
});

describe('CONTROL_SPECS.countdown (Cancel)', () => {
  const spec = CONTROL_SPECS.countdown;
  it('reads whether a countdown is on and matches it gone', () => {
    expect(spec.read({ controls: { countdown: { seconds: 10 } } })).toBe(true);
    expect(spec.read({ controls: { countdown: null } })).toBe(false);
    expect(spec.read({})).toBeUndefined();
    expect(spec.matches(false, false)).toBe(true);
    expect(spec.matches(true, false)).toBe(false);
    expect(say(spec.words.contradicted, { screen: 'Office' })).toBe("Office didn't cancel the countdown");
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

describe('CONTROL_SPECS.queue', () => {
  const spec = CONTROL_SPECS.queue;
  const items = ['One', 'Two', 'Three', 'Four'].map((title, i) => ({ queueItemId: `q${i + 1}`, contentId: `plex:${i + 1}`, title }));
  // The real shape: currentItem without its queueItemId.
  const snap = { state: 'playing', currentItem: { contentId: 'plex:2', title: 'Two' }, queue: { items, currentIndex: 1, upNextCount: 0 }, config: {} };
  const ids = (q) => q.items.map((it) => it.queueItemId);

  it('reads snap.queue, an empty queue when a screen publishes none', () => {
    expect(spec.read(snap)).toBe(snap.queue);
    expect(spec.read({ state: 'idle' })).toMatchObject({ items: [], currentIndex: -1 });
    expect(spec.read(null)).toBeUndefined();
  });

  it('matches the same ids in the same order only', () => {
    const target = queueEditTarget(snap, queueOf(snap), { kind: 'reorder', from: 'q3', to: 'q4' });
    expect(ids(target)).toEqual(['q1', 'q2', 'q4', 'q3']);
    expect(spec.matches({ items: [items[0], items[1], items[3], items[2]] }, target)).toBe(true);
    expect(spec.matches(snap.queue, target)).toBe(false);
    expect(spec.matches({ items: [items[0], items[1], items[3]] }, target)).toBe(false);
    expect(spec.matches(undefined, target)).toBe(false);
  });

  it('a move keeps the playing row current and names the moved row', () => {
    const target = queueEditTarget(snap, queueOf(snap), { kind: 'reorder', from: 'q2', to: 'q1' });
    expect(ids(target)).toEqual(['q2', 'q1', 'q3', 'q4']);
    expect(target.currentIndex).toBe(0);
    expect(target.edited).toBe('q2');
  });

  it('steps from the base given (the open intent), not from the report', () => {
    const first = queueEditTarget(snap, queueOf(snap), { kind: 'reorder', from: 'q1', to: 'q2' });
    const second = queueEditTarget(snap, first, { kind: 'reorder', from: 'q1', to: 'q3' });
    expect(ids(second)).toEqual(['q2', 'q3', 'q1', 'q4']);
  });

  it('Remove drops the row (the playing one hands over to its successor); Clear empties it', () => {
    expect(ids(queueEditTarget(snap, queueOf(snap), { kind: 'remove', queueItemId: 'q4' }))).toEqual(['q1', 'q2', 'q3']);
    const current = queueEditTarget(snap, queueOf(snap), { kind: 'remove', queueItemId: 'q2' });
    expect(ids(current)).toEqual(['q1', 'q3', 'q4']);
    expect(current.items[current.currentIndex].queueItemId).toBe('q3');
    expect(queueEditTarget(snap, queueOf(snap), { kind: 'clear' })).toMatchObject({ items: [], currentIndex: -1, edited: null });
    // The report is not changed by computing a target.
    expect(ids(snap.queue)).toEqual(['q1', 'q2', 'q3', 'q4']);
  });

  it('words name the screen', () => {
    expect(say(spec.words.pending, { screen: 'Office' })).toBe("Changing Office's queue…");
    expect(say(spec.words.contradicted, { screen: 'Office' })).toBe("Office didn't take that change");
  });
});
