// Changed elsewhere (M31): a screen's control notes (`snapshot.controls.notes`,
// written by the screen for every remote command that paused, stopped,
// replaced or moved its playback) end an open intent with "Changed by <who>",
// the who taken from the note. Only notes from another device, made after
// the intent's command applied, count.
import { describe, it, expect, vi } from 'vitest';
import { createIntentStore, INTENT_WORDS_MS } from './intent.js';
import { CONTROL_SPECS, elsewhereNotes, selfOriginIds } from './intentControls.js';

const SCREEN = Date.parse('2026-12-02T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const ME = 'browser:me';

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

// The real published shape: notes live in `controls.notes` (screenSessionControls.js).
function snap({ state = 'paused', notes = [], items = ['q1', 'q2', 'q3'] } = {}) {
  return {
    state,
    currentItem: { contentId: 'plex:1', title: 'One' },
    queue: { items: items.map((id) => ({ queueItemId: id, contentId: `plex:${id}`, title: id })), currentIndex: 0 },
    config: { volume: 50, playbackRate: 1 },
    controls: { notes },
  };
}
function note({ kind = 'paused', origin = { kind: 'device', id: 'fleet:tv-remote', name: 'the TV remote' }, at, label, id = 'note-1', count = 1 } = {}) {
  return { id, kind, origin, count, at: iso(at), label: label ?? `${kind[0].toUpperCase()}${kind.slice(1)} by ${origin?.name ?? 'another device'}`, putBack: null };
}

function setup() {
  let now = 0;
  const fleet = fakeFleet();
  const log = vi.fn();
  const store = createIntentStore({
    fleetStore: fleet, nameOf: () => 'Office', log, nowFn: () => now,
    setIntervalFn: () => 1, clearIntervalFn: () => {},
    elsewhere: elsewhereNotes, selfIds: () => [ME],
  });
  return { fleet, store, log, at: (ms) => { now = ms; } };
}

const playIntent = (store, appliedAt = SCREEN + 100) => store.open('tv', 'playState', {
  ...CONTROL_SPECS.playState, value: 'playing', send: async () => ({ ok: true, appliedAt: iso(appliedAt) }),
});

describe('changed elsewhere, from the screen\'s notes', () => {
  it('a pause by the TV remote during my play intent shows "Changed by the TV remote"', async () => {
    const { fleet, store, log, at } = setup();
    fleet.push('tv', { snapshot: snap({ state: 'paused' }), reportedAt: iso(SCREEN) });
    await playIntent(store);
    at(400);
    fleet.push('tv', { snapshot: snap({ state: 'paused', notes: [note({ at: SCREEN + 900 })] }), reportedAt: iso(SCREEN + 900) });
    expect(store.view('tv', 'playState')).toMatchObject({ state: 'changed-elsewhere', value: 'paused', cue: 'Changed by the TV remote' });
    expect(log.mock.calls.map(([e]) => e.outcome).filter(Boolean)).toContain('changed-elsewhere');
    at(400 + INTENT_WORDS_MS); store.refresh('tv');
    expect(store.view('tv', 'playState')).toMatchObject({ state: 'idle', value: 'paused' });
  });

  it('the who comes from the note: its label when the origin has no name', async () => {
    const { fleet, store, at } = setup();
    fleet.push('tv', { snapshot: snap(), reportedAt: iso(SCREEN) });
    await playIntent(store);
    at(400);
    const n = note({ origin: { kind: 'device', id: 'fleet:livingroom-tv' }, label: 'Paused by Living Room TV', at: SCREEN + 900 });
    fleet.push('tv', { snapshot: snap({ notes: [n] }), reportedAt: iso(SCREEN + 900) });
    expect(store.view('tv', 'playState').cue).toBe('Changed by Living Room TV');
  });

  it('a note of this device\'s own command never counts', async () => {
    const { fleet, store, at } = setup();
    fleet.push('tv', { snapshot: snap(), reportedAt: iso(SCREEN) });
    await playIntent(store);
    at(400);
    fleet.push('tv', { snapshot: snap({ notes: [note({ origin: { kind: 'device', id: ME, name: 'My phone' }, at: SCREEN + 900 })] }), reportedAt: iso(SCREEN + 900) });
    expect(store.view('tv', 'playState')).toMatchObject({ state: 'pending', value: 'playing' });
  });

  it('a note made before my command applied (mine came after) never counts', async () => {
    const { fleet, store, at } = setup();
    fleet.push('tv', { snapshot: snap(), reportedAt: iso(SCREEN) });
    await playIntent(store, SCREEN + 500);
    at(400);
    fleet.push('tv', { snapshot: snap({ notes: [note({ at: SCREEN + 200 })] }), reportedAt: iso(SCREEN + 600) });
    expect(store.view('tv', 'playState')).toMatchObject({ state: 'pending', value: 'playing' });
  });

  it('a note already there when the intent opened never counts', async () => {
    const { fleet, store, at } = setup();
    fleet.push('tv', { snapshot: snap({ notes: [note({ at: SCREEN + 900 })] }), reportedAt: iso(SCREEN) });
    await playIntent(store, SCREEN + 100);
    at(400);
    fleet.push('tv', { snapshot: snap({ notes: [note({ at: SCREEN + 900 })] }), reportedAt: iso(SCREEN + 950) });
    expect(store.view('tv', 'playState')).toMatchObject({ state: 'pending', value: 'playing' });
  });

  it('a note before the ack is judged once the ack names when mine applied', async () => {
    const { fleet, store, at } = setup();
    fleet.push('tv', { snapshot: snap(), reportedAt: iso(SCREEN) });
    let ack;
    const pending = store.open('tv', 'playState', { ...CONTROL_SPECS.playState, value: 'playing', send: () => new Promise((r) => { ack = r; }) });
    at(200);
    fleet.push('tv', { snapshot: snap({ notes: [note({ at: SCREEN + 900 })] }), reportedAt: iso(SCREEN + 900) });
    expect(store.view('tv', 'playState').showIntent).toBe(true);
    ack({ ok: true, appliedAt: iso(SCREEN + 100) });
    await pending;
    at(600);
    fleet.push('tv', { snapshot: snap({ notes: [note({ at: SCREEN + 900 })] }), reportedAt: iso(SCREEN + 1500) });
    expect(store.view('tv', 'playState')).toMatchObject({ state: 'changed-elsewhere', cue: 'Changed by the TV remote' });
  });

  it('a change elsewhere that leaves what I asked for closes quietly', async () => {
    const { fleet, store, at } = setup();
    fleet.push('tv', { snapshot: snap({ state: 'playing' }), reportedAt: iso(SCREEN) });
    await store.open('tv', 'playState', { ...CONTROL_SPECS.playState, value: 'paused', send: async () => ({ ok: true, appliedAt: iso(SCREEN + 100) }) });
    at(400);
    fleet.push('tv', { snapshot: snap({ state: 'paused', notes: [note({ at: SCREEN + 900 })] }), reportedAt: iso(SCREEN + 900) });
    expect(store.view('tv', 'playState')).toMatchObject({ state: 'idle', value: 'paused' });
  });

  it('a note names only the controls it changed: a pause leaves an open volume intent alone', async () => {
    const { fleet, store, at } = setup();
    fleet.push('tv', { snapshot: snap({ state: 'playing' }), reportedAt: iso(SCREEN) });
    await store.open('tv', 'volume', { ...CONTROL_SPECS.volume, value: 80, send: async () => ({ ok: true, appliedAt: iso(SCREEN + 100) }) });
    at(400);
    fleet.push('tv', { snapshot: snap({ state: 'paused', notes: [note({ at: SCREEN + 900 })] }), reportedAt: iso(SCREEN + 900) });
    expect(store.view('tv', 'volume')).toMatchObject({ state: 'pending', value: 80 });
  });

  it('a queue replaced by another sender during my queue edit says who (not "didn\'t take that change")', async () => {
    const { fleet, store, at } = setup();
    fleet.push('tv', { snapshot: snap({ state: 'playing' }), reportedAt: iso(SCREEN) });
    const asked = { items: [{ queueItemId: 'q1' }, { queueItemId: 'q3' }, { queueItemId: 'q2' }], currentIndex: 0 };
    await store.open('tv', 'queue', { ...CONTROL_SPECS.queue, value: asked, send: async () => ({ ok: true, appliedAt: iso(SCREEN + 100) }) });
    at(400);
    const replaced = note({ kind: 'replaced', origin: { kind: 'device', id: 'browser:other', name: 'Kitchen tablet' }, at: SCREEN + 900 });
    fleet.push('tv', { snapshot: snap({ state: 'playing', items: ['n1', 'n2'], notes: [replaced] }), reportedAt: iso(SCREEN + 900) });
    expect(store.view('tv', 'queue')).toMatchObject({ state: 'changed-elsewhere', cue: 'Changed by Kitchen tablet' });
  });

  it('on a fleet screen this device\'s notes carry its fleet id (the header wins), and still never count', async () => {
    // A rendered screen names itself (deviceIdentity.js); this spec runs without a DOM.
    const hadWindow = typeof globalThis.window !== 'undefined';
    if (!hadWindow) globalThis.window = {};
    globalThis.window.__DAYLIGHT_DEVICE_ID = 'office-tv';
    try {
      expect(selfOriginIds(ME)).toEqual([ME, 'fleet:office-tv']);
      let now = 0;
      const fleet = fakeFleet();
      const store = createIntentStore({
        fleetStore: fleet, nameOf: () => 'Office', nowFn: () => now, setIntervalFn: () => 1, clearIntervalFn: () => {},
        elsewhere: elsewhereNotes, selfIds: () => selfOriginIds(ME),
      });
      fleet.push('tv', { snapshot: snap(), reportedAt: iso(SCREEN) });
      await playIntent(store);
      now = 400;
      fleet.push('tv', { snapshot: snap({ notes: [note({ origin: { kind: 'device', id: 'fleet:office-tv', name: 'Office' }, at: SCREEN + 900 })] }), reportedAt: iso(SCREEN + 900) });
      expect(store.view('tv', 'playState')).toMatchObject({ state: 'pending', value: 'playing' });
    } finally {
      if (hadWindow) delete globalThis.window.__DAYLIGHT_DEVICE_ID;
      else delete globalThis.window;
    }
  });
});
