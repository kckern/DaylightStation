/**
 * GET /queue/catalog/text-collections (spec 8.1): the Read along section's rows, from
 * play_on_demand.text_collections or the four defaults, each only when it has items.
 */
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { ContentAccessService } from '../../../content-catalog/server/application/ContentAccessService.mjs';
import { QueuePresentationService } from '../application/QueuePresentationService.mjs';
import { createQueueRouter } from './queue.mjs';

function makeApp({ config = {}, lists = {}, failing = new Set(), logger = null } = {}) {
  const asked = [];
  const service = new ContentAccessService({
    logger,
    contentIdResolver: {
      resolve: (id) => (id.startsWith('text:') ? { source: 'text', localId: id.slice(5) } : null),
    },
    audioListConfig: () => config,
    contentCatalog: {
      getItem: async () => null,
      getList: async (resolution, ref) => {
        asked.push(ref);
        if (failing.has(ref)) throw new Error('disk gone');
        const items = lists[ref];
        return items ? { id: ref, items, total: items.length } : null;
      },
      resolvePlayables: async () => [],
    },
    queueService: { resolveQueue: async (items) => items },
  });
  const app = express();
  app.use('/api/v1/queue', createQueueRouter({
    contentExpression: { fromQuery: () => ({ options: {} }) },
    contentAccessService: service,
    queuePresentationService: new QueuePresentationService(),
    logger: {},
  }));
  return { app: request(app), asked };
}

const rows = (n) => Array.from({ length: n }, (_, i) => ({ id: `x:${i}` }));
const ALL = {
  'text:scripture': rows(5), 'text:talk/ldsgc': rows(3), 'text:hymn': rows(341), 'text:poem': rows(1),
};

describe('text collections catalog', () => {
  it('the four defaults, in order, with their counts, when the config names none', async () => {
    const { app } = makeApp({ lists: ALL });
    const r = await app.get('/api/v1/queue/catalog/text-collections?profile=audio-only').expect(200);
    expect(r.body).toEqual({ items: [
      { id: 'text:scripture', title: 'Scripture', kind: 'collection', count: 5 },
      { id: 'text:talk/ldsgc', title: 'General Conference', kind: 'collection', count: 3 },
      { id: 'text:hymn', title: 'Hymns', kind: 'collection', count: 341 },
      { id: 'text:poem', title: 'Poems', kind: 'collection', count: 1 },
    ] });
  });

  it('the configured rows in the configured order and titles; a row that is not text is left out', async () => {
    const { app } = makeApp({ lists: ALL, config: { text_collections: [
      { id: 'text:hymn', title: 'Hymnbook' },
      { id: 'text:scripture', title: 'Standard Works' },
      { id: 'plex:1', title: 'Not text' },
      { id: 'text:poem' },
    ] } });
    const r = await app.get('/api/v1/queue/catalog/text-collections?profile=audio-only').expect(200);
    expect(r.body.items).toEqual([
      { id: 'text:hymn', title: 'Hymnbook', kind: 'collection', count: 341 },
      { id: 'text:scripture', title: 'Standard Works', kind: 'collection', count: 5 },
      // No title: the default row's title.
      { id: 'text:poem', title: 'Poems', kind: 'collection', count: 1 },
    ]);
  });

  it('leaves out a row with no items, one that is not there and one that fails', async () => {
    const { app } = makeApp({ lists: { ...ALL, 'text:poem': [] }, failing: new Set(['text:hymn']) });
    const r = await app.get('/api/v1/queue/catalog/text-collections?profile=audio-only').expect(200);
    expect(r.body.items.map(i => i.id)).toEqual(['text:scripture', 'text:talk/ldsgc']);
    const { app: bare } = makeApp({ lists: {} });
    expect((await bare.get('/api/v1/queue/catalog/text-collections?profile=audio-only').expect(200)).body).toEqual({ items: [] });
  });

  it('400 without the audio-only profile', async () => {
    const { app } = makeApp({ lists: ALL });
    await app.get('/api/v1/queue/catalog/text-collections').expect(400);
    await app.get('/api/v1/queue/catalog/text-collections?profile=video').expect(400);
  });
});

describe('a failing text collection', () => {
  it('is logged once a minute per id, not on every catalog request', async () => {
    const logger = { warn: vi.fn() };
    const { app } = makeApp({ lists: ALL, failing: new Set(['text:hymn']), logger });
    for (let i = 0; i < 4; i += 1) await app.get('/api/v1/queue/catalog/text-collections?profile=audio-only').expect(200);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('queue.catalog.text_collection_failed', { id: 'text:hymn', error: 'disk gone' });
  });
});
