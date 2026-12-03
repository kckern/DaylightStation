import { describe, expect, it, vi } from 'vitest';
import { CallVolumeHold, HOMELINE_DUCK_LEVEL, HOMELINE_VOLUME_HEARTBEAT_LOSS_MS } from './CallVolumeHold.mjs';

const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const flush = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

// A fake TV behind the fleet volume service: volumeState() reads, volume() writes.
function fakeTv(level, { gateLevel = null, gate = null, failRead = false } = {}) {
  const tv = { level, writes: [] };
  tv.volume = {
    volumeState: vi.fn(async () => {
      if (failRead) throw new Error('adb down');
      return { kind: 'ok', result: { ok: true, level: tv.level } };
    }),
    volume: vi.fn(async (deviceId, to) => {
      if (gate && to === gateLevel) await gate.promise;
      tv.writes.push(to); tv.level = to;
      return { kind: 'ok', result: { ok: true } };
    }),
  };
  return tv;
}

// A fake durable store for held records: what survives a backend restart.
function memoryStore(initial = []) {
  const records = new Map(initial.map(record => [record.deviceId, { ...record }]));
  return {
    records,
    list: vi.fn(() => [...records.values()].map(record => ({ ...record }))),
    put: vi.fn(record => { records.set(record.deviceId, { ...record }); }),
    remove: vi.fn(({ deviceId, callId }) => {
      if (records.get(deviceId)?.callId === callId) records.delete(deviceId);
    }),
  };
}

function make(tv, { now: start = 1_000, store } = {}) {
  let now = start;
  const timers = [];
  const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
  const hold = new CallVolumeHold({
    volume: tv.volume, logger, clock: { now: () => now }, ...(store && { store }),
    scheduler: { after: (delay, fn) => {
      const timer = { delay, fn, at: now + delay, cancelled: false };
      timers.push(timer);
      return () => { timer.cancelled = true; };
    } },
  });
  // Advance the fake clock and run every timer that has come due.
  const advance = async ms => {
    now += ms;
    for (;;) {
      const due = timers.find(t => !t.cancelled && !t.ran && t.at <= now);
      if (!due) break;
      due.ran = true; due.fn();
      await flush();
    }
    await flush();
  };
  return { hold, logger, advance, timers };
}

describe('CallVolumeHold', () => {
  it('reads the TV volume at call start, stores {deviceId, preCallVolume, callId}, then ducks to 5', async () => {
    const tv = fakeTv(12);
    const { hold, logger } = make(tv);
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    expect(HOMELINE_DUCK_LEVEL).toBe(5);
    expect(hold.held('tv')).toEqual({ deviceId: 'tv', preCallVolume: 12, callId: 'c1' });
    expect(tv.volume.volumeState).toHaveBeenCalledWith('tv');
    expect(tv.writes).toEqual([5]);
    expect(logger.info).toHaveBeenCalledWith('homeline.volume.held', expect.objectContaining({
      deviceId: 'tv', callId: 'c1', preCallVolume: 12, duckLevel: 5 }));
  });

  it('call end restores preCallVolume and confirms it with a read', async () => {
    const tv = fakeTv(12);
    const { hold, logger } = make(tv);
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    tv.volume.volumeState.mockClear();
    await hold.release({ deviceId: 'tv', callId: 'c1', reason: 'hangup' });
    expect(tv.writes).toEqual([5, 12]);
    expect(tv.volume.volumeState).toHaveBeenCalledTimes(1); // the confirming read
    expect(logger.info).toHaveBeenCalledWith('homeline.volume.restored', expect.objectContaining({
      deviceId: 'tv', callId: 'c1', from: 5, to: 12, confirmed: true, reason: 'hangup' }));
    expect(hold.held('tv')).toBeNull();
  });

  it('an unconfirmed restore logs homeline.volume.restore_failed', async () => {
    const tv = fakeTv(12);
    const { hold, logger } = make(tv);
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    tv.volume.volume.mockImplementationOnce(async () => ({ kind: 'ok', result: { ok: false, error: 'adb offline' } }));
    await hold.release({ deviceId: 'tv', callId: 'c1', reason: 'hangup' });
    expect(logger.warn).toHaveBeenCalledWith('homeline.volume.restore_failed', expect.objectContaining({
      deviceId: 'tv', callId: 'c1', to: 12, reason: 'hangup', error: 'adb offline' }));
  });

  it('restores to 50 only when the pre-call read failed', async () => {
    const tv = fakeTv(12, { failRead: true });
    const { hold } = make(tv);
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    expect(hold.held('tv').preCallVolume).toBeNull();
    await hold.release({ deviceId: 'tv', callId: 'c1', reason: 'hangup' });
    expect(tv.writes).toEqual([5, 50]);
  });

  it('a call that ends while the duck write is in flight still ends on the pre-call level', async () => {
    const gate = deferred();
    const tv = fakeTv(12, { gate, gateLevel: 5 });
    const { hold } = make(tv);
    const ducking = hold.hold({ deviceId: 'tv', callId: 'c1' });
    await flush();
    const restoring = hold.release({ deviceId: 'tv', callId: 'c1', reason: 'hangup' });
    gate.resolve();
    await Promise.all([ducking, restoring]);
    expect(tv.writes).toEqual([5, 12]);
    expect(tv.level).toBe(12);
  });

  it('a pre-call level above the everyday cap restores at the cap without a false restore_failed', async () => {
    const tv = fakeTv(70);
    // The fleet service clamps a write above the cap (55) and says so.
    tv.volume.volume.mockImplementation(async (deviceId, to) => {
      const applied = Math.min(to, 55);
      tv.writes.push(applied); tv.level = applied;
      return { kind: 'ok', result: { ok: true }, ...(applied !== to && { capped: true, requested: to, level: applied }) };
    });
    const { hold, logger } = make(tv);
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    await hold.release({ deviceId: 'tv', callId: 'c1', reason: 'hangup' });
    expect(tv.writes).toEqual([5, 55]);
    expect(logger.warn).not.toHaveBeenCalledWith('homeline.volume.restore_failed', expect.anything());
    expect(logger.info).toHaveBeenCalledWith('homeline.volume.restored', expect.objectContaining({
      to: 55, requested: 70, capped: true, confirmed: true }));
    expect(hold.held('tv')).toBeNull();
  });

  it('a release while the pre-call read is in flight leaves the TV untouched', async () => {
    const tv = fakeTv(12);
    const read = deferred();
    tv.volume.volumeState.mockImplementationOnce(async () => { await read.promise; return { kind: 'ok', result: { ok: true, level: 12 } }; });
    const { hold, logger } = make(tv);
    const ducking = hold.hold({ deviceId: 'tv', callId: 'c1' });
    await flush();
    const restoring = hold.release({ deviceId: 'tv', callId: 'c1', reason: 'hangup' });
    read.resolve();
    await Promise.all([ducking, restoring]);
    expect(tv.writes).toEqual([]);
    expect(tv.level).toBe(12);
    expect(logger.info).not.toHaveBeenCalledWith('homeline.volume.held', expect.anything());
    expect(hold.held('tv')).toBeNull();
  });

  it('holding twice for the same call (a reconnect) keeps the first reading', async () => {
    const tv = fakeTv(12);
    const { hold } = make(tv);
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    expect(hold.held('tv').preCallVolume).toBe(12);
    await hold.release({ deviceId: 'tv', callId: 'c1', reason: 'hangup' });
    expect(tv.writes).toEqual([5, 12]);
  });

  it('a TV heartbeat missing for 60 s during the call triggers a restore', async () => {
    const tv = fakeTv(12);
    const { hold, advance, logger } = make(tv);
    expect(HOMELINE_VOLUME_HEARTBEAT_LOSS_MS).toBe(60_000);
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    await advance(30_000);
    hold.heartbeat({ deviceId: 'tv', callId: 'c1' });
    await advance(59_000);
    expect(tv.writes).toEqual([5]);
    await advance(1_000);
    expect(tv.writes).toEqual([5, 12]);
    expect(logger.info).toHaveBeenCalledWith('homeline.volume.restored', expect.objectContaining({
      callId: 'c1', to: 12, confirmed: true, reason: 'tv_heartbeat_lost' }));
  });

  it('a TV page reload (heartbeat resumes within 60 s) does not restore while the call continues', async () => {
    const tv = fakeTv(12);
    const { hold, advance } = make(tv);
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    hold.heartbeat({ deviceId: 'tv', callId: 'c1' });
    await advance(55_000); // page reloading: no heartbeats
    hold.heartbeat({ deviceId: 'tv', callId: 'c1' }); // the reloaded page rejoins
    for (let i = 0; i < 30; i += 1) { await advance(5_000); hold.heartbeat({ deviceId: 'tv', callId: 'c1' }); }
    expect(tv.writes).toEqual([5]);
    expect(hold.held('tv')).toEqual({ deviceId: 'tv', preCallVolume: 12, callId: 'c1' });
  });

  it('a heartbeat for another call does not keep this hold alive', async () => {
    const tv = fakeTv(12);
    const { hold, advance } = make(tv);
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    await advance(50_000);
    hold.heartbeat({ deviceId: 'tv', callId: 'old' });
    await advance(10_000);
    expect(tv.writes).toEqual([5, 12]);
  });

  it('back-to-back calls: a call starting while the restore is mid-flight keeps the true pre-call level', async () => {
    const gate = deferred();
    const tv = fakeTv(12, { gate, gateLevel: 12 });
    const { hold } = make(tv);
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    const restoring = hold.release({ deviceId: 'tv', callId: 'c1', reason: 'hangup' });
    await flush(); // the restore write to 12 is in flight; the TV still reads 5
    const second = hold.hold({ deviceId: 'tv', callId: 'c2' });
    await flush();
    expect(tv.level).toBe(5);
    gate.resolve();
    await Promise.all([restoring, second]);
    expect(hold.held('tv')).toEqual({ deviceId: 'tv', preCallVolume: 12, callId: 'c2' });
    await hold.release({ deviceId: 'tv', callId: 'c2', reason: 'hangup' });
    expect(tv.level).toBe(12);
  });

  it('back-to-back calls after a failed restore inherit the earlier pre-call level, never 5', async () => {
    const tv = fakeTv(12);
    const { hold } = make(tv);
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    tv.volume.volume.mockImplementationOnce(async () => { throw new Error('adb offline'); });
    await hold.release({ deviceId: 'tv', callId: 'c1', reason: 'hangup' });
    expect(tv.level).toBe(5);
    await hold.hold({ deviceId: 'tv', callId: 'c2' });
    expect(hold.held('tv').preCallVolume).toBe(12);
    await hold.release({ deviceId: 'tv', callId: 'c2', reason: 'hangup' });
    expect(tv.level).toBe(12);
  });

  it('a new call on a device whose earlier hold was never released inherits its pre-call level', async () => {
    const tv = fakeTv(12);
    const { hold } = make(tv);
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    await hold.hold({ deviceId: 'tv', callId: 'c2' });
    expect(hold.held('tv')).toEqual({ deviceId: 'tv', preCallVolume: 12, callId: 'c2' });
    await hold.release({ deviceId: 'tv', callId: 'c1', reason: 'late' }); // the old call's release is stale
    expect(tv.level).toBe(5);
    await hold.release({ deviceId: 'tv', callId: 'c2', reason: 'hangup' });
    expect(tv.level).toBe(12);
  });

  it('leaves a device without volume control alone', async () => {
    const tv = fakeTv(12);
    tv.volume.volumeState.mockResolvedValue({ kind: 'unsupported' });
    const { hold } = make(tv);
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    await hold.release({ deviceId: 'tv', callId: 'c1', reason: 'hangup' });
    expect(tv.writes).toEqual([]);
  });
});

describe('CallVolumeHold across a backend restart', () => {
  it('persists each held record {deviceId, preCallVolume, callId, heldAt}', async () => {
    const tv = fakeTv(12);
    const store = memoryStore();
    const { hold } = make(tv, { store, now: 7_000 });
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    expect([...store.records.values()]).toEqual([{ deviceId: 'tv', preCallVolume: 12, callId: 'c1', heldAt: 7_000 }]);
  });

  it('removes the record when the restore is confirmed, keeps it when it is not', async () => {
    const tv = fakeTv(12);
    const store = memoryStore();
    const { hold } = make(tv, { store });
    await hold.hold({ deviceId: 'tv', callId: 'c1' });
    tv.volume.volume.mockImplementationOnce(async () => { throw new Error('adb offline'); });
    await hold.release({ deviceId: 'tv', callId: 'c1', reason: 'hangup' });
    expect(store.records.get('tv')).toMatchObject({ callId: 'c1', preCallVolume: 12 });

    await hold.hold({ deviceId: 'tv', callId: 'c2' });
    expect(store.records.get('tv')).toMatchObject({ callId: 'c2', preCallVolume: 12 });
    await hold.release({ deviceId: 'tv', callId: 'c2', reason: 'hangup' });
    expect(tv.level).toBe(12);
    expect(store.records.size).toBe(0);
  });

  it('at boot restores a leftover record with a confirming read and reason boot-leftover', async () => {
    const tv = fakeTv(5);
    const store = memoryStore([{ deviceId: 'tv', preCallVolume: 12, callId: 'c-old', heldAt: 500 }]);
    const { hold, logger } = make(tv, { store });
    await hold.restoreLeftovers();
    expect(tv.writes).toEqual([12]);
    expect(tv.volume.volumeState).toHaveBeenCalledWith('tv'); // the confirming read
    expect(logger.info).toHaveBeenCalledWith('homeline.volume.restored', expect.objectContaining({
      deviceId: 'tv', callId: 'c-old', from: 5, to: 12, confirmed: true, reason: 'boot-leftover' }));
    expect(store.records.size).toBe(0);
    expect(hold.held('tv')).toBeNull();
  });

  it('a leftover whose boot restore fails is kept and logged restore_failed', async () => {
    const tv = fakeTv(5);
    tv.volume.volume.mockImplementationOnce(async () => { throw new Error('tv asleep'); });
    const store = memoryStore([{ deviceId: 'tv', preCallVolume: 12, callId: 'c-old', heldAt: 500 }]);
    const { hold, logger } = make(tv, { store });
    await hold.restoreLeftovers();
    expect(logger.warn).toHaveBeenCalledWith('homeline.volume.restore_failed', expect.objectContaining({
      deviceId: 'tv', callId: 'c-old', to: 12, reason: 'boot-leftover' }));
    expect(store.records.get('tv')).toMatchObject({ callId: 'c-old', preCallVolume: 12 });
  });

  it('a new call after a restart inherits the leftover level when the boot restore did not land', async () => {
    const tv = fakeTv(5);
    tv.volume.volume.mockImplementationOnce(async () => { throw new Error('tv asleep'); });
    const store = memoryStore([{ deviceId: 'tv', preCallVolume: 12, callId: 'c-old', heldAt: 500 }]);
    const { hold } = make(tv, { store });
    await hold.restoreLeftovers();
    await hold.hold({ deviceId: 'tv', callId: 'c2' });
    expect(hold.held('tv')).toEqual({ deviceId: 'tv', preCallVolume: 12, callId: 'c2' });
    await hold.release({ deviceId: 'tv', callId: 'c2', reason: 'hangup' });
    expect(tv.level).toBe(12);
    expect(store.records.size).toBe(0);
  });

  it('a new call that arrives while the boot restore is in flight waits for it and never reads 5', async () => {
    const gate = deferred();
    const tv = fakeTv(5, { gate, gateLevel: 12 });
    const store = memoryStore([{ deviceId: 'tv', preCallVolume: 12, callId: 'c-old', heldAt: 500 }]);
    const { hold } = make(tv, { store });
    const booting = hold.restoreLeftovers();
    await flush();
    const second = hold.hold({ deviceId: 'tv', callId: 'c2' });
    await flush();
    expect(tv.level).toBe(5);
    gate.resolve();
    await Promise.all([booting, second]);
    expect(hold.held('tv')).toEqual({ deviceId: 'tv', preCallVolume: 12, callId: 'c2' });
    await hold.release({ deviceId: 'tv', callId: 'c2', reason: 'hangup' });
    expect(tv.level).toBe(12);
  });

  it('a new call before the boot restore starts inherits the leftover, and the late boot restore leaves it alone', async () => {
    const tv = fakeTv(5);
    const store = memoryStore([{ deviceId: 'tv', preCallVolume: 12, callId: 'c-old', heldAt: 500 }]);
    const { hold } = make(tv, { store });
    await hold.hold({ deviceId: 'tv', callId: 'c2' });
    expect(hold.held('tv')).toEqual({ deviceId: 'tv', preCallVolume: 12, callId: 'c2' });
    await hold.restoreLeftovers();
    expect(tv.writes).toEqual([5]); // no restore over the live call
    expect(store.records.get('tv')).toMatchObject({ callId: 'c2', preCallVolume: 12 });
  });
});
