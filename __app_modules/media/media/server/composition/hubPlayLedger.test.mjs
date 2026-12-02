/**
 * playback-hub -> play ledger.
 *
 * The hub never sends play/log, so these are the only checks that a speaker's
 * plays reach the household ledger (History, Carry on, started-by). The ledger
 * here is the real PlayLedgerRecorder over an in-memory store, so "one row per
 * start" is the recorder's own rule, not a mock's.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createHubPlayLedger, stopHubPlayLedger } from './hubPlayLedger.mjs';
import { PlayLedgerRecorder } from '../application/PlayLedgerRecorder.mjs';
import { LoadOriginHints } from '../application/LoadOriginHints.mjs';
import { RoutineLoadRecorder } from '../application/RoutineLoadRecorder.mjs';
import { groupSittings, sittingLabel, kindOfPlay } from '../domain/playReading.mjs';
import { sittingTimeLine } from '../../browser/browse/historyModel.js';

const T0 = 1_789_577_175_000;

function fakeBus() {
  const handlers = new Map();
  return {
    subscribe: vi.fn((topic, handler) => {
      handlers.set(topic, handler);
      return () => handlers.delete(topic);
    }),
    async emit(topic, data) {
      await handlers.get(topic)?.({ data });
    },
    has: (topic) => handlers.has(topic),
  };
}

function memoryStore() {
  const rows = [];
  return {
    rows,
    append: vi.fn(async (row) => { rows.push(row); }),
    list: vi.fn(async () => rows.slice()),
  };
}

/** A lane as the hub publishes it today: the cast's container is the content. */
const castLane = (over = {}) => ({
  color: 'grey',
  position: 3,
  paused: false,
  now_playing: { title: 'Song One', queue: { source: 'plex', id: '461309' } },
  ...over,
});

/** The Part C shape: the lane names the current track. */
const trackLane = (trackId, title, over = {}) => castLane({ trackId, title, now_playing: { title, queue: { source: 'plex', id: '461309' } }, ...over });

const idleLane = () => ({ color: 'grey', position: 3, paused: false, now_playing: null });

const sentContext = {
  surface: 'media', initiation: 'sent',
  entry: { point: 'details', section: null, position: null },
  launchedFrom: { kind: 'album', id: 'plex:461309', name: 'Test Album' },
};

function build({ store = memoryStore(), now = { t: T0 }, ledger = null } = {}) {
  const eventBus = fakeBus();
  const hints = new LoadOriginHints();
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  const playLedger = ledger ?? new PlayLedgerRecorder({ store, originHints: hints, logger });
  const clock = { now: () => now.t };
  createHubPlayLedger({
    eventBus, playLedger, originHints: hints, logger, clock,
    localTime: (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' '),
  });
  const tick = (...lanes) => eventBus.emit('playback-hub:status', { devices: lanes });
  return { eventBus, store, hints, playLedger, logger, now, tick };
}

/** Note a load the way the device router does: RoutineLoadRecorder with an item action. */
async function sendToSpeaker(hints, now, { context = sentContext, device = 'fleet:office-tv' } = {}) {
  const recorder = new RoutineLoadRecorder({
    wakeAndLoad: { execute: vi.fn(async () => ({ ok: true })) },
    context: () => ({ device }), hints, clock: { now: () => now.t }, logger: { info: vi.fn(), warn: vi.fn() },
  });
  const itemAction = JSON.stringify({
    kind: 'playNow', operationId: 'op-1', tappedAt: now.t,
    item: { contentId: 'plex:461309', title: 'Test Album', playContext: context },
  });
  await recorder.execute('speaker-grey', { play: 'plex:461309', itemAction });
}

afterEach(() => stopHubPlayLedger());

describe('a speaker cast reaches the play ledger', () => {
  it('a status tick for grey playing a Plex container writes one row with the fleet id, the content id and the load\'s context', async () => {
    const { store, hints, now, tick } = build();
    await sendToSpeaker(hints, now);
    now.t += 4_000;
    await tick(castLane());
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({
      deviceId: 'fleet:speaker-grey',
      contentId: 'plex:461309',
      title: 'Song One',
      origin: { kind: 'device', id: 'fleet:office-tv' },
      context: { surface: 'media', initiation: 'sent', launchedFrom: { kind: 'album', id: 'plex:461309', name: 'Test Album' } },
    });
  });

  it('repeated ticks write nothing more', async () => {
    const { store, now, tick } = build();
    for (let i = 0; i < 10; i += 1) {
      await tick(castLane());
      now.t += 3_000;
    }
    expect(store.rows).toHaveLength(1);
  });

  it('a play with no load behind it is marked as a speaker play, read as ambient', async () => {
    const { store, tick } = build();
    await tick(castLane());
    expect(store.rows[0].context).toEqual({ surface: 'speaker' });
    expect(kindOfPlay(store.rows[0])).toBe('ambient');
  });

  it('a track change (Part C shape) writes a new row with initiation queue and the cast\'s context', async () => {
    const { store, hints, now, tick } = build();
    await sendToSpeaker(hints, now);
    await tick(trackLane('5001', 'Song One'));
    now.t += 3_000;
    await tick(trackLane('5001', 'Song One'));
    now.t += 200_000;
    await tick(trackLane('5002', 'Song Two'));
    expect(store.rows.map((r) => r.contentId)).toEqual(['plex:5001', 'plex:5002']);
    expect(store.rows[0]).toMatchObject({ kind: 'track', context: { initiation: 'sent' }, origin: { kind: 'device' } });
    expect(store.rows[1]).toMatchObject({
      kind: 'track', title: 'Song Two', origin: null,
      context: { surface: 'media', initiation: 'queue', launchedFrom: { id: 'plex:461309' } },
    });
  });

  it('a new cast while one plays takes the new load\'s context', async () => {
    const { store, hints, now, tick } = build();
    await tick(castLane());
    now.t += 60_000;
    await sendToSpeaker(hints, now, { context: { surface: 'media', initiation: 'picked' } });
    await tick(castLane({ now_playing: { title: 'Other', queue: { source: 'plex', id: '777' } } }));
    expect(store.rows).toHaveLength(2);
    expect(store.rows[1]).toMatchObject({ contentId: 'plex:777', context: { surface: 'media', initiation: 'picked' } });
  });

  it('idle ends the session: the same cast afterwards is a new start, never a pause', async () => {
    const { store, playLedger, now, tick } = build();
    await tick(castLane());
    now.t += 3_000;
    await tick(castLane({ paused: true }));
    now.t += 3_000;
    await tick(castLane());
    expect(store.rows).toHaveLength(1);
    expect(playLedger.liveCount).toBe(1);
    now.t += 3_000;
    await tick(idleLane());
    expect(playLedger.liveCount).toBe(0);
    expect(store.rows).toHaveLength(1);
    now.t += 3_000;
    await tick(castLane());
    expect(store.rows).toHaveLength(2);
  });

  it('a paused speaker is never a start', async () => {
    const { store, tick } = build();
    await tick(castLane({ paused: true }));
    expect(store.rows).toHaveLength(0);
  });

  it('non-plex content is ignored', async () => {
    const { store, tick } = build();
    await tick(castLane({ now_playing: { title: 'Line in', queue: { source: 'spotify', id: 'abc' } } }));
    await tick({ color: 'grey', paused: false, now_playing: { title: 'No queue' } });
    expect(store.rows).toHaveLength(0);
  });

  it('a ledger failure never throws into the bus, and other lanes still record', async () => {
    const rows = [];
    const ledger = {
      observe: vi.fn(async ({ deviceId, contentId }) => {
        if (deviceId === 'fleet:speaker-grey') throw new Error('disk full');
        rows.push(contentId);
        return { opened: true, written: true };
      }),
      end: vi.fn(() => { throw new Error('nope'); }),
    };
    const { tick, logger } = build({ ledger });
    await expect(tick(castLane(), castLane({ color: 'red' }), idleLane())).resolves.toBeUndefined();
    expect(rows).toEqual(['plex:461309']);
    expect(logger.warn).toHaveBeenCalledWith('media.hub-play-ledger.record_failed', expect.objectContaining({ deviceId: 'fleet:speaker-grey' }));
  });

  it('a malformed status payload is ignored', async () => {
    const { store, eventBus } = build();
    await eventBus.emit('playback-hub:status', null);
    await eventBus.emit('playback-hub:status', { devices: [null, 42, { color: '' }] });
    expect(store.rows).toHaveLength(0);
  });
});

describe('a speaker on the History page', () => {
  it('twenty track rows on grey read as one sitting labelled "Music" under the speaker\'s name', async () => {
    const { store, hints, now, tick } = build();
    await sendToSpeaker(hints, now);
    for (let i = 1; i <= 20; i += 1) {
      await tick(trackLane(String(6000 + i), `Song ${i}`));
      now.t += 180_000;
    }
    expect(store.rows.map((r) => r.contentId)).toHaveLength(20);
    const sittings = groupSittings(store.rows);
    expect(sittings).toHaveLength(1);
    expect(sittings[0]).toMatchObject({ deviceId: 'fleet:speaker-grey', kind: 'ambient', count: 20 });
    expect(sittingLabel(sittings[0])).toBe('Music');
    const names = { 'fleet:speaker-grey': 'Bedroom Speaker' };
    const line = sittingTimeLine({ ...sittings[0], items: sittings[0].items.map((i) => ({ ...i, type: 'track' })) }, (id) => names[id], 'UTC');
    expect(line.startsWith('Bedroom Speaker · ')).toBe(true);
    expect(line.endsWith('20 songs')).toBe(true);
  });

  it('a picked or sent container cast reads as media; a queue run-on reads as ambient', () => {
    const row = (context, kind = null) => ({ deviceId: 'fleet:speaker-grey', contentId: 'plex:1', kind, context });
    expect(kindOfPlay(row({ surface: 'speaker', initiation: 'picked' }))).toBe('media');
    expect(kindOfPlay(row({ surface: 'speaker', initiation: 'sent' }))).toBe('media');
    expect(kindOfPlay(row({ surface: 'speaker', initiation: 'queue' }))).toBe('ambient');
    expect(kindOfPlay(row({ surface: 'speaker' }))).toBe('ambient');
    expect(kindOfPlay(row({ surface: 'speaker', initiation: 'picked' }, 'track'))).toBe('ambient');
  });
});
