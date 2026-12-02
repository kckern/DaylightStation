import { it, expect } from 'vitest';
import { buildCommandEnvelope, validateCommandEnvelope } from './envelopes.mjs';

const command = params => buildCommandEnvelope({ targetDevice: 'tv', commandId: 'cmd', command: 'queue', params });
it('accepts operation-correlated item actions and cancellation without content', () => {
  expect(validateCommandEnvelope(command({ op: 'item-action', operationId: 'op', kind: 'playNext', item: { contentId: 'plex:a' }, tappedAt: 1000, clearRest: false })).valid).toBe(true);
  expect(validateCommandEnvelope(command({ op: 'undo', operationId: 'op' })).valid).toBe(true);
});
it.each([
  { op: 'item-action', kind: 'delete', item: { contentId: 'plex:a' }, operationId: 'op', tappedAt: 1000 },
  { op: 'item-action', kind: 'add', item: {}, operationId: 'op', tappedAt: 1000 },
  { op: 'undo', operationId: '' },
])('rejects malformed item operation %#', params => {
  expect(validateCommandEnvelope(command(params)).valid).toBe(false);
});

import { decodeItemAction } from './item-action.mjs';

const action = (item, extra = {}) => JSON.stringify({ kind: 'playNow', operationId: 'op', tappedAt: 1000, item, ...extra });
it('passes an item play context through with only its known fields', () => {
  const playContext = { surface: 'media', initiation: 'sent', entry: { point: 'home', section: 'new', position: 0 }, launchedFrom: { kind: 'album', id: 'plex:9', name: 'A' }, tags: ['x'], audience: ['u1'], extra: { big: 'blob' } };
  const decoded = decodeItemAction(action({ contentId: 'plex:1', playContext }, { collectionItems: [{ contentId: 'plex:2', playContext }] }));
  const { extra: _extra, ...known } = playContext;
  expect(decoded.item.playContext).toEqual(known);
  expect(decoded.collectionItems[0].playContext).toEqual(known);
});
it.each([['a string', 'media'], ['an array', ['media']], ['null', null], ['an object of unknown fields', { anything: 1 }]])(
  'drops a play context that is %s', (_label, playContext) => {
    const decoded = decodeItemAction(action({ contentId: 'plex:1', playContext }));
    expect(decoded.item).toEqual({ contentId: 'plex:1' });
  });
it('leaves an item without a play context as it was', () => {
  expect(decodeItemAction(action({ contentId: 'plex:1', title: 'T' })).item).toEqual({ contentId: 'plex:1', title: 'T' });
});

import { compactCollection, collectionItemsOf } from './item-action.mjs';

const ctx = { surface: 'media', initiation: 'sent', entry: { point: 'history', section: null, position: 3 } };
const many = (n) => Array.from({ length: n }, (_, i) => ({
  contentId: `plex:${i}`, title: `Song ${i}`, thumbnail: `/thumb/${i}.jpg`, format: null, duration: null, itemType: 'leaf', type: 'track', playContext: ctx,
}));

it('a compact collection keeps each entry\'s id and title, with one shared play context', () => {
  const sent = compactCollection({ kind: 'playNow', operationId: 'op', tappedAt: 1, item: { contentId: 'plex:0', playContext: ctx }, collectionItems: many(3) });
  expect(sent.collectionItems).toEqual([{ contentId: 'plex:0', title: 'Song 0' }, { contentId: 'plex:1', title: 'Song 1' }, { contentId: 'plex:2', title: 'Song 2' }]);
  expect(sent.collectionPlayContext).toEqual(ctx);
  expect(sent.item).toEqual({ contentId: 'plex:0', playContext: ctx });
});

it('decoding applies the shared context to every entry and drops the shared field', () => {
  const wire = JSON.stringify(compactCollection({ kind: 'playNow', operationId: 'op', tappedAt: 1, item: { contentId: 'plex:0' }, collectionItems: many(2) }));
  const decoded = decodeItemAction(wire);
  expect(decoded.collectionItems).toEqual([
    { contentId: 'plex:0', title: 'Song 0', playContext: ctx },
    { contentId: 'plex:1', title: 'Song 1', playContext: ctx },
  ]);
  expect(decoded).not.toHaveProperty('collectionPlayContext');
});

it('the shared context passes only its known fields, and an entry\'s own context wins', () => {
  const action = { kind: 'playNow', operationId: 'op', tappedAt: 1, item: { contentId: 'plex:0' },
    collectionItems: [{ contentId: 'plex:0' }, { contentId: 'plex:1', playContext: { surface: 'media', initiation: 'picked' } }],
    collectionPlayContext: { ...ctx, extra: 'blob' } };
  const items = collectionItemsOf(action);
  expect(items[0].playContext).toEqual(ctx);
  expect(items[1].playContext).toEqual({ surface: 'media', initiation: 'picked' });
});

it('an action without a collection, or with no shared context, is unchanged', () => {
  const plain = { kind: 'playNow', operationId: 'op', tappedAt: 1, item: { contentId: 'plex:0' } };
  expect(compactCollection(plain)).toEqual(plain);
  const container = { ...plain, collectionItems: [{ contentId: 'plex:1', format: 'audio', playContext: ctx }] };
  expect(decodeItemAction(JSON.stringify(container)).collectionItems).toEqual(container.collectionItems);
});

import { COLLECTION_TITLE_MAX, COLLECTION_WIRE_BUDGET } from './item-action.mjs';

it('a long title is cut on the wire; the first entries keep titles and the collection stays inside its budget', () => {
  const long = 'Symphony No. 9 in D minor, Op. 125 "Choral": IV. Presto – Allegro assai, "O Freunde, nicht diese Töne!" (Live, 1958)';
  const entries = Array.from({ length: 50 }, (_, i) => ({ contentId: `plex:${1700000 + i}`, title: long, playContext: ctx }));
  const sent = compactCollection({ kind: 'playNow', operationId: 'op', tappedAt: 1, item: { contentId: 'plex:1700000' }, collectionItems: entries });
  expect(sent.collectionItems).toHaveLength(50);
  expect(sent.collectionItems[0].title.length).toBeLessThanOrEqual(COLLECTION_TITLE_MAX);
  expect(sent.collectionItems[0].title.endsWith('…')).toBe(true);
  expect(encodeURIComponent(JSON.stringify(sent.collectionItems)).length).toBeLessThanOrEqual(COLLECTION_WIRE_BUDGET + 200);
  const titled = sent.collectionItems.findIndex((entry) => !entry.title);
  expect(titled).toBeGreaterThan(0);
  expect(sent.collectionItems.slice(titled).every((entry) => !entry.title)).toBe(true);
});
