// tests/unit/suite/api/launch.test.mjs
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createLaunchRouter } from '#api/v1/routers/launch.mjs';

describe('POST /api/v1/launch', () => {
  let app;
  let mockLaunchService;

  beforeEach(() => {
    mockLaunchService = {
      launch: vi.fn().mockResolvedValue({
        success: true,
        contentId: 'retroarch:n64/mario-kart-64',
        targetDeviceId: 'shield-tv',
        title: 'Mario Kart 64'
      })
    };

    app = express();
    app.use(express.json());
    app.use('/api/v1/launch', createLaunchRouter({
      launchService: mockLaunchService,
      logger: { info: vi.fn(), error: vi.fn() }
    }));
  });

  it('returns 200 on successful launch', async () => {
    const res = await request(app)
      .post('/api/v1/launch')
      .send({ contentId: 'retroarch:n64/mario-kart-64', targetDeviceId: 'shield-tv' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.title).toBe('Mario Kart 64');
    expect(mockLaunchService.launch).toHaveBeenCalledWith({
      contentId: 'retroarch:n64/mario-kart-64',
      targetDeviceId: 'shield-tv'
    });
  });

  it('returns 400 when contentId missing', async () => {
    const res = await request(app)
      .post('/api/v1/launch')
      .send({ targetDeviceId: 'shield-tv' });

    expect(res.status).toBe(400);
  });

  it('delegates a missing targetDeviceId so the service can auto-resolve it', async () => {
    const res = await request(app)
      .post('/api/v1/launch')
      .send({ contentId: 'retroarch:n64/mario-kart-64' });

    expect(res.status).toBe(200);
    expect(mockLaunchService.launch).toHaveBeenCalledWith({
      contentId: 'retroarch:n64/mario-kart-64',
      targetDeviceId: undefined
    });
  });
});

describe('GET /api/v1/launch/intent', () => {
  const mount = (launchService) => {
    const app = express();
    app.use('/api/v1/launch', createLaunchRouter({ launchService, logger: { info: vi.fn(), error: vi.fn() } }));
    return app;
  };

  it('passes the calling kiosk (?device=) to the gate', async () => {
    const resolveIntent = vi.fn().mockResolvedValue({ target: 't/a', params: {} });
    const res = await request(mount({ resolveIntent })).get('/api/v1/launch/intent/retroarch:n64/mario-kart-64?device=livingroom-tv');
    expect(res.status).toBe(200);
    expect(resolveIntent).toHaveBeenCalledWith('retroarch:n64/mario-kart-64', undefined, { deviceId: 'livingroom-tv' });
  });

  it('answers a gate refusal with 403, its code and reasons', async () => {
    const refusal = Object.assign(new Error('No game time on this screen yet'), { status: 403, code: 'PLAY_TIME_NEEDED', details: { reasons: ['no_play_time'] } });
    const res = await request(mount({ resolveIntent: vi.fn().mockRejectedValue(refusal) })).get('/api/v1/launch/intent/retroarch:n64/mario-kart-64');
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'No game time on this screen yet', code: 'PLAY_TIME_NEEDED', details: { reasons: ['no_play_time'] } });
  });
});
