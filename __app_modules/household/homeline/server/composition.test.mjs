import { describe, expect, it, vi } from 'vitest';
import { createHomelineLease } from './composition.mjs';

const flush = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

describe('createHomelineLease', () => {
  it('restores a volume hold the previous process left behind', async () => {
    const tv = { level: 5, writes: [] };
    const volumeService = {
      volumeState: vi.fn(async () => ({ kind: 'ok', result: { ok: true, level: tv.level } })),
      volume: vi.fn(async (deviceId, to) => { tv.writes.push(to); tv.level = to; return { kind: 'ok', result: { ok: true } }; }),
    };
    const stored = new Map([['tv', { deviceId: 'tv', preCallVolume: 14, callId: 'c-old', heldAt: 1 }]]);
    const volumeHoldStore = {
      list: () => [...stored.values()],
      put: record => stored.set(record.deviceId, record),
      remove: ({ deviceId, callId }) => { if (stored.get(deviceId)?.callId === callId) stored.delete(deviceId); },
    };
    const logger = { info: vi.fn(), warn: vi.fn(), debug: vi.fn() };
    createHomelineLease({ deviceService: { get: () => null }, wakeAndLoadService: null, volumeService, volumeHoldStore,
      logger, clock: { now: () => 1_000 }, scheduler: { after: () => () => {}, wait: async () => {} } });
    await flush();
    expect(tv.writes).toEqual([14]);
    expect(stored.size).toBe(0);
    expect(logger.info).toHaveBeenCalledWith('homeline.volume.restored', expect.objectContaining({
      callId: 'c-old', to: 14, reason: 'boot-leftover' }));
  });
});
