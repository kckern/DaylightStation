import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createFeedbackRouter } from './feedback.mjs';
import { FeedbackCooldownError } from '#apps/common/feedback/FeedbackService.mjs';

function appWith(feedbackService) {
  const app = express();
  app.use(express.json());
  app.use('/feedback', createFeedbackRouter({ feedbackService, logger: { error() {} } }));
  return app;
}

describe('feedback router: recorder cooldown', () => {
  it('refuses a recording from a paused screen with 429 and when it reopens', async () => {
    const until = '2026-11-28T18:45:00.000Z';
    const app = appWith({ create: vi.fn(async () => { throw new FeedbackCooldownError(until, 'silly'); }) });

    const res = await request(app).post('/feedback').send({ app: 'piano', context: { deviceId: 'yellow-room-tablet' } });

    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: 'cooldown', until, reason: 'silly' });
  });

  it('answers a cooldown check for one screen', async () => {
    const cooldown = vi.fn(() => ({ locked: true, until: '2026-11-28T18:45:00.000Z', reason: 'silly' }));
    const app = appWith({ cooldown });

    const res = await request(app).get('/feedback/cooldown?device=yellow-room-tablet');

    expect(res.status).toBe(200);
    expect(res.body.locked).toBe(true);
    expect(cooldown).toHaveBeenCalledWith('yellow-room-tablet');
  });

  it('passes the requester to remove() so deletions are attributable', async () => {
    const remove = vi.fn(() => true);
    const app = appWith({ remove });

    const res = await request(app).delete('/feedback/piano/20261128182447_bNNRa7');

    expect(res.status).toBe(200);
    expect(remove).toHaveBeenCalledWith('piano', '20261128182447_bNNRa7', expect.objectContaining({ requester: expect.any(String) }));
  });
});
