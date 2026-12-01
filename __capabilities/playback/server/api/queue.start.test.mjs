// `?start=<contentId>` on the queue endpoint: the queue begins at that item.
// In order it keeps its order and `startIndex` points at it (as a book's
// does); shuffled, it is placed first; a book is never reordered; an unknown
// start is ignored.
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { ContentAccessService } from '../../../content-catalog/server/application/ContentAccessService.mjs';
import { PlayableItem } from '../../../content-catalog/server/items.mjs';
import { MediaProgress } from '../../../content-catalog/server/domain/entities/MediaProgress.mjs';
import { QueueService } from '../application/services/QueueService.mjs';
import { QueuePresentationService } from '../application/QueuePresentationService.mjs';
import { createQueueRouter } from './queue.mjs';

const LIBRARY_KINDS = { Audiobooks: 'books' };
const track = (n, library = 'Music') => new PlayableItem({
  id: `plex:${n}`, localId: String(n), source: 'plex', title: `Track ${n}`,
  mediaType: 'audio', mediaUrl: `/api/v1/proxy/plex/stream/${n}`, duration: 200, resumable: library !== 'Music',
  metadata: { librarySectionTitle: library, librarySectionID: library === 'Music' ? 3 : 9 },
});

function makeApp(items, { progressRows = [] } = {}) {
  const queueService = new QueueService({
    mediaProgressMemory: { listSourceProgress: async () => progressRows, listProgress: async () => [] },
    // A fixed "random" that reverses, so a shuffle is visible.
    random: () => 0.999,
    libraryKinds: () => LIBRARY_KINDS,
  });
  const contentAccessService = new ContentAccessService({
    contentIdResolver: { resolve: (id) => ({ source: 'plex', localId: id.replace(/^plex:/, '') }) },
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

const ids = (body) => body.items.map((item) => item.contentId);
const album = [1, 2, 3, 4, 5].map((n) => track(n));

describe('GET /api/v1/queue ?start=', () => {
  it('in order: the order is kept and startIndex points at the start item', async () => {
    const { body } = await makeApp(album).get('/api/v1/queue/plex/461309?start=plex:3').expect(200);
    expect(ids(body)).toEqual(['plex:1', 'plex:2', 'plex:3', 'plex:4', 'plex:5']);
    expect(body.startIndex).toBe(2);
  });

  it('shuffled: the start item is first and the rest are shuffled after it', async () => {
    const { body } = await makeApp(album).get('/api/v1/queue/plex/461309?shuffle=1&start=plex:3').expect(200);
    expect(ids(body)[0]).toBe('plex:3');
    expect([...ids(body)].sort()).toEqual(['plex:1', 'plex:2', 'plex:3', 'plex:4', 'plex:5']);
    expect(body.startIndex).toBe(0);
  });

  it('an unknown start is ignored', async () => {
    const plain = await makeApp(album).get('/api/v1/queue/plex/461309').expect(200);
    const { body } = await makeApp(album).get('/api/v1/queue/plex/461309?start=plex:999').expect(200);
    expect(ids(body)).toEqual(ids(plain.body));
    expect(body.startIndex).toBe(plain.body.startIndex);
  });

  it('a book keeps its order; only its start moves', async () => {
    const book = [1, 2, 3, 4].map((n) => track(n, 'Audiobooks'));
    const { body } = await makeApp(book).get('/api/v1/queue/plex/727787?shuffle=1&start=plex:4').expect(200);
    expect(ids(body)).toEqual(['plex:1', 'plex:2', 'plex:3', 'plex:4']);
    expect(body.startIndex).toBe(3);
  });
});
