import {contentRequiresCamera} from '../../../../__backend/src/5_composition/policies/contentRequiresCamera.mjs';
// A load for a DIFFERENT title must never be folded into one already in flight for the
// screen (a repeated tap is the same title; a newer share is not).
import { describe, it, expect, vi } from 'vitest';
import { WakeAndLoadService } from '#apps/devices/services/WakeAndLoadService.mjs';
import { EventBusDeviceTransportGateway } from '#adapters/devices/EventBusDeviceTransportGateway.mjs';
import { testApplicationRuntime } from '../../../_lib/applicationRuntime.mjs';

const logger = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

function setup({ subscribers = 0, loadResult = { ok: false, error: 'Screen not connected (no receiver subscribed)' }, loads = null, waitForMessage = null } = {}) {
  const broadcast = vi.fn();
  const eventBus = {
    getTopicSubscriberCount: vi.fn().mockReturnValue(subscribers),
    waitForMessage: waitForMessage ?? vi.fn().mockRejectedValue(new Error('waitForMessage timed out')),
    subscribe: vi.fn().mockReturnValue(() => {}),
  };
  const device = {
    id: 'tv', screenPath: '/screen/tv', defaultVolume: null,
    hasCapability: vi.fn().mockReturnValue(false),
    powerOn: vi.fn().mockResolvedValue({ ok: true, skipped: 'no_device_control' }),
    setVolume: vi.fn(),
    prepareForContent: vi.fn().mockResolvedValue({ ok: true, coldRestart: false, cameraSkipped: true }),
    loadContent: loads ?? vi.fn().mockResolvedValue(loadResult),
  };
  const runtime = testApplicationRuntime();
  runtime.scheduler.wait = vi.fn().mockResolvedValue(undefined);
  const svc = new WakeAndLoadService({ contentRequiresCamera,
    ...runtime,
    deviceService: { get: vi.fn().mockReturnValue(device) },
    readinessPolicy: { isReady: vi.fn().mockResolvedValue({ ready: true }) },
    broadcast, eventBus,
    screenGateway: new EventBusDeviceTransportGateway({ eventBus, broadcastEvent: broadcast }),
    logger: logger(),
  });
  return { svc, broadcast, device };
}


const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

describe('WakeAndLoadService in-flight loads', () => {
  it('a load for the same title while one runs is deduplicated into it', async () => {
    const gate = deferred();
    const loads = vi.fn(() => gate.promise);
    const { svc } = setup({ subscribers: 1, loads });
    const a = svc.execute('tv', { play: 'share:s000000000001' }, { dispatchId: 'd-a' });
    const b = svc.execute('tv', { play: 'share:s000000000001' }, { dispatchId: 'd-b' });
    await new Promise((r) => setTimeout(r, 20));
    gate.resolve({ ok: true });
    const [ra, rb] = await Promise.all([a, b]);
    expect(loads).toHaveBeenCalledTimes(1);
    expect(rb).toBe(ra);
  });

  it('a load for a DIFFERENT title waits its turn and runs its own load (newest share wins)', async () => {
    const gates = [];
    const loads = vi.fn(() => { const d = deferred(); gates.push(d); return d.promise; });
    const { svc } = setup({ subscribers: 1, loads });
    const a = svc.execute('tv', { play: 'share:s000000000001' }, { dispatchId: 'd-a' });
    const b = svc.execute('tv', { play: 'share:s000000000002' }, { dispatchId: 'd-b' });
    await new Promise((r) => setTimeout(r, 20));
    expect(loads).toHaveBeenCalledTimes(1);
    gates[0].resolve({ ok: true });
    await a;
    await new Promise((r) => setTimeout(r, 50));
    expect(loads).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(loads.mock.calls[1])).toContain('s000000000002');
    expect(JSON.stringify(loads.mock.calls[1])).not.toContain('s000000000001');
    gates[1].resolve({ ok: true });
    const rb = await b;
    expect(rb.ok).toBe(true);
    expect(rb.dispatchId).toBe('d-b');
  });
});

describe('WakeAndLoadService keeps the receiver\'s real rejection', () => {
  const rejection = vi.fn().mockResolvedValue({ ok: false, error: 'receiver rejected command: origin.kind: must be device|routine' });

  it('a WebSocket rejection is recorded as steps.load.wsError even when the URL fallback then plays', async () => {
    const { svc } = setup({ subscribers: 1, waitForMessage: rejection, loadResult: { ok: true } });
    const result = await svc.execute('tv', { play: 'share:s000000000001' }, { dispatchId: 'd-ws', origin: { kind: 'share', device: 'phone' } });
    expect(result.ok).toBe(true);
    expect(result.steps.load.wsError).toMatch(/origin\.kind/);
  });

  it('a timeout keeps its own message', async () => {
    const { svc } = setup({ subscribers: 1, waitForMessage: vi.fn().mockRejectedValue(new Error('timed out')), loadResult: { ok: true } });
    const result = await svc.execute('tv', { play: 'share:s000000000001' }, { dispatchId: 'd-ws2' });
    expect(result.steps.load.wsError).toBe('timed out');
  });
});

describe('WakeAndLoadService: the newest request wins', () => {
  const play = (n) => ({ play: `share:s00000000000${n}` });
  const playedIds = (loads) => loads.mock.calls.map((c) => JSON.stringify(c).match(/s00000000000\d/)?.[0]);

  function rig() {
    const gates = [];
    const loads = vi.fn(() => { const d = deferred(); gates.push(d); return d.promise; });
    const { svc } = setup({ subscribers: 1, loads });
    const settle = async (i) => { gates[i].resolve({ ok: true }); await new Promise((r) => setTimeout(r, 30)); };
    return { svc, loads, gates, settle };
  }
  const tick = () => new Promise((r) => setTimeout(r, 20));

  it('a burst A, B, C ends on C: B is skipped without a load', async () => {
    const { svc, loads, settle } = rig();
    const a = svc.execute('tv', play(1), { dispatchId: 'a' });
    const b = svc.execute('tv', play(2), { dispatchId: 'b' });
    const c = svc.execute('tv', play(3), { dispatchId: 'c' });
    await tick();
    await settle(0);
    const rb = await b;
    expect(rb).toMatchObject({ ok: false, superseded: true });
    await tick();
    await settle(1);
    expect((await c).ok).toBe(true);
    await a;
    expect(playedIds(loads)).toEqual(['s000000000001', 's000000000003']);
  });

  it('A, B, A ends on A (the middle one is skipped, the last one loads)', async () => {
    const { svc, loads, settle } = rig();
    const a = svc.execute('tv', play(1), { dispatchId: 'a' });
    const b = svc.execute('tv', play(2), { dispatchId: 'b' });
    const a2 = svc.execute('tv', play(1), { dispatchId: 'a2' });
    await tick();
    await settle(0);
    expect(await b).toMatchObject({ superseded: true });
    await tick();
    await settle(1);
    expect((await a2).ok).toBe(true);
    await a;
    expect(playedIds(loads)).toEqual(['s000000000001', 's000000000001']);
  });

  it('a repeat of the running title with nothing different behind it still folds in', async () => {
    const { svc, loads, settle } = rig();
    const a = svc.execute('tv', play(1), { dispatchId: 'a' });
    const a2 = svc.execute('tv', play(1), { dispatchId: 'a2' });
    await tick();
    await settle(0);
    const [ra, ra2] = await Promise.all([a, a2]);
    expect(ra2).toBe(ra);
    expect(loads).toHaveBeenCalledTimes(1);
  });
});

// A share plays the video's own id with its share as metadata (shareJob / sharePlaylist): a menu play and a share
// of the same id are different intents and must never fold together (either would lose or gain the share).
describe('WakeAndLoadService: the same id from a menu and from a share are different loads', () => {
  async function both(first, second) {
    const gates = [];
    const loads = vi.fn(() => { const d = deferred(); gates.push(d); return d.promise; });
    const { svc } = setup({ subscribers: 1, loads });
    const a = svc.execute('tv', first, { dispatchId: 'd-a' });
    const b = svc.execute('tv', second, { dispatchId: 'd-b' });
    await new Promise((r) => setTimeout(r, 20));
    expect(loads).toHaveBeenCalledTimes(1);
    gates[0].resolve({ ok: true });
    await a;
    await new Promise((r) => setTimeout(r, 50));
    expect(loads).toHaveBeenCalledTimes(2);
    gates[1].resolve({ ok: true });
    const rb = await b;
    return { loads, rb };
  }

  it('a menu play, then a share of the same id: the share runs its own load, with its shareJob', async () => {
    const { loads, rb } = await both({ play: 'youtube:qr0f6t2UbOo' }, { play: 'youtube:qr0f6t2UbOo', shareJob: 's000000000001' });
    expect(JSON.stringify(loads.mock.calls[1])).toContain('s000000000001');
    expect(rb.dispatchId).toBe('d-b');
  });

  it('a share, then a menu play of the same id: the menu play runs its own load, with no share', async () => {
    const { loads, rb } = await both({ play: 'youtube:qr0f6t2UbOo', shareJob: 's000000000001' }, { play: 'youtube:qr0f6t2UbOo' });
    expect(JSON.stringify(loads.mock.calls[1])).not.toContain('shareJob');
    expect(rb.dispatchId).toBe('d-b');
  });

  it('the same share twice still folds into one load', async () => {
    const gate = deferred();
    const loads = vi.fn(() => gate.promise);
    const { svc } = setup({ subscribers: 1, loads });
    const q = { play: 'youtube:qr0f6t2UbOo', shareJob: 's000000000001' };
    const a = svc.execute('tv', q, { dispatchId: 'd-a' });
    const b = svc.execute('tv', { ...q }, { dispatchId: 'd-b' });
    await new Promise((r) => setTimeout(r, 20));
    gate.resolve({ ok: true });
    const [ra, rb] = await Promise.all([a, b]);
    expect(loads).toHaveBeenCalledTimes(1);
    expect(rb).toBe(ra);
  });
});
