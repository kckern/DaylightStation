// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { createBarcodeRelay } from './barcodeRelay.mjs';

const MIN = 60_000;
const quietLogger = () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() });

function harness({ now } = {}) {
  let listener;
  const relayGateway = { subscribe: (fn) => { listener = fn; return () => { listener = null; }; } };
  const onScan = vi.fn();
  const dayLog = { append: vi.fn(async () => {}) };
  const logger = quietLogger();
  let t = 1_000_000;
  const clock = now ?? { now: () => t };
  createBarcodeRelay({ relayGateway, onScan, dayLog, logger, clock });
  return {
    onScan, dayLog, logger,
    advance(ms) { t += ms; },
    ingest(payload) { return listener(payload); },
  };
}

const scan = (over = {}) => ({ source: 'barcode-relay', device: 'nutribot-upc', route: 'nutribot', code: '9780064400558', ts: 'x', ...over });

// 2026-12-02: the relay now replays a scan until the backend acknowledges it,
// so the same physical scan can arrive twice (sent, socket died before the
// ack, replayed on reconnect). The device-made event id is the identity.
describe('barcode relay: replay dedupe by device event id', () => {
  it('acts on a replayed scan once', async () => {
    const h = harness();
    h.ingest(scan({ eventId: '164-a1b2-7', eventIdOrigin: 'device' }));
    h.advance(5_000);
    h.ingest(scan({ eventId: '164-a1b2-7', eventIdOrigin: 'device', delayedMs: 5_000 }));
    await Promise.resolve(); await new Promise((r) => setImmediate(r));
    expect(h.onScan).toHaveBeenCalledTimes(1);
    expect(h.dayLog.append).toHaveBeenCalledTimes(1);
    expect(h.logger.info).toHaveBeenCalledWith('barcode_relay.scan.duplicate', expect.objectContaining({ eventId: '164-a1b2-7', device: 'nutribot-upc' }));
  });

  it('treats the same id from a different reader as a different scan', () => {
    const h = harness();
    h.ingest(scan({ eventId: '1-0000-1', eventIdOrigin: 'device' }));
    h.ingest(scan({ device: 'other-reader', eventId: '1-0000-1', eventIdOrigin: 'device' }));
    expect(h.onScan).toHaveBeenCalledTimes(2);
  });

  it('never dedupes server-minted ids: two real scans of one book are two scans', () => {
    const h = harness();
    h.ingest(scan({ eventId: 'uuid-1', eventIdOrigin: 'server' }));
    h.ingest(scan({ eventId: 'uuid-1', eventIdOrigin: 'server' }));
    h.ingest(scan({ eventId: 'uuid-2' }));
    expect(h.onScan).toHaveBeenCalledTimes(3);
  });

  it('forgets an id after the dedupe window (longer than the longest replay age)', () => {
    const h = harness();
    h.ingest(scan({ eventId: '9-ffff-1', eventIdOrigin: 'device' }));
    h.advance(15 * MIN - 1);
    h.ingest(scan({ eventId: '9-ffff-1', eventIdOrigin: 'device' }));
    expect(h.onScan).toHaveBeenCalledTimes(1);
    h.advance(2);
    h.ingest(scan({ eventId: '9-ffff-1', eventIdOrigin: 'device' }));
    expect(h.onScan).toHaveBeenCalledTimes(2);
  });

  it('reports whether it took the scan, so the gateway acks a duplicate too', () => {
    const h = harness();
    expect(h.ingest(scan({ eventId: '2-0001-1', eventIdOrigin: 'device' }))).toBe('accepted');
    expect(h.ingest(scan({ eventId: '2-0001-1', eventIdOrigin: 'device' }))).toBe('duplicate');
  });
});
