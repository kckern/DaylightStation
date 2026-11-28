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
