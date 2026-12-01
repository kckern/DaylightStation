/**
 * The text: source (spec 8.2, plan P12): browse levels built from the readalong and
 * singalong adapters, the playables of a book, a conference and a poem collection,
 * progress on rows, and the level cache. Fake delegate adapters state every row.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { TextCollectionAdapter } from './TextCollectionAdapter.mjs';

const CONF = 'ldsgc/ldsgc202510';

function playable(id, { title = id, duration = 0, metadata = {} } = {}) {
  return { id, title, duration, mediaUrl: `/m/${id}`, metadata, isPlayable: () => true };
}

function makeFakes() {
  const items = new Map();
  const add = (localId, item) => items.set(localId, item);
  add('scripture/bom/sebom/34541', playable('readalong:scripture/bom/sebom/34541', { title: 'Alma 32', duration: 635, metadata: { textKind: 'scripture' } }));
  add('scripture/bom/sebom/34584', playable('readalong:scripture/bom/sebom/34584', { title: 'Alma 33', duration: 300, metadata: { textKind: 'scripture' } }));
  add('scripture/bom/sebom/33578', playable('readalong:scripture/bom/sebom/33578', { title: 'Alma 1', metadata: { textKind: 'scripture' } }));
  add('scripture/bom/sebom/31103', playable('readalong:scripture/bom/sebom/31103', { title: '1 Nephi 1' }));
  add(`talks/${CONF}/12`, playable(`talk:${CONF}/12`, { title: 'Blessed Are the Peacemakers', duration: 796,
    metadata: { textKind: 'talk', speaker: 'Elder Gary E. Stevenson', conference: 'October 2025', session: 'Saturday Morning' } }));
  add(`talks/${CONF}/13`, playable(`talk:${CONF}/13`, { title: 'Second', duration: 600, metadata: { textKind: 'talk', speaker: 'Sister A' } }));
  add('poetry/remedy/01', playable('readalong:poetry/remedy/01', { title: 'The Peace of Wild Things', duration: 63, metadata: { textKind: 'poem', author: 'Wendell Berry' } }));
  add('poetry/remedy/02', playable('readalong:poetry/remedy/02', { title: 'i thank You God', duration: 20, metadata: { textKind: 'poem', author: 'e. e. cummings' } }));

  const asked = [];
  const readalong = {
    source: 'readalong',
    async scriptureIndex() {
      const ch = (volume, textVersion, verseId, book, chapter) => ({ volume, textVersion, verseId, book, chapter, localId: `scripture/${volume}/${textVersion}/${verseId}` });
      return {
        volumeTitles: { bom: 'Book of Mormon', ot: 'Old Testament' },
        chapters: [
          ch('ot', 'kjvf', 1, 'genesis', 1),
          ch('ot', 'kjvf', 32, 'genesis', 2),
          ch('bom', 'sebom', 31103, '1-nephi', 1),
          ch('bom', 'sebom', 33578, 'alma', 1),
          ch('bom', 'sebom', 34541, 'alma', 32),
          ch('bom', 'sebom', 34584, 'alma', 33),
        ],
      };
    },
    async getItem(localId) { asked.push(localId); return items.get(localId.replace(/^readalong:/, '')) ?? null; },
    talkConferences: (series) => (series === 'ldsgc' ? ['ldsgc202510', 'ldsgc202504', 'ldsgc202410'] : []),
    talkEntries(folder) {
      if (folder === CONF) {
        return [
          { localId: `${CONF}/11`, number: 11, title: 'Sustaining of General Authorities, Area Seventies, and General Officers' },
          { localId: `${CONF}/12`, number: 12, title: 'Blessed Are the Peacemakers', speaker: 'By Elder Gary E. Stevenson', session: 'Saturday Morning' },
          { localId: `${CONF}/13`, number: 13, title: 'Second', speaker: 'By Sister A' },
        ];
      }
      if (folder === 'ldsgc/ldsgc202504') return [{ localId: 'ldsgc/ldsgc202504/21', number: 21, title: 'April Talk' }];
      if (folder === 'ldsgc/ldsgc202410') return [{ localId: 'ldsgc/ldsgc202410/11', number: 11, title: 'Introduction' }];
      return [];
    },
    poemCollections: () => [{ collection: 'remedy', count: 2 }, { collection: 'empty', count: 0 }],
    poemIds: (c) => (c === 'remedy' ? ['readalong:poetry/remedy/01', 'readalong:poetry/remedy/02'] : []),
    getStoragePath: (id) => (String(id).includes('scripture') ? 'scriptures' : 'poetry'),
  };
  const singalong = {
    source: 'singalong',
    songEntries: async (c) => (c === 'hymn' ? [
      { id: 'singalong:hymn/2', number: 2, title: 'The Spirit of God' },
      { id: 'singalong:hymn/5', number: 5, title: 'High on the Mountain Top' },
    ] : []),
    getStoragePath: () => 'hymn',
  };
  const local = { source: 'local-content', getStoragePath: () => 'talk' };
  const registry = {
    get: (name) => ({ readalong, singalong, 'local-content': local })[name],
    resolve: (id) => {
      const src = id.slice(0, id.indexOf(':'));
      const adapter = src === 'talk' ? local : ({ readalong, singalong })[src];
      return adapter ? { adapter, localId: id.slice(id.indexOf(':') + 1) } : null;
    },
  };
  const progress = new Map();
  const mediaProgressMemory = {
    findProgress: vi.fn(async (id, ns) => progress.get(`${ns}|${id}`) ?? null),
    listProgress: vi.fn(async (ns) => [...progress.entries()]
      .filter(([k]) => k.startsWith(`${ns}|`))
      .map(([k, v]) => ({ contentId: k.slice(ns.length + 1), ...v }))),
  };
  return { registry, readalong, mediaProgressMemory, progress, asked };
}

let f;
let adapter;
let clock;

beforeEach(() => {
  f = makeFakes();
  clock = 1_000_000;
  adapter = new TextCollectionAdapter({ registry: f.registry, mediaProgressMemory: f.mediaProgressMemory, now: () => clock });
});

describe('TextCollectionAdapter identity', () => {
  it('is the text: source', () => {
    expect(adapter.source).toBe('text');
    expect(adapter.prefixes).toEqual([{ prefix: 'text' }]);
    expect(adapter.getContainerType('text:scripture/bom/alma')).toBe('watchlist');
  });
});

describe('a conference', () => {
  it('drops a non-talk and keeps file order; rows say who and how long', async () => {
    const list = await adapter.getList('text:talk/ldsgc/ldsgc202510');
    expect(list).toMatchObject({
      id: 'text:talk/ldsgc/ldsgc202510', title: 'October 2025', kind: 'series', total: 2,
      parents: [{ id: 'text:talk/ldsgc', title: 'General Conference' }],
    });
    expect(list.items).toEqual([
      { id: `talk:${CONF}/12`, title: 'Blessed Are the Peacemakers', line2: 'Elder Gary E. Stevenson · 13 min', kind: 'talk',
        playable: true, browsable: false, durationSec: 796, listId: 'text:talk/ldsgc/ldsgc202510', session: 'Saturday Morning' },
      { id: `talk:${CONF}/13`, title: 'Second', line2: 'Sister A · 10 min', kind: 'talk',
        playable: true, browsable: false, durationSec: 600, listId: 'text:talk/ldsgc/ldsgc202510' },
    ]);
  });

  it('its playables are the talks, each naming the conference as its list', async () => {
    const items = await adapter.resolvePlayables('text:talk/ldsgc/ldsgc202510');
    expect(items.map(i => i.id)).toEqual([`talk:${CONF}/12`, `talk:${CONF}/13`]);
    expect(items.every(i => i.metadata.listId === 'text:talk/ldsgc/ldsgc202510')).toBe(true);
    expect(items[0].metadata.textKind).toBe('talk');
    expect(items[0].isPlayable()).toBe(true);
    expect(items.orderedWork).toBe(true);
  });

  it('the series lists conferences newest first, only those with a talk', async () => {
    const list = await adapter.getList('text:talk/ldsgc');
    expect(list).toMatchObject({ id: 'text:talk/ldsgc', title: 'General Conference', kind: 'collection', parents: [], total: 2 });
    expect(list.items).toEqual([
      { id: 'text:talk/ldsgc/ldsgc202510', title: 'October 2025', line2: '2 talks', kind: 'series', playable: false, browsable: true },
      { id: 'text:talk/ldsgc/ldsgc202504', title: 'April 2025', line2: '1 talk', kind: 'series', playable: false, browsable: true },
    ]);
  });
});

describe('scripture', () => {
  it('the volumes in canon order', async () => {
    const list = await adapter.getList('text:scripture');
    expect(list.title).toBe('Scripture');
    expect(list.items.map(r => [r.id, r.title, r.line2, r.kind])).toEqual([
      ['text:scripture/ot', 'Old Testament', '1 book', 'collection'],
      ['text:scripture/bom', 'Book of Mormon', '2 books', 'collection'],
    ]);
  });

  it('a volume\'s books in canonical order, without reading a chapter', async () => {
    const list = await adapter.getList('text:scripture/bom');
    expect(list).toMatchObject({ title: 'Book of Mormon', kind: 'collection', parents: [{ id: 'text:scripture', title: 'Scripture' }] });
    expect(list.items).toEqual([
      { id: 'text:scripture/bom/1-nephi', title: '1 Nephi', line2: '1 chapter', kind: 'book', playable: false, browsable: true },
      { id: 'text:scripture/bom/alma', title: 'Alma', line2: '3 chapters', kind: 'book', playable: false, browsable: true },
    ]);
    expect(f.asked).toEqual([]);
  });

  it('a book: its chapters in order, in the default version, with durations and progress', async () => {
    f.progress.set('scriptures|readalong:scripture/bom/sebom/34541', { percent: 31, playhead: 200, duration: 635 });
    f.progress.set('scriptures|readalong:scripture/bom/sebom/33578', { percent: 100 });
    const list = await adapter.getList('text:scripture/bom/alma');
    expect(list).toMatchObject({
      id: 'text:scripture/bom/alma', title: 'Alma', kind: 'book', total: 3,
      parents: [{ id: 'text:scripture', title: 'Scripture' }, { id: 'text:scripture/bom', title: 'Book of Mormon' }],
    });
    expect(list.items).toEqual([
      { id: 'readalong:scripture/bom/sebom/33578', title: 'Alma 1', line2: '', kind: 'scripture', playable: true, browsable: false,
        listId: 'text:scripture/bom/alma', progress: 1 },
      { id: 'readalong:scripture/bom/sebom/34541', title: 'Alma 32', line2: '11 min', kind: 'scripture', playable: true, browsable: false,
        listId: 'text:scripture/bom/alma', durationSec: 635, progress: 0.31 },
      { id: 'readalong:scripture/bom/sebom/34584', title: 'Alma 33', line2: '5 min', kind: 'scripture', playable: true, browsable: false,
        listId: 'text:scripture/bom/alma', durationSec: 300 },
    ]);
  });

  it('a book\'s playables are its chapters with the book as their list', async () => {
    const items = await adapter.resolvePlayables('text:scripture/bom/alma');
    expect(items.map(i => i.id)).toEqual(['readalong:scripture/bom/sebom/33578', 'readalong:scripture/bom/sebom/34541', 'readalong:scripture/bom/sebom/34584']);
    expect(items.every(i => i.metadata.listId === 'text:scripture/bom/alma')).toBe(true);
  });
});

describe('hymns and poems', () => {
  it('hymns by number, alone (no list, not a container)', async () => {
    const list = await adapter.getList('text:hymn');
    expect(list).toMatchObject({ id: 'text:hymn', title: 'Hymns', kind: 'collection', total: 2 });
    expect(list.items).toEqual([
      { id: 'singalong:hymn/2', title: 'The Spirit of God', line2: '', kind: 'hymn', playable: true, browsable: false, number: 2 },
      { id: 'singalong:hymn/5', title: 'High on the Mountain Top', line2: '', kind: 'hymn', playable: true, browsable: false, number: 5 },
    ]);
    expect(await adapter.resolvePlayables('text:hymn')).toEqual([]);
  });

  it('poem collections with their counts; an empty one is left out', async () => {
    const list = await adapter.getList('text:poem');
    expect(list.items).toEqual([
      { id: 'text:poem/remedy', title: 'Remedy', line2: '2 poems', kind: 'series', playable: false, browsable: true },
    ]);
  });

  it('a poem collection: author and minutes; its playables name the collection', async () => {
    const list = await adapter.getList('text:poem/remedy');
    expect(list).toMatchObject({ title: 'Remedy', kind: 'series', parents: [{ id: 'text:poem', title: 'Poems' }] });
    expect(list.items.map(r => [r.id, r.line2, r.listId])).toEqual([
      ['readalong:poetry/remedy/01', 'Wendell Berry · 1 min', 'text:poem/remedy'],
      ['readalong:poetry/remedy/02', 'e. e. cummings · 1 min', 'text:poem/remedy'],
    ]);
    const items = await adapter.resolvePlayables('text:poem/remedy');
    expect(items.map(i => i.metadata.listId)).toEqual(['text:poem/remedy', 'text:poem/remedy']);
  });
});

describe('unknown ids and the cache', () => {
  it.each(['text:', 'text:nope', 'text:talk', 'text:talk/ldsgc/ldsgc209912', 'text:scripture/xx', 'text:scripture/bom/nope',
    'text:poem/nope', 'text:scripture/bom/alma/32', 'text:talk/../x'])('%s answers null', async (id) => {
    expect(await adapter.getList(id)).toBeNull();
    expect(await adapter.getItem(id)).toBeNull();
    expect(await adapter.resolvePlayables(id)).toEqual([]);
  });

  it('getItem answers a level as a container', async () => {
    expect(await adapter.getItem('text:scripture/bom/alma')).toMatchObject({ id: 'text:scripture/bom/alma', title: 'Alma', source: 'text', itemType: 'container', type: 'book' });
  });

  it('a level is built once for ten minutes; progress is read on every answer', async () => {
    await adapter.getList('text:scripture/bom/alma');
    const reads = f.asked.length;
    f.progress.set('scriptures|readalong:scripture/bom/sebom/34584', { percent: 50 });
    const again = await adapter.getList('text:scripture/bom/alma');
    expect(f.asked.length).toBe(reads);
    expect(again.items[2].progress).toBe(0.5);
    clock += 11 * 60 * 1000;
    await adapter.getList('text:scripture/bom/alma'); // stale: answered, and rebuilt behind it
    await new Promise(r => setTimeout(r, 0));
    expect(f.asked.length).toBe(reads * 2);
  });

  it('accepts the local id the registry hands it', async () => {
    expect((await adapter.getList('scripture/bom/alma'))?.id).toBe('text:scripture/bom/alma');
  });
});

describe('warming every level at boot', () => {
  it('builds every level, so the first browse of a book or a conference reads nothing', async () => {
    const out = await adapter.prepareSearch();
    // 4 roots; 2 volumes, 1 conference (April's one talk has no item), 1 poem collection; 3 books
    expect(out).toEqual({ entries: 11 });
    const reads = f.asked.length;
    await adapter.getList('text:scripture/bom/alma');
    await adapter.getList('text:talk/ldsgc/ldsgc202510');
    await adapter.getList('text:poem/remedy');
    expect(f.asked.length).toBe(reads);
  });
});

describe('a chapter filed twice under two book names', () => {
  it('is one chapter of the book whose name is a plain slug', async () => {
    const original = f.readalong.scriptureIndex;
    f.readalong.scriptureIndex = async () => {
      const ch = (verseId, book, chapter) => ({ volume: 'ot', textVersion: 'kjvf', verseId, book, chapter, localId: `scripture/ot/kjvf/${verseId}` });
      return { volumeTitles: {}, chapters: [ch(17539, 'solomon_s_song', 1), ch(17539, 'song-of-solomon', 1), ch(17556, 'solomon_s_song', 2), ch(17556, 'song-of-solomon', 2)] };
    };
    const vol = await adapter.getList('text:scripture/ot');
    expect(vol.items.map(r => [r.id, r.title, r.line2])).toEqual([['text:scripture/ot/song-of-solomon', 'Song of Solomon', '2 chapters']]);
    f.readalong.scriptureIndex = original;
  });
});

describe('a scripture chapter heard in another version', () => {
  it('shows the most heard of any version of that chapter in the volume', async () => {
    f.progress.set('scriptures|readalong:scripture/bom/lds/34541', { percent: 95 });
    f.progress.set('scriptures|readalong:scripture/bom/sebom/34541', { percent: 20 });
    f.progress.set('scriptures|plex:bom/sebom/34584', { percent: 40 });
    f.progress.set('scriptures|readalong:scripture/ot/kjvf/33578', { percent: 100 }); // another volume's id range
    const list = await adapter.getList('text:scripture/bom/alma');
    expect(list.items.map(r => r.progress)).toEqual([undefined, 0.95, 0.4]);
  });
});
