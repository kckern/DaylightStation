import { describe, it, expect, vi } from 'vitest';
import { createDeferredLogger } from './deferredLogger.mjs';

describe('createDeferredLogger', () => {
  it('writes early events at once, holds them, and replays them once logging is ready', () => {
    let ready = false;
    const real = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const write = vi.fn();
    const log = createDeferredLogger(() => real, { write, isReady: () => ready });

    log.info('secrets.infisical.loaded', { name: 'a' });
    log.error('secrets.infisical.load_failed', { name: 'b' });
    expect(write).toHaveBeenCalledTimes(2);
    expect(real.info).not.toHaveBeenCalled();
    expect(log.flush()).toBe(0); // not ready yet

    ready = true;
    expect(log.flush()).toBe(2);
    expect(real.info).toHaveBeenCalledWith('secrets.infisical.loaded', { name: 'a', deferred: true });
    expect(real.error).toHaveBeenCalledWith('secrets.infisical.load_failed', { name: 'b', deferred: true });
    expect(log.flush()).toBe(0);

    log.warn('later', { n: 1 });
    expect(real.warn).toHaveBeenCalledWith('later', { n: 1 });
    expect(write).toHaveBeenCalledTimes(2);
  });
});
