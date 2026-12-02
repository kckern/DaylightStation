import { describe, it, expect } from 'vitest';
import { ContentListsOccasionSource, agendaList, entriesOf } from './ContentListsOccasionSource.mjs';

describe('ContentListsOccasionSource', () => {
  it('reads normalized list items into entries', () => {
    expect(entriesOf({ sections: [{ items: [
      { title: 'A', play: { contentId: 'plex:1' } },
      { title: 'B', list: { contentId: 'menu:x' }, active: false },
      { title: 'C', open: 'webcam' },
    ] }] })).toEqual([
      { label: 'A', input: 'plex:1', active: true },
      { label: 'B', input: 'menu:x', active: false },
      { label: 'C', input: 'app:webcam', active: true },
    ]);
  });

  it('reads an active Agenda series as one weekly list over its defaults and every week', () => {
    const series = { series_id: 'evening', title: 'Family Evening', status: 'active', defaults: { list: { sections: [{ items: [{ input: 'singalong:hymn/1' }] }] } } };
    const plans = [{ state: 'published', list: { sections: [{ items: [{ input: 'plex:5' }] }] } }];
    expect(agendaList(series, plans)).toEqual({
      id: 'agenda:evening', kind: 'agenda', title: 'Family Evening', weekly: true,
      entries: [{ label: null, input: 'singalong:hymn/1', active: true }, { label: null, input: 'plex:5', active: true }],
    });
    expect(agendaList({ ...series, status: 'archived' }, plans)).toBeNull();
  });

  it('lists programmes, menus and watchlists from the list adapter, and Agenda series except test ones', async () => {
    const docs = { programs: { mornings: { title: 'Mornings', sections: [{ items: [{ play: { contentId: 'plex:1' } }] }] } }, menus: {}, watchlists: {} };
    const listAdapter = { _getAllListNames: (type) => Object.keys(docs[type]), _loadList: (type, name) => docs[type][name] };
    const repository = {
      listSeries: async () => [{ document: { series_id: 'evening', title: 'Evening', status: 'active' } }, { document: { series_id: 'acceptance-1', status: 'active' } }],
      listPlans: async () => [],
    };
    const source = new ContentListsOccasionSource({ listAdapter: () => listAdapter, agendaAdapter: () => ({ repository }), householdId: () => 'h1' });
    expect((await source.lists()).map((l) => l.id)).toEqual(['program:mornings', 'agenda:evening']);
  });
});
