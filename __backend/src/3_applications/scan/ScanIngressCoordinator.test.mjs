/**
 * ScanIngressCoordinator — colocated gap tests.
 *
 * The broad behaviour suite for this module lives at
 * `tests/unit/composition/scanDispatch.test.mjs` (it imports the compatibility
 * re-export `#composition/modules/scanDispatch.mjs`). These cases cover what
 * that suite does not: the product operation id, the exact edge of the 30 s
 * repeat window, a late failure that must not release a NEWER scan's window,
 * and per-scan timestamp binding under concurrency (the reason the module
 * builds a dispatcher per scan).
 *
 * Collaborators are the injected use cases — the module's own edges.
 */
import { describe, it, expect, vi } from 'vitest';
import { createScanDispatch } from './ScanIngressCoordinator.mjs';

const makeLogger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), sampled: vi.fn() });

/** A promise the test settles by hand. */
function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function build(over = {}) {
  const execute = over.execute ?? vi.fn(async () => ({ ok: true }));
  const handleEvent = over.handleEvent ?? vi.fn(async () => ({ ok: true }));
  const barcodeLogger = makeLogger();
  const deps = {
    schoolLifecycle: null,
    schoolCalcResultImporter: null,
    triggerDispatchService: { handleEvent },
    relayInstances: { fridge: { route: 'nutribot' }, hall: { route: 'content' } },
    relayConfig: {},
    applyScanToComposition: null,
    getObservationService: () => null,
    getLogFoodFromUPC: () => ({ execute }),
    nutribotIdentity: { defaultUserId: () => 'learner-a', conversationIdFor: () => 'telegram:b1_c2' },
    screenNames: ['office'],
    urlRules: [],
    logger: makeLogger(),
    barcodeLogger,
    now: over.now ?? (() => 0),
  };
  return { scan: createScanDispatch(deps), execute, handleEvent, barcodeLogger, deps };
}

const UPC = '037000338369';
const productScan = (over = {}) => ({ device: 'fridge', route: 'nutribot', code: UPC, ...over });

describe('product operation id', () => {
  it('derives a stable operation id from the reader and the relay event id', async () => {
    const h = build();
    await h.scan.handleScan(productScan({ eventId: 'evt-17' }));
    expect(h.execute).toHaveBeenCalledTimes(1);
    expect(h.execute.mock.calls[0][0]).toMatchObject({ upc: UPC, operationId: 'scan:fridge:evt-17', userId: 'learner-a' });
  });

  it('sends no operation id at all when the relay carried no event id', async () => {
    const h = build();
    await h.scan.handleScan(productScan());
    expect(Object.hasOwn(h.execute.mock.calls[0][0], 'operationId')).toBe(false);
  });
});

describe('product repeat window edges', () => {
  it('suppresses at 29.999 s and accepts again at exactly 30 s', async () => {
    let t = 1_000_000;
    const h = build({ now: () => t });
    await h.scan.handleScan(productScan());
    t += 29_999;
    await expect(h.scan.handleScan(productScan())).resolves.toMatchObject({ ok: false });
    t += 1;
    await h.scan.handleScan(productScan());
    expect(h.execute).toHaveBeenCalledTimes(2);
  });

  it('a late failure of an expired scan does not release the window a newer scan armed', async () => {
    let t = 1_000_000;
    const first = deferred();
    const execute = vi.fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementation(async () => ({ ok: true }));
    const h = build({ now: () => t, execute });

    await h.scan.handleScan(productScan());          // A: lookup still in flight
    t += 31_000;
    await h.scan.handleScan(productScan());          // B: A's window expired, B arms a new one
    first.reject(new Error('gateway timeout'));      // A finally fails
    await new Promise((resolve) => setImmediate(resolve));

    t += 1_000;
    await expect(h.scan.handleScan(productScan())).resolves.toMatchObject({ ok: false }); // C: still B's window
    expect(execute).toHaveBeenCalledTimes(2);
    expect(h.barcodeLogger.warn).toHaveBeenCalledWith('barcode_relay.nutribot.dispatch.failed', expect.objectContaining({ error: 'gateway timeout' }));
  });
});

describe('per-scan timestamp binding', () => {
  it('keeps each scan’s own relay timestamp, even while an earlier dispatch is still pending', async () => {
    const slow = deferred();
    const handleEvent = vi.fn()
      .mockImplementationOnce(() => slow.promise)
      .mockImplementation(async () => ({ ok: true }));
    const h = build({ handleEvent });

    const a = h.scan.handleScan({ device: 'hall', route: 'content', code: 'office:plex:1', ts: '2026-11-29 08:00:00' });
    const b = h.scan.handleScan({ device: 'hall', route: 'content', code: 'office:plex:2', ts: '2026-11-29 08:00:05' });
    await Promise.all([a, b]);
    slow.resolve({ ok: true });

    const seen = handleEvent.mock.calls.map(([event]) => [event.value, event.meta.timestamp]);
    expect(seen).toEqual([
      ['office:plex:1', '2026-11-29 08:00:00'],
      ['office:plex:2', '2026-11-29 08:00:05'],
    ]);
  });

  it('answers a content scan without waiting for the screen', async () => {
    const never = deferred();
    const h = build({ handleEvent: vi.fn(() => never.promise) });
    const result = await h.scan.handleScan({ device: 'hall', route: 'content', code: 'office:plex:1', ts: 'x' });
    expect(result).toMatchObject({ status: 'dispatched' });
  });
});

// 2026-12-02: a scan held in the relay's outage queue arrives minutes late. A
// book or a food log is still worth recording; a "play this" is not — the
// child has walked away, and a film starting by itself is a fault.
describe('replayed scans: per-action age limit', () => {
  const MIN = 60_000;

  it('does not start a content scan that waited longer than 30 s', async () => {
    const h = build();
    const result = await h.scan.handleScan({ device: 'hall', route: 'content', code: 'office:plex:1', ts: 'x', delayedMs: 45_000 });
    expect(h.handleEvent).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false });
    expect(h.barcodeLogger.info).toHaveBeenCalledWith('scan.replay.stale', expect.objectContaining({ namespace: 'content', delayedMs: 45_000 }));
  });

  it('still starts a content scan that waited a few seconds', async () => {
    const h = build();
    await h.scan.handleScan({ device: 'hall', route: 'content', code: 'office:plex:1', ts: 'x', delayedMs: 4_000 });
    expect(h.handleEvent).toHaveBeenCalledTimes(1);
  });

  it('records a book scanned eight minutes ago, refuses one from eleven minutes ago', async () => {
    const book = { receive: vi.fn(async () => ({ status: 'pending' })) };
    const h = build();
    const scan = createScanDispatch({ ...h.deps, book });
    await scan.handleScan({ device: 'fridge', route: 'nutribot', code: '9780064400558', eventId: 'a', delayedMs: 8 * MIN });
    await scan.handleScan({ device: 'fridge', route: 'nutribot', code: '9780064400558', eventId: 'b', delayedMs: 11 * MIN });
    expect(book.receive).toHaveBeenCalledTimes(1);
    expect(book.receive.mock.calls[0][0]).toMatchObject({ eventId: 'a' });
  });

  it('logs a food scan held nine minutes', async () => {
    const h = build();
    await h.scan.handleScan(productScan({ eventId: 'evt-9', delayedMs: 9 * MIN }));
    expect(h.execute).toHaveBeenCalledTimes(1);
  });
});

// Review 2026-12-02: `sch:` console tokens start media, launches and prints —
// live actions. Only `sch:r1:` result records are records.
describe('replayed school scans: live tokens vs result records', () => {
  const MIN = 60_000;
  function schoolHarness() {
    const handleScan = vi.fn(async () => ({ ok: true }));
    const execute = vi.fn(async () => ({ ok: true }));
    const h = build();
    const scan = createScanDispatch({
      ...h.deps,
      schoolLifecycle: { handlesCode: (code) => code.startsWith('sch:'), handleScan },
      schoolCalcResultImporter: { execute },
    });
    return { scan, handleScan, execute, barcodeLogger: h.barcodeLogger };
  }

  it('refuses a select/media school token that waited 45 s', async () => {
    const h = schoolHarness();
    await h.scan.handleScan({ device: 'fridge', route: 'nutribot', code: 'sch:select_unit:u1', delayedMs: 45_000 });
    await h.scan.handleScan({ device: 'fridge', route: 'nutribot', code: 'sch:media_action:play', delayedMs: 45_000 });
    expect(h.handleScan).not.toHaveBeenCalled();
    expect(h.barcodeLogger.info).toHaveBeenCalledWith('scan.replay.stale', expect.objectContaining({ namespace: 'school', replayClass: 'school' }));
  });

  it('still acts on a school token that waited a few seconds', async () => {
    const h = schoolHarness();
    await h.scan.handleScan({ device: 'fridge', route: 'nutribot', code: 'sch:select_unit:u1', delayedMs: 5_000 });
    expect(h.handleScan).toHaveBeenCalledTimes(1);
  });

  it('imports an sch:r1: result record held eight minutes, refuses one held eleven', async () => {
    const h = schoolHarness();
    await h.scan.handleScan({ device: 'fridge', route: 'nutribot', code: 'sch:r1:abc', delayedMs: 8 * MIN });
    await h.scan.handleScan({ device: 'fridge', route: 'nutribot', code: 'sch:r1:def', delayedMs: 11 * MIN });
    await new Promise((r) => setImmediate(r));
    expect(h.execute).toHaveBeenCalledTimes(1);
    expect(h.execute.mock.calls[0][0]).toMatchObject({ record: 'sch:r1:abc' });
  });
});
