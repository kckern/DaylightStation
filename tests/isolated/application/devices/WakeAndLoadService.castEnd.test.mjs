import {contentRequiresCamera} from '../../../../__backend/src/5_composition/policies/contentRequiresCamera.mjs';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WakeAndLoadService, resolveCastEndOfQueue } from '#apps/devices/services/WakeAndLoadService.mjs';
import { EventBusDeviceTransportGateway } from '#adapters/devices/EventBusDeviceTransportGateway.mjs';
import { WebSocketContentAdapter } from '#adapters/devices/WebSocketContentAdapter.mjs';
import { DeviceContentDispatchService } from '#apps/devices/services/DeviceContentDispatchService.mjs';
import { buildDispatchUrl } from "../../../../__app_modules/media/media/browser/cast/dispatchUrl.js";
import { AUTOPLAY_ACTIONS, autoplayToAction, parseAutoplayParams } from '../../../../frontend/src/lib/parseAutoplayParams.js';
import { testApplicationRuntime } from '../../../_lib/applicationRuntime.mjs';

function makeLogger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeDevice(overrides = {}) {
  return {
    id: 'tv',
    screenPath: '/screen/tv',
    defaultVolume: 10,
    hasCapability: vi.fn().mockReturnValue(false),
    powerOn: vi.fn().mockResolvedValue({ ok: true, verified: true, elapsedMs: 50 }),
    setVolume: vi.fn().mockResolvedValue({ ok: true }),
    prepareForContent: vi.fn().mockResolvedValue({ ok: true, coldRestart: false, cameraAvailable: true }),
    loadContent: vi.fn().mockResolvedValue({ ok: true }),
    ...overrides,
  };
}


// Cast mode: a person's device starting a programme on a screen that can
// power off ends with the screen off, unless the caller said otherwise.
describe('resolveCastEndOfQueue', () => {
  const cast = { origin: { kind: 'device', id: 'browser:abc' }, canPowerOff: true };

  it('a cast that replaces the programme on a powerable screen ends with the screen off', () => {
    expect(resolveCastEndOfQueue({ play: 'plex:1' }, cast)).toEqual({ mode: 'off', reason: 'cast-default' });
    const itemAction = JSON.stringify({ kind: 'playNow', operationId: 'o', tappedAt: 1, item: { contentId: 'plex:1' } });
    expect(resolveCastEndOfQueue({ play: 'plex:1', itemAction }, cast).mode).toBe('off');
  });

  it('an explicit end mode always wins — the hook for other behaviours', () => {
    expect(resolveCastEndOfQueue({ play: 'plex:1', endOfQueue: 'repeat' }, cast)).toEqual({ mode: 'repeat', reason: 'explicit' });
    expect(resolveCastEndOfQueue({ play: 'plex:1', endOfQueue: 'stop' }, cast).mode).toBe('stop');
    expect(resolveCastEndOfQueue({ play: 'plex:1', endOfQueue: 'explode' }, cast)).toEqual({ mode: null, reason: 'invalid' });
  });

  it('automations, Adds, Show briefly, a trigger end and an unpowered screen change nothing', () => {
    expect(resolveCastEndOfQueue({ play: 'plex:1' }, { ...cast, origin: { kind: 'routine' } }).reason).toBe('not-a-cast');
    expect(resolveCastEndOfQueue({ queue: 'plex:1', op: 'add' }, cast).reason).toBe('not-a-replace');
    expect(resolveCastEndOfQueue({ play: 'plex:1', op: 'play-next' }, cast).reason).toBe('not-a-replace');
    const add = JSON.stringify({ kind: 'add', operationId: 'o', tappedAt: 1, item: { contentId: 'plex:1' } });
    expect(resolveCastEndOfQueue({ play: 'plex:1', itemAction: add }, cast).reason).toBe('not-a-replace');
    expect(resolveCastEndOfQueue({ play: 'plex:1', brief: '1' }, cast).reason).toBe('brief');
    expect(resolveCastEndOfQueue({ play: 'plex:1' }, { ...cast, endBehavior: 'tv-off' }).reason).toBe('end-behavior');
    expect(resolveCastEndOfQueue({ play: 'plex:1' }, { ...cast, canPowerOff: false }).reason).toBe('no-power-control');
  });
});

describe('WakeAndLoadService cast end mode reaches the screen', () => {
  let svc; let device; let broadcast; let eventBus;
  beforeEach(() => {
    broadcast = vi.fn();
    eventBus = {
      getTopicSubscriberCount: vi.fn().mockReturnValue(1),
      waitForMessage: vi.fn().mockResolvedValue({ topic: 'device-ack', deviceId: 'tv', commandId: 'd', ok: true }),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    device = makeDevice({ hasCapability: vi.fn((cap) => cap === 'deviceControl') });
    svc = new WakeAndLoadService({ contentRequiresCamera,
      ...testApplicationRuntime(),
      deviceService: { get: vi.fn().mockReturnValue(device) },
      readinessPolicy: { isReady: vi.fn().mockResolvedValue({ ready: true }) },
      broadcast, eventBus,
      screenGateway: new EventBusDeviceTransportGateway({ eventBus, broadcastEvent: broadcast }),
      logger: makeLogger(),
    });
  });
  const queueParams = () => broadcast.mock.calls.map(([m]) => m).filter((m) => m?.command === 'queue').at(-1)?.params;
  const castOrigin = { origin: { kind: 'device', id: 'browser:abc' } };

  it('warm (WS) and cold (URL) both carry endOfQueue=off for a cast', async () => {
    await svc.execute('tv', { play: 'plex:1' }, { dispatchId: 'd', ...castOrigin });
    expect(queueParams()).toMatchObject({ op: 'play-now', contentId: 'plex:1', endOfQueue: 'off' });
    eventBus.getTopicSubscriberCount.mockReturnValue(0);
    await svc.execute('tv', { play: 'plex:1' }, { dispatchId: 'cold', ...castOrigin });
    const coldQuery = device.loadContent.mock.calls.at(-1)[1];
    expect(autoplayToAction(parseAutoplayParams(`?${new URLSearchParams(coldQuery)}`, AUTOPLAY_ACTIONS))).toMatchObject({
      event: 'media:queue-op', payload: { op: 'play-now', contentId: 'plex:1', endOfQueue: 'off', commandId: 'cold' },
    });
  });

  it('an item action from Media keeps its end mode on the queue op', async () => {
    const itemAction = { kind: 'playNow', operationId: 'op-1', tappedAt: 1000, clearRest: false, item: { contentId: 'plex:1', format: 'video' } };
    await svc.execute('tv', { play: 'plex:1', itemAction: JSON.stringify(itemAction) }, { dispatchId: 'd', ...castOrigin });
    expect(queueParams()).toMatchObject({ op: 'item-action', kind: 'playNow', endOfQueue: 'off' });
  });

  it('an automation load carries no end mode', async () => {
    await svc.execute('tv', { play: 'plex:1' }, { dispatchId: 'd' });
    expect(queueParams().endOfQueue).toBeUndefined();
  });
});
