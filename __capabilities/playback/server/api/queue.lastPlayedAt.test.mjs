// A resumable item with a resume position says when it was last heard
// (`lastPlayedAt`, ISO with the household offset), so the phone can step back on
// resume by how long the listener was away (readalong spec 5.9, A16).
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { ContentAccessService } from '../../../content-catalog/server/application/ContentAccessService.mjs';
import { PlayableItem } from '../../../content-catalog/server/items.mjs';
import { MediaProgress } from '../../../content-catalog/server/domain/entities/MediaProgress.mjs';
import { QueueService } from '../application/services/QueueService.mjs';
import { QueuePresentationService } from '../application/QueuePresentationService.mjs';
import { createQueueRouter, toQueueItem } from './queue.mjs';

const LA = 'America/Los_Angeles';

const chapter = (n, { resumable = true } = {}) => new PlayableItem({
  id: `readalong:scripture/bom/sebom/${n}`, localId: `scripture/bom/sebom/${n}`, source: 'readalong',
  title: `Alma ${n}`, mediaType: 'audio', mediaUrl: `/api/v1/stream/readalong/${n}`, duration: 600, resumable,
  metadata: { textKind: 'scripture' },
});

const progress = (n, { playhead = 0, lastPlayed = null } = {}) => new MediaProgress({
  contentId: `readalong:scripture/bom/sebom/${n}`, playhead, duration: 600, playCount: 0, lastPlayed,
});

function makeApp({ items, progressRows = [], timeZone = LA }) {
  const mediaProgressMemory = { listSourceProgress: async () => progressRows, listProgress: async () => [] };
  const queueService = new QueueService({ mediaProgressMemory, random: () => 0, timeZone });
  const contentAccessService = new ContentAccessService({
    contentIdResolver: { resolve: () => ({ source: 'readalong', localId: 'scripture/bom' }) },
    contentCatalog: { getItem: async () => null, resolvePlayables: async () => [...items] },
    queueService,
  });
  const app = express();
  app.use('/api/v1/queue', createQueueRouter({
    contentExpression: { fromQuery: (query) => ({ options: { ...query } }) },
    contentAccessService,
    queuePresentationService: new QueuePresentationService(),
    logger: {},
  }));
  return request(app);
}

const byId = (body) => Object.fromEntries(body.items.map((item) => [item.contentId.split('/').pop(), item]));

describe('queue items: lastPlayedAt', () => {
  it('a resumed item carries its last-played time with the household offset, beside resumePosition', async () => {
    const res = await makeApp({
      items: [chapter(1), chapter(2), chapter(3)],
      progressRows: [
        progress(1, { playhead: 5, lastPlayed: '2026-11-20 08:00:00' }),
        progress(2, { playhead: 240, lastPlayed: '2026-11-26 21:15:00' }),
      ],
    }).get('/api/v1/queue/readalong/scripture/bom');
    expect(res.status).toBe(200);
    const items = byId(res.body);
    expect(items[2].resumePosition).toBe(240);
    expect(items[2].lastPlayedAt).toBe('2026-11-26T21:15:00-08:00');
    // Heard only 5 s (not worth resuming): no resume position, so no last-played time either.
    expect(items[1].resumePosition).toBeFalsy();
    expect('lastPlayedAt' in items[1]).toBe(false);
    // Never heard.
    expect(items[3].lastPlayedAt).toBeUndefined();
    expect('lastPlayedAt' in items[3]).toBe(false);
  });

  it('a resume position with no recorded time carries none', async () => {
    const res = await makeApp({
      items: [chapter(1)],
      progressRows: [progress(1, { playhead: 240, lastPlayed: null })],
    }).get('/api/v1/queue/readalong/scripture/bom');
    const items = byId(res.body);
    expect(items[1].resumePosition).toBe(240);
    expect('lastPlayedAt' in items[1]).toBe(false);
  });

  it('a non-resumable item never carries it', async () => {
    const res = await makeApp({
      items: [chapter(1, { resumable: false })],
      progressRows: [progress(1, { playhead: 240, lastPlayed: '2026-11-26 21:15:00' })],
    }).get('/api/v1/queue/readalong/scripture/bom');
    expect('lastPlayedAt' in byId(res.body)[1]).toBe(false);
  });

  it('toQueueItem passes it only with a resume position on a resumable item', () => {
    const base = { id: 'talk:ldsgc/ldsgc202510/12', title: 'T', source: 'talk', mediaType: 'video', mediaUrl: '/x' };
    expect(toQueueItem({ ...base, resumable: true, resumePosition: 90, lastPlayedAt: '2026-11-26T21:15:00-08:00' }).lastPlayedAt)
      .toBe('2026-11-26T21:15:00-08:00');
    expect('lastPlayedAt' in toQueueItem({ ...base, resumable: true, resumePosition: null, lastPlayedAt: '2026-11-26T21:15:00-08:00' })).toBe(false);
    expect('lastPlayedAt' in toQueueItem({ ...base, resumable: false, resumePosition: 90, lastPlayedAt: '2026-11-26T21:15:00-08:00' })).toBe(false);
    expect('lastPlayedAt' in toQueueItem({ ...base, resumable: true, resumePosition: 90 })).toBe(false);
  });
});
