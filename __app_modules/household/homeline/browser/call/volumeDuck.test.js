import { describe, expect, it, vi } from 'vitest';
import { createVolumeDuck } from './volumeDuck.js';

const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const logger = () => ({ info: vi.fn(), warn: vi.fn() });

// A fake TV: GET .../volume reads the level, GET .../volume/N sets it.
function fakeTv(level, { gate } = {}) {
  const tv = { level, writes: [] };
  tv.api = vi.fn(async path => {
    const set = /\/volume\/(\d+)$/.exec(path);
    if (set) {
      if (gate && Number(set[1]) === 5) await gate.promise;
      tv.writes.push(Number(set[1])); tv.level = Number(set[1]); return { ok: true };
    }
    return { ok: true, level: tv.level };
  });
  return tv;
}

describe('createVolumeDuck', () => {
  it('restore writes the pre-call level 12, not 50', async () => {
    const tv = fakeTv(12); const log = logger();
    const duck = createVolumeDuck({ api: tv.api, deviceId: 'tv', logger: log });
    await duck.duck();
    expect(tv.level).toBe(5);
    await duck.restore();
    expect(tv.writes).toEqual([5, 12]);
    expect(tv.level).toBe(12);
    expect(log.info).toHaveBeenCalledWith('homeline.volume.restored', { from: 5, to: 12, confirmed: true });
  });

  it('call ends before the duck lands -> restore 12', async () => {
    const gate = deferred(); const tv = fakeTv(12, { gate });
    const duck = createVolumeDuck({ api: tv.api, deviceId: 'tv', logger: logger() });
    const ducking = duck.duck();
    await Promise.resolve(); await Promise.resolve();
    const restoring = duck.restore(); // hang-up while the duck write is still in flight
    gate.resolve();
    await Promise.all([ducking, restoring]);
    expect(tv.writes).toEqual([5, 12]);
    expect(tv.level).toBe(12);
  });

  it('a connection flap (duck again in the same tick) still restores 12', async () => {
    const tv = fakeTv(12);
    const duck = createVolumeDuck({ api: tv.api, deviceId: 'tv', logger: logger() });
    const first = duck.duck();
    const second = duck.duck(); // connected -> disconnected -> connected
    await Promise.all([first, second]);
    await duck.restore();
    expect(tv.writes).toEqual([5, 12]);
    expect(tv.level).toBe(12);
  });

  it('defaults to 50 only when the read failed', async () => {
    const tv = fakeTv(12);
    const api = vi.fn(async (path, ...rest) => (/\/volume$/.test(path) ? Promise.reject(new Error('down')) : tv.api(path, ...rest)));
    const duck = createVolumeDuck({ api, deviceId: 'tv', logger: logger() });
    await duck.duck(); await duck.restore();
    expect(tv.writes).toEqual([5, 50]);
  });
});
