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
