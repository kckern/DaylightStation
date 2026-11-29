import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createDeviceRouter } from './device.mjs';

function appWith(sessionService) {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/device', createDeviceRouter({ sessionService }));
  return app;
}

const service = () => ({ configured: () => true, config: vi.fn().mockResolvedValue({ ok: true, commandId: 'c1' }) });

describe('PUT /device/:id/session/rate (playback speed from a remote)', () => {
  it('sends the rate to the screen as the playbackRate config setting', async () => {
    const s = service();
    const res = await request(appWith(s)).put('/api/v1/device/office-tv/session/rate').send({ rate: 1.5, commandId: 'c1' });
    expect(res.status).toBe(200);
    expect(s.config).toHaveBeenCalledWith('office-tv', { setting: 'playbackRate', value: 1.5, commandId: 'c1' });
  });

  it.each([[{ rate: 1.5 }], [{ rate: 0, commandId: 'c1' }], [{ rate: 9, commandId: 'c1' }], [{ rate: '2', commandId: 'c1' }]])(
    'refuses %j before anything is sent', async (body) => {
      const s = service();
      const res = await request(appWith(s)).put('/api/v1/device/tv/session/rate').send(body);
      expect(res.status).toBe(400);
      expect(s.config).not.toHaveBeenCalled();
    });
});
