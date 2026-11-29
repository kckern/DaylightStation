import { describe, it, expect, vi } from 'vitest';
import { createEffectClient } from './effectClient.js';

const ok = (json) => ({ ok: true, status: 200, json: async () => json });

describe('createEffectClient', () => {
  it('posts the effect id and phase with keepalive', async () => {
    const fetchImpl = vi.fn(async () => ok({ status: 'applied' }));
    const run = createEffectClient({ fetchImpl });
    await run('underground_lights', 'enter', { game: 'super-mario-land', reason: 'state' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('/api/v1/emulator/effects/underground_lights');
    expect(init.method).toBe('POST');
    expect(init.keepalive).toBe(true);
    expect(JSON.parse(init.body)).toEqual({ phase: 'enter', game: 'super-mario-land', reason: 'state' });
  });

  it('refuses malformed ids and phases without a request', async () => {
    const fetchImpl = vi.fn();
    const logger = { warn: vi.fn() };
    const run = createEffectClient({ fetchImpl, logger });
    expect(await run('../x', 'enter')).toBeNull();
    expect(await run('ok', 'toggle')).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it('never throws on a network or HTTP failure', async () => {
    const logger = { warn: vi.fn() };
    const down = createEffectClient({ fetchImpl: vi.fn(async () => { throw new Error('offline'); }), logger, setTimer: () => {} });
    expect(await down('x', 'exit')).toBeNull();
    const notFound = createEffectClient({ fetchImpl: vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ error: 'unknown effect' }) })), logger });
    expect(await notFound('x', 'exit')).toBeNull();
    expect(logger.warn.mock.calls.map(([e]) => e)).toEqual(['emulator.effect.request-error', 'emulator.effect.request-failed']);
  });

  it('sends an exit again after the server restarts, until it lands', async () => {
    const timers = [];
    const responses = [{ ok: false, status: 502, json: async () => null }, 'offline', ok({ status: 'applying' })];
    const fetchImpl = vi.fn(async () => { const r = responses.shift(); if (r === 'offline') throw new Error('offline'); return r; });
    const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
    const run = createEffectClient({ fetchImpl, logger, setTimer: (fn, ms) => timers.push({ fn, ms }) });
    expect(await run('battle_lights', 'exit')).toBeNull();
    expect(timers.map((t) => t.ms)).toEqual([2000]);
    await timers.shift().fn();
    expect(timers.map((t) => t.ms)).toEqual([5000]);
    await timers.shift().fn();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(JSON.parse(fetchImpl.mock.calls[2][1].body).phase).toBe('exit');
    expect(timers).toEqual([]);
  });

  it('a newer request for the effect stands the old retry down; a 4xx is never retried', async () => {
    const timers = [];
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 502, json: async () => null }));
    const run = createEffectClient({ fetchImpl, logger: {}, setTimer: (fn, ms) => timers.push({ fn, ms }) });
    await run('battle_lights', 'exit');
    fetchImpl.mockImplementation(async () => ok({ status: 'applying' }));
    await run('battle_lights', 'enter');
    await timers.shift().fn();
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    const notFound = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) }));
    const timers2 = [];
    await createEffectClient({ fetchImpl: notFound, logger: {}, setTimer: (fn, ms) => timers2.push(fn) })('x', 'exit');
    expect(timers2).toEqual([]);
  });

  it('gives up after the last rung', async () => {
    const timers = [];
    const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
    const run = createEffectClient({ fetchImpl: vi.fn(async () => { throw new Error('offline'); }), logger,
      setTimer: (fn) => timers.push(fn), retryDelaysMs: [1, 1] });
    await run('battle_lights', 'exit');
    await timers.shift()();
    await timers.shift()();
    expect(timers).toEqual([]);
    expect(logger.warn.mock.calls.map(([e]) => e)).toEqual(['emulator.effect.request-error', 'emulator.effect.request-gave-up']);
  });
});
