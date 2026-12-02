/**
 * One ledger row per playback START per screen. Starts are derived from the
 * progress-ping stream by PlaybackSessionRegistry.record() returning opened.
 */
import { describe, it, expect, vi } from 'vitest';
import { PlayLedgerRecorder } from "./PlayLedgerRecorder.mjs";

function build() {
  const rows = [];
  const store = { append: vi.fn(async (row) => { rows.push(row); }), list: vi.fn(async () => rows) };
  const recorder = new PlayLedgerRecorder({ store, logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() }, resumeGapMs: 15 * 60_000 });
  return { recorder, rows, store };
}
const at = (min) => ({ atEpoch: Date.UTC(2026, 9, 2, 20, min), startedAt: new Date(Date.UTC(2026, 9, 2, 20, min)).toISOString(), localTime: `2026-10-02 13:${String(min).padStart(2, '0')}:00` });

describe('PlayLedgerRecorder', () => {
  it('stamps a start that reports no origin with the pending load hint for that screen', async () => {
    const rows = [];
    const store = { append: vi.fn(async (row) => { rows.push(row); }), list: vi.fn(async () => rows) };
    const hints = { take: vi.fn((deviceId) => (deviceId === 'fleet:tv' ? { kind: 'routine', id: 'r1', name: 'Morning' } : null)) };
    const recorder = new PlayLedgerRecorder({ store, originHints: hints, logger: { info: vi.fn(), warn: vi.fn() } });
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', ...at(0) });
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', ...at(1) });
    await recorder.observe({ deviceId: 'browser:b', contentId: 'plex:2', origin: 'given', ...at(2) });
    expect(rows[0].origin).toEqual({ kind: 'routine', id: 'r1', name: 'Morning' });
    expect(rows[1].origin).toBe('given');
    // Heartbeats and starts that carry their own origin never consume a hint.
    expect(hints.take).toHaveBeenCalledTimes(1);
  });

  it('takeHint: false opens the row without taking the pending hint (a caller that takes hints itself)', async () => {
    const rows = [];
    const store = { append: vi.fn(async (row) => { rows.push(row); }), list: vi.fn(async () => rows) };
    const hints = { take: vi.fn(() => ({ kind: 'routine', id: 'r1', name: 'Morning' })) };
    const recorder = new PlayLedgerRecorder({ store, originHints: hints, logger: { info: vi.fn(), warn: vi.fn() } });
    await recorder.observe({ deviceId: 'fleet:speaker-a', contentId: 'plex:1', takeHint: false, ...at(0) });
    expect(rows).toHaveLength(1);
    expect(rows[0].origin).toBeNull();
    expect(hints.take).not.toHaveBeenCalled();
  });

  it('writes a row when a screen starts an item, not on every heartbeat', async () => {
    const { recorder, rows } = build();
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', ...at(0) });
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', ...at(1) });
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', ...at(2) });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ deviceId: 'fleet:tv', contentId: 'plex:1', localTime: '2026-10-02 13:00:00' });
  });
  it('a different item on the same screen is a new start; another screen is its own', async () => {
    const { recorder, rows } = build();
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', ...at(0) });
    await recorder.observe({ deviceId: 'browser:kid', contentId: 'plex:1', ...at(1) });
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:2', ...at(2) });
    expect(rows.map((r) => `${r.deviceId}|${r.contentId}`)).toEqual(['fleet:tv|plex:1', 'browser:kid|plex:1', 'fleet:tv|plex:2']);
  });
  it('coming back to the same item after a long quiet gap is a new start', async () => {
    const { recorder, rows } = build();
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', ...at(0) });
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', ...at(10) });
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', ...at(40) });
    expect(rows).toHaveLength(2);
  });
  it('stores the play context a start reports', async () => {
    const { recorder, rows } = build();
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', context: { surface: 'piano', initiation: 'app' }, ...at(0) });
    expect(rows).toHaveLength(1);
    expect(rows[0].context).toEqual({ surface: 'piano', initiation: 'app' });
  });
  it('keeps the first report\'s context: a later heartbeat with another context appends nothing', async () => {
    const { recorder, rows } = build();
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', context: { surface: 'piano', initiation: 'app' }, ...at(0) });
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', context: { surface: 'media', initiation: 'picked' }, ...at(1) });
    expect(rows).toHaveLength(1);
    expect(rows[0].context).toEqual({ surface: 'piano', initiation: 'app' });
  });
  it('the same item resumed on the same screen after the gap is stored as resumed, other fields kept', async () => {
    const { recorder, rows } = build();
    const context = { surface: 'media', initiation: 'picked', entry: { point: 'home', section: 'continue', position: 2 } };
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', context, ...at(0) });
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', context, ...at(40) });
    expect(rows).toHaveLength(2);
    expect(rows[0].context.initiation).toBe('picked');
    expect(rows[1].context).toEqual({ ...context, initiation: 'resumed' });
  });
  it('a different item on the screen keeps the client\'s initiation', async () => {
    const { recorder, rows } = build();
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', context: { surface: 'media', initiation: 'picked' }, ...at(0) });
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:2', context: { surface: 'media', initiation: 'picked' }, ...at(40) });
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:3', context: { surface: 'media', initiation: 'queue' }, ...at(41) });
    expect(rows.map((r) => r.context.initiation)).toEqual(['picked', 'picked', 'queue']);
  });
  it('a store failure is logged, never thrown into play/log', async () => {
    const { recorder, store } = build();
    store.append.mockRejectedValueOnce(new Error('disk'));
    await expect(recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:1', ...at(0) })).resolves.toEqual({ opened: true, written: false });
  });
});

describe('PlayLedgerRecorder live sessions (now playing for browsers and kiosks)', () => {
  it('lists screens that reported within the window; end() and silence remove them', async () => {
    const { recorder } = build();
    await recorder.observe({ deviceId: 'browser:kid', contentId: 'plex:1', ...at(0) });
    await recorder.observe({ deviceId: 'fleet:tv', contentId: 'plex:2', ...at(0) });
    expect(recorder.nowPlaying({ nowEpoch: at(0).atEpoch + 30_000 })).toEqual([
      { deviceId: 'browser:kid', screenId: null, contentId: 'plex:1', state: 'playing', position: null, sessionId: null },
      { deviceId: 'fleet:tv', screenId: 'tv', contentId: 'plex:2', state: 'playing', position: null, sessionId: null },
    ]);
    recorder.end({ deviceId: 'browser:kid', at: at(1).atEpoch });
    expect(recorder.nowPlaying({ nowEpoch: at(1).atEpoch }).map((s) => s.deviceId)).toEqual(['fleet:tv']);
    expect(recorder.nowPlaying({ nowEpoch: at(0).atEpoch + 61_000 })).toEqual([]);
  });

  it('reaps sessions quiet past the resume gap so the registry does not grow', async () => {
    const { recorder } = build();
    for (let i = 0; i < 5; i += 1) await recorder.observe({ deviceId: `browser:b${i}`, contentId: 'plex:1', ...at(0) });
    await recorder.observe({ deviceId: 'browser:late', contentId: 'plex:1', ...at(30) });
    expect(recorder.liveCount).toBe(1);
  });
});

describe('PlayLedgerRecorder with player sessions on one device', () => {
  const sec = (s) => { const t = Date.UTC(2026, 10, 28, 5, 30, s); return { atEpoch: t, startedAt: new Date(t).toISOString(), localTime: `2026-11-27 21:30:${String(s).padStart(2, '0')}` }; };

  it('two interleaved sessions each open one row, not one per report', async () => {
    const { recorder, rows } = build();
    for (let s = 0; s < 50; s += 10) {
      await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'p-a', contentId: 'plex:book', ...sec(s) });
      await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'p-b', contentId: 'plex:song', ...sec(s + 5) });
    }
    expect(rows.map((r) => r.contentId)).toEqual(['plex:book', 'plex:song']);
    expect(recorder.nowPlaying({ nowEpoch: sec(50).atEpoch }).map((n) => n.contentId).sort()).toEqual(['plex:book', 'plex:song']);
  });

  it('an item change within one session still opens a row', async () => {
    const { recorder, rows } = build();
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'p-a', contentId: 'plex:1', ...sec(0) });
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'p-a', contentId: 'plex:2', ...sec(10) });
    expect(rows.map((r) => r.contentId)).toEqual(['plex:1', 'plex:2']);
  });

  it('a player that comes back under a new session id on the same item continues its row', async () => {
    const { recorder, rows } = build();
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'p-old', contentId: 'plex:1', ...sec(0) });
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'p-new', contentId: 'plex:1', ...sec(10) });
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'p-new', contentId: 'plex:2', ...sec(20) });
    expect(rows.map((r) => r.contentId)).toEqual(['plex:1', 'plex:2']);
    expect(recorder.liveCount).toBe(1);
  });

  it('ending one session leaves the other live; ending with no session id ends them all', async () => {
    const { recorder, rows } = build();
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'p-a', contentId: 'plex:book', ...sec(0) });
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'p-b', contentId: 'plex:song', ...sec(1) });
    recorder.end({ deviceId: 'fleet:phone', sessionId: 'p-a', at: sec(2).atEpoch });
    expect(recorder.nowPlaying({ nowEpoch: sec(3).atEpoch }).map((n) => n.contentId)).toEqual(['plex:song']);
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'p-b', contentId: 'plex:song', ...sec(4) });
    expect(rows).toHaveLength(2);
    recorder.end({ deviceId: 'fleet:phone', at: sec(5).atEpoch });
    expect(recorder.liveCount).toBe(0);
  });

  it('reports with no session id behave as before: one session per device', async () => {
    const { recorder, rows } = build();
    for (let s = 0; s < 30; s += 10) {
      await recorder.observe({ deviceId: 'browser:b', contentId: 'plex:video', ...sec(s) });
      await recorder.observe({ deviceId: 'browser:b', contentId: 'plex:song', ...sec(s + 5) });
    }
    expect(rows).toHaveLength(6);
    expect(recorder.liveCount).toBe(1);
  });

  it('lists the newest-started session on a device first', async () => {
    const { recorder } = build();
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'p-a', contentId: 'plex:book', ...sec(0) });
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'p-b', contentId: 'plex:song', ...sec(5) });
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'p-a', contentId: 'plex:book', ...sec(10) });
    expect(recorder.nowPlaying({ nowEpoch: sec(11).atEpoch }).map((n) => n.contentId)).toEqual(['plex:song', 'plex:book']);
  });
});

describe('PlayLedgerRecorder when the app restarts under a new session id', () => {
  const sec = (s) => { const t = Date.UTC(2026, 10, 28, 6, 0, s); return { atEpoch: t, startedAt: new Date(t).toISOString(), localTime: `2026-11-27 22:00:${String(s).padStart(2, '0')}` }; };

  it('a new run on a different item closes the old run, so replaying the old item is a new row', async () => {
    const { recorder, rows } = build();
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'run-1', contentId: 'plex:x', ...sec(0) });
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'run-2', contentId: 'plex:y', ...sec(10) });
    expect(recorder.nowPlaying({ nowEpoch: sec(11).atEpoch }).map((n) => n.contentId)).toEqual(['plex:y']);
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'run-3', contentId: 'plex:x', ...sec(20) });
    expect(rows.map((r) => r.contentId)).toEqual(['plex:x', 'plex:y', 'plex:x']);
  });

  it('a new run on the item already playing still takes it over (no new row)', async () => {
    const { recorder, rows } = build();
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'run-1', contentId: 'plex:x', ...sec(0) });
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'run-2', contentId: 'plex:x', ...sec(10) });
    expect(rows).toHaveLength(1);
  });

  it('leaves sessions without an id alone', async () => {
    const { recorder } = build();
    await recorder.observe({ deviceId: 'fleet:phone', contentId: 'plex:web', ...sec(0) });
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'run-1', contentId: 'plex:x', ...sec(5) });
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'run-2', contentId: 'plex:y', ...sec(10) });
    expect(recorder.nowPlaying({ nowEpoch: sec(11).atEpoch }).map((n) => n.contentId).sort()).toEqual(['plex:web', 'plex:y']);
  });

  it('an old run still playing alongside continues its own row', async () => {
    const { recorder, rows } = build();
    await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'run-1', contentId: 'plex:song', ...sec(0) });
    for (let s = 5; s < 45; s += 10) {
      await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'run-2', contentId: 'plex:book', ...sec(s) });
      await recorder.observe({ deviceId: 'fleet:phone', sessionId: 'run-1', contentId: 'plex:song', ...sec(s + 5) });
    }
    expect(rows.map((r) => r.contentId)).toEqual(['plex:song', 'plex:book']);
    expect(recorder.nowPlaying({ nowEpoch: sec(45).atEpoch }).map((n) => n.contentId).sort()).toEqual(['plex:book', 'plex:song']);
  });
});
