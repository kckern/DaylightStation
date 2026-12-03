import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createDisplayRouter } from './display.mjs';

const app = (found) => {
  const contentAccessService = { display: vi.fn().mockResolvedValue({ kind: 'found', title: 'Work', ...found }) };
  const a = express();
  a.use('/display', createDisplayRouter({ contentAccessService, logger: { error() {} } }));
  return a;
};
const PLEX = { source: 'plex', localId: '7', thumbnailUrl: 'https://plex.local/library/metadata/7/thumb/99' };

describe('display router: a requested size', () => {
  it('forwards ?w=&h= onto the Plex proxy redirect, which resizes there', async () => {
    const res = await request(app(PLEX)).get('/display/plex:7?w=480&h=720');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/api/v1/proxy/plex/library/metadata/7/thumb/99?w=480&h=720');
  });

  it('appends to a thumbnail URL that already carries a query', async () => {
    const res = await request(app({ ...PLEX, thumbnailUrl: 'https://plex.local/thumb/7?t=1' })).get('/display/plex:7?w=160&h=240');
    expect(res.headers.location).toBe('/api/v1/proxy/plex/thumb/7?t=1&w=160&h=240');
  });

  it('ignores a size that is not two positive whole numbers', async () => {
    for (const q of ['?w=480', '?w=0&h=720', '?w=abc&h=1', '?w=99999&h=720', '?w=4.5&h=7']) {
      const res = await request(app(PLEX)).get(`/display/plex:7${q}`);
      expect(res.headers.location).toBe('/api/v1/proxy/plex/library/metadata/7/thumb/99');
    }
  });

  it('does not forward a size to a source whose proxy does not resize', async () => {
    const res = await request(app({ source: 'immich', localId: 'a', thumbnailUrl: 'https://immich.local/thumb/a' }))
      .get('/display/immich:a?w=480&h=720');
    expect(res.headers.location).toBe('/api/v1/proxy/immich/thumb/a');
  });
});
