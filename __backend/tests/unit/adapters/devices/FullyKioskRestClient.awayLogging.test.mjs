/**
 * FullyKioskRestClient — a kiosk that stops answering is one warning, not one
 * per poll, and its return is one info line.
 */
import { describe, it, expect, vi } from 'vitest';
import { FullyKioskRestClient } from '#adapters/devices/FullyKioskRestClient.mjs';

function makeClient() {
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  let up = false;
  const httpClient = { get: vi.fn(async () => {
    if (!up) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    return { status: 200, data: { status: 'OK' } };
  }) };
  const client = new FullyKioskRestClient({ host: 'kiosk.test', password: 'pw' }, { httpClient, logger });
  return { client, logger, bringUp: () => { up = true; } };
}
const named = (fn, name) => fn.mock.calls.filter(([e]) => e === name);

describe('FullyKioskRestClient — away logging', () => {
  it('warns once for a kiosk that keeps failing, then reports its return', async () => {
    const { client, logger, bringUp } = makeClient();
    for (let i = 0; i < 20; i++) expect((await client.command('deviceInfo')).code).toBe('UNREACHABLE');
    expect(named(logger.warn, 'fullykiosk.rest.response')).toHaveLength(1);
    bringUp();
    expect((await client.command('deviceInfo')).ok).toBe(true);
    expect(named(logger.info, 'fullykiosk.device.reachable')[0][1]).toMatchObject({ failures: 20 });
  });

  it('never folds a rejection from a kiosk that is up', async () => {
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const httpClient = { get: vi.fn(async () => ({ status: 200, data: { status: 'Error', statustext: 'Unknown command' } })) };
    const client = new FullyKioskRestClient({ host: 'kiosk.test' }, { httpClient, logger });
    await client.command('x');
    await client.command('x');
    expect(named(logger.warn, 'fullykiosk.rest.response')).toHaveLength(2);
  });
});
