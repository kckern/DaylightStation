import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createDeviceRouter } from './device.mjs';
import { DeviceSessionApiService } from '#apps/devices/services/DeviceSessionApiService.mjs';
import { RoutingSessionControl } from '#apps/devices/services/RoutingSessionControl.mjs';
import { HubSessionControl } from '../../../../../__app_modules/media/media/server/application/playback-hub/HubSessionControl.mjs';

const quiet = { info() {}, warn() {}, debug() {}, error() {} };
const appWith = (sessionService) => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/device', createDeviceRouter({ sessionService }));
  return app;
};

describe('device session API: UNSUPPORTED', () => {
  it('answers 422 with the plain reason', async () => {
    const sessionService = {
      configured: () => true,
      config: vi.fn().mockResolvedValue({ ok: false, code: 'UNSUPPORTED', error: "Repeat can't change on a speaker." }),
    };
    const res = await request(appWith(sessionService)).put('/api/v1/device/speaker-grey/session/repeat').send({ mode: 'all', commandId: 'c1' });
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ ok: false, code: 'UNSUPPORTED', error: "Repeat can't change on a speaker." });
  });
});

describe('device session API → playback hub (end to end, fake hub)', () => {
  function rig() {
    const hub = { playback: vi.fn(async (slot, action, body) => ({ ok: true, body: action === 'volume' ? { ok: true, volume: Math.min(body.volume, 70) } : { ok: true } })) };
    const configRepository = { getConfig: async () => ({ findDevice: (color) => {
      if (color !== 'grey') throw Object.assign(new Error('nope'), { name: 'EntityNotFoundError' });
      return { position: { value: 5 }, extras: { label: 'Bedroom Bulb Speaker' } };
    } }) };
    const liveness = { getLastSnapshot: () => ({ online: true, snapshot: { state: 'playing', position: 10, meta: { updatedAt: new Date().toISOString() } } }) };
    const refresh = vi.fn(async () => true);
    const speakers = new HubSessionControl({ gateway: hub, configRepository, livenessService: liveness, refresh, logger: quiet });
    const screens = {
      sendCommand: vi.fn(async () => ({ ok: true, commandId: 'screen' })),
      transport: vi.fn(async () => ({ ok: true, commandId: 'screen' })),
      queue: vi.fn(), config: vi.fn(async () => ({ ok: true, commandId: 'screen' })), input: vi.fn(), claim: vi.fn(),
      getSnapshot: (id) => liveness.getLastSnapshot(id), waitForStateChange: vi.fn(),
    };
    const sessionService = new DeviceSessionApiService({ sessionControl: new RoutingSessionControl({ screens, speakers }), logger: quiet });
    return { app: appWith(sessionService), hub, screens, refresh };
  }

  it('pause reaches the hub', async () => {
    const r = rig();
    const res = await request(r.app).post('/api/v1/device/speaker-grey/session/transport').send({ action: 'pause', commandId: 'p1' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, commandId: 'p1' });
    expect(r.hub.playback).toHaveBeenCalledWith(5, 'pause', undefined);
    expect(r.screens.transport).not.toHaveBeenCalled();
    expect(r.refresh).toHaveBeenCalled();
  });

  it('volume reaches the hub and answers the volume set', async () => {
    const r = rig();
    const res = await request(r.app).put('/api/v1/device/speaker-grey/session/volume').send({ level: 90, commandId: 'v1' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, commandId: 'v1', volume: 70 });
    expect(r.hub.playback).toHaveBeenCalledWith(5, 'volume', { volume: 90 });
  });

  it('a screen still goes to the screen control', async () => {
    const r = rig();
    const res = await request(r.app).post('/api/v1/device/office-tv/session/transport').send({ action: 'pause', commandId: 's1' });
    expect(res.status).toBe(200);
    expect(r.screens.transport).toHaveBeenCalled();
    expect(r.hub.playback).not.toHaveBeenCalled();
  });

  it('shuffle on a speaker is a 422; a D-pad press too', async () => {
    const r = rig();
    expect((await request(r.app).put('/api/v1/device/speaker-grey/session/shuffle').send({ enabled: true, commandId: 'x1' })).status).toBe(422);
    expect((await request(r.app).post('/api/v1/device/speaker-grey/input').send({ action: 'select', commandId: 'x2' })).status).toBe(422);
    expect(r.hub.playback).not.toHaveBeenCalled();
  });
});
