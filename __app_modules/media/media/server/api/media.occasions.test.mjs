/**
 * GET /api/v1/media/occasions — the start page's occasions (tech doc "Occasions").
 */
import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createMediaRouter } from './media.mjs';

function makeApp(occasions) {
  const app = express();
  app.use('/api/v1/media', createMediaRouter({
    mediaQueueService: {}, mediaSurfaceConfig: {}, contentIdResolver: null, mediaQueueEvents: { changed: () => {} },
    createMediaQueue: (p) => p, occasions, logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  }));
  return app;
}

describe('GET /occasions', () => {
  it('answers the service list for the asking screen (query, else header) and the screen it plays to', async () => {
    const occasions = { list: vi.fn(async () => ({ builtAt: '2026-12-01T03:20:00.000Z', occasions: [{ id: 'agenda:evening' }] })) };
    const app = makeApp(occasions);
    const res = await request(app).get('/api/v1/media/occasions?target=fleet:living-tv').set('X-Daylight-Device', 'browser:abc');
    expect(res.status).toBe(200);
    expect(res.body.occasions).toEqual([{ id: 'agenda:evening' }]);
    expect(occasions.list).toHaveBeenCalledWith({ householdId: undefined, deviceId: 'browser:abc', target: 'fleet:living-tv' });
  });

  it('refuses an id that is not a screen id', async () => {
    const res = await request(makeApp({ list: vi.fn() })).get('/api/v1/media/occasions?deviceId=nope');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_SCREEN_ID');
  });

  it('says 501 when occasions are not configured', async () => {
    expect((await request(makeApp(null)).get('/api/v1/media/occasions')).status).toBe(501);
  });
});
