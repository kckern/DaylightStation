/**
 * A speaker's talks (spec 10.2, 10.3: the speaker row opens "their talks newest
 * first"): `text:talk/speaker/<slug>` is a level of the text: source, built from the same
 * talk entries as a conference (non-talks out), newest conference first, and it queues
 * as a container (each talk with listId = the speaker level).
 */
import { describe, it, expect } from 'vitest';
import { TextCollectionAdapter } from './TextCollectionAdapter.mjs';

function playable(id, title, metadata = {}, duration = 600) {
  return { id, title, duration, mediaUrl: `/m/${id}`, metadata, isPlayable: () => true };
}

function makeAdapter() {
  const items = {
    'talks/ldsgc/ldsgc202510/12': playable('talk:ldsgc/ldsgc202510/12', 'Blessed Are the Peacemakers', { textKind: 'talk', speaker: 'Elder Gary E. Stevenson', conference: 'October 2025' }, 796),
    'talks/ldsgc/ldsgc202504/21': playable('talk:ldsgc/ldsgc202504/21', 'Hearts Knit Together', { textKind: 'talk', speaker: 'Elder Gary E. Stevenson', conference: 'April 2025' }, 700),
    'talks/ldsgc/ldsgc202504/22': playable('talk:ldsgc/ldsgc202504/22', 'Other', { textKind: 'talk', speaker: 'Sister A' }),
  };
  const entries = {
    'ldsgc/ldsgc202510': [
      { localId: 'ldsgc/ldsgc202510/12', number: 12, title: 'Blessed Are the Peacemakers', speaker: 'By Elder Gary E. Stevenson • Of the Quorum of the Twelve Apostles' },
    ],
    'ldsgc/ldsgc202504': [
      { localId: 'ldsgc/ldsgc202504/21', number: 21, title: 'Hearts Knit Together', speaker: 'By Elder Gary E. Stevenson' },
      { localId: 'ldsgc/ldsgc202504/22', number: 22, title: 'Other', speaker: 'By Sister A' },
    ],
  };
  const readalong = {
    source: 'readalong',
    talkSeries: () => ['ldsgc'],
    talkConferences: (series) => (series === 'ldsgc' ? ['ldsgc202510', 'ldsgc202504'] : []),
    talkEntries: async (folder) => entries[folder] || [],
    getItem: async (localId) => items[localId] ?? null,
  };
  const registry = { get: (name) => ({ readalong })[name], resolve: () => null };
  return new TextCollectionAdapter({ registry });
}

describe('TextCollectionAdapter: a speaker\'s talks', () => {
  it('lists the speaker\'s talks newest first, titled with the speaker', async () => {
    const list = await makeAdapter().getList('text:talk/speaker/gary-e-stevenson');
    expect(list).toMatchObject({ id: 'text:talk/speaker/gary-e-stevenson', title: 'Gary E. Stevenson', kind: 'series' });
    expect(list.items.map(r => [r.id, r.title, r.line2, r.listId])).toEqual([
      ['talk:ldsgc/ldsgc202510/12', 'Blessed Are the Peacemakers', 'October 2025 · 13 min', 'text:talk/speaker/gary-e-stevenson'],
      ['talk:ldsgc/ldsgc202504/21', 'Hearts Knit Together', 'April 2025 · 12 min', 'text:talk/speaker/gary-e-stevenson'],
    ]);
  });

  it('queues as a container, in the same order', async () => {
    const items = await makeAdapter().resolvePlayables('text:talk/speaker/gary-e-stevenson');
    expect(items.map(i => [i.id, i.metadata.listId])).toEqual([
      ['talk:ldsgc/ldsgc202510/12', 'text:talk/speaker/gary-e-stevenson'],
      ['talk:ldsgc/ldsgc202504/21', 'text:talk/speaker/gary-e-stevenson'],
    ]);
    expect(items.orderedWork).toBe(true);
  });

  it('a speaker with no talks is no level', async () => {
    expect(await makeAdapter().getList('text:talk/speaker/nobody')).toBeNull();
  });
});
