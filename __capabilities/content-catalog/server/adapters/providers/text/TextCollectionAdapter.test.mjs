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
        listId: 'text:scripture/bom/alma', chapter: 1, progress: 1 },
      { id: 'readalong:scripture/bom/sebom/34541', title: 'Alma 32', line2: '11 min', kind: 'scripture', playable: true, browsable: false,
        listId: 'text:scripture/bom/alma', durationSec: 635, chapter: 32, progress: 0.31 },
      { id: 'readalong:scripture/bom/sebom/34584', title: 'Alma 33', line2: '5 min', kind: 'scripture', playable: true, browsable: false,
        listId: 'text:scripture/bom/alma', durationSec: 300, chapter: 33 },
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
    // The rebuild runs in the background (its reads yield between chapters): wait for it.
    await vi.waitFor(() => expect(f.asked.length).toBe(reads * 2));
  });

  it('accepts the local id the registry hands it', async () => {
    expect((await adapter.getList('scripture/bom/alma'))?.id).toBe('text:scripture/bom/alma');
  });
});

describe('warming every level at boot', () => {
  it('builds every level, so the first browse of a book or a conference reads nothing', async () => {
    const out = await adapter.prepareSearch();
    // 4 roots; 2 volumes, 1 conference (April's one talk has no item), 1 poem collection;
    // 2 books (Genesis has no chapter item: an empty level, not built)
    expect(out).toEqual({ entries: 10 });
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

describe('failed and empty builds', () => {
  const quiet = () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() });
  const MIN = 60 * 1000;

  it('a scripture index with no chapters is a failed build: logged once per retry window, not cached', async () => {
    const log = quiet();
    let reads = 0;
    f.readalong.scriptureIndex = async () => { reads += 1; return { chapters: [], volumeTitles: {} }; };
    const a = new TextCollectionAdapter({ registry: f.registry, logger: log, now: () => clock });
    await expect(a.getList('text:scripture')).rejects.toThrow(/empty level/);
    await expect(a.getList('text:scripture')).rejects.toThrow(/empty level/);
    expect(reads).toBe(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith('text.browse.empty-level', { id: 'text:scripture' });
    clock += MIN + 1;
    await expect(a.getList('text:scripture')).rejects.toThrow(/empty level/);
    expect(reads).toBe(2);
    expect(log.warn).toHaveBeenCalledTimes(2);
  });

  it('an empty rebuild keeps the previous good level', async () => {
    const log = quiet();
    const a = new TextCollectionAdapter({ registry: f.registry, logger: log, now: () => clock });
    const good = await a.getList('text:talk/ldsgc/ldsgc202510');
    f.readalong.talkEntries = async () => []; // the videos went away: the mount is gone
    f.readalong.talkVideosPresent = async () => false;
    clock += 11 * MIN;
    expect((await a.getList('text:talk/ldsgc/ldsgc202510')).items).toEqual(good.items);
    await new Promise(r => setTimeout(r, 0));
    expect(log.warn).toHaveBeenCalledWith('text.browse.empty-level', { id: 'text:talk/ldsgc/ldsgc202510' });
    expect((await a.getList('text:talk/ldsgc/ldsgc202510')).items).toEqual(good.items);
  });

  it('a rebuild that throws is logged, keeps the previous level, and is not retried for a minute', async () => {
    const log = quiet();
    const a = new TextCollectionAdapter({ registry: f.registry, logger: log, now: () => clock });
    const good = await a.getList('text:poem');
    let calls = 0;
    f.readalong.poemCollections = () => { calls += 1; throw new Error('mount gone'); };
    clock += 11 * MIN;
    expect((await a.getList('text:poem')).items).toEqual(good.items);
    await new Promise(r => setTimeout(r, 0));
    expect(log.warn).toHaveBeenCalledWith('text.browse.build-failed', { path: 'poem', error: 'mount gone' });
    for (let i = 0; i < 5; i += 1) expect((await a.getList('text:poem')).items).toEqual(good.items);
    expect(calls).toBe(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
    clock += MIN + 1;
    await a.getList('text:poem');
    await new Promise(r => setTimeout(r, 0));
    expect(calls).toBe(2);
  });

  it('a stale level is answered before its rebuild finishes', async () => {
    const a = new TextCollectionAdapter({ registry: f.registry, now: () => clock });
    const good = await a.getList('text:scripture/bom/alma');
    let release;
    const gate = new Promise(r => { release = r; });
    const index = f.readalong.scriptureIndex;
    let rebuilding = 0;
    let rebuilt = false;
    f.readalong.scriptureIndex = async () => {
      rebuilding += 1;
      await gate;
      const out = await index();
      // the rebuilt level drops Alma 33
      return { ...out, chapters: out.chapters.filter(c => c.verseId !== 34584) };
    };
    clock += 11 * MIN;
    const stale = await a.getList('text:scripture/bom/alma');
    expect(stale.items.map(r => r.id)).toEqual(good.items.map(r => r.id));
    expect(rebuilding).toBe(1); // the rebuild started and is held at the gate
    expect(rebuilt).toBe(false);
    release();
    for (let i = 0; i < 20 && (await a.getList('text:scripture/bom/alma')).total === 3; i += 1) {
      await new Promise(r => setTimeout(r, 1));
    }
    rebuilt = (await a.getList('text:scripture/bom/alma')).total === 2;
    expect(rebuilt).toBe(true);
  });
});

describe('the warm-up log and hymn lengths', () => {
  it('logs text.browse.warmed with the levels built', async () => {
    const log = { info: vi.fn(), warn: vi.fn() };
    const a = new TextCollectionAdapter({ registry: f.registry, logger: log, now: () => clock });
    await a.prepareSearch();
    expect(log.info).toHaveBeenCalledWith('text.browse.warmed', { levels: 10, hymnLengths: 0, ms: expect.any(Number) });
  });

  it('hymn minutes come from the warm-up, never from a request', async () => {
    const lengths = new Map();
    const singalong = f.registry.get('singalong');
    singalong.songDurations = vi.fn(async () => { lengths.set('hymn/5', 236); lengths.set('hymn/2', 0); return lengths; });
    singalong.songDuration = (c, n) => lengths.get(`${c}/${n}`) ?? null;
    const log = { info: vi.fn(), warn: vi.fn() };
    const a = new TextCollectionAdapter({ registry: f.registry, logger: log, now: () => clock });
    const before = await a.getList('text:hymn');
    expect(before.items.map(r => r.line2)).toEqual(['', '']);
    expect(singalong.songDurations).not.toHaveBeenCalled();
    await a.prepareSearch();
    const after = await a.getList('text:hymn');
    expect(after.items.map(r => [r.id, r.line2, r.durationSec])).toEqual([
      ['singalong:hymn/2', '', undefined],
      ['singalong:hymn/5', '4 min', 236],
    ]);
    expect(log.info).toHaveBeenCalledWith('text.browse.warmed', expect.objectContaining({ hymnLengths: 2 }));
  });
});

describe('scripture progress in the older progress files', () => {
  it('a chapter heard in readalong.yml or narrated.yml shows', async () => {
    f.progress.set('narrated|narrated:scripture/bom/sebom/34541', { percent: 60 });
    f.progress.set('readalong|readalong:scripture/bom/sebom/34584', { percent: 100 });
    const list = await adapter.getList('text:scripture/bom/alma');
    expect(list.items.map(r => r.progress)).toEqual([undefined, 0.6, 1]);
  });
});

describe('absent is not failed', () => {
  const quiet = () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() });

  it('a conference with no playable talk while the series has videos is not a level (404), not a failure', async () => {
    const log = quiet();
    f.readalong.talkVideosPresent = async () => true;
    const realEntries = f.readalong.talkEntries;
    f.readalong.talkEntries = (folder) => (folder === CONF ? [{ localId: `${CONF}/11`, number: 11, title: 'Introduction' }] : realEntries(folder));
    const a = new TextCollectionAdapter({ registry: f.registry, logger: log, now: () => clock });
    expect(await a.getList('text:talk/ldsgc/ldsgc202510')).toBeNull();
    expect(await a.getList('text:talk/ldsgc/ldsgc209912')).toBeNull();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('a series with no video at all is the mount away: a failed build', async () => {
    const log = quiet();
    f.readalong.talkEntries = async () => [];
    f.readalong.talkVideosPresent = async () => false;
    const a = new TextCollectionAdapter({ registry: f.registry, logger: log, now: () => clock });
    await expect(a.getList('text:talk/ldsgc')).rejects.toThrow(/empty level/);
    await expect(a.getList('text:talk/ldsgc/ldsgc202504')).rejects.toThrow(/empty level/);
    expect(log.warn).toHaveBeenCalledWith('text.browse.empty-level', { id: 'text:talk/ldsgc' });
  });

  it('a series whose conferences hold only non-talks while videos exist is not a level', async () => {
    f.readalong.talkEntries = async () => [{ localId: 'x/y/1', number: 1, title: 'Sustaining of Officers' }];
    f.readalong.talkVideosPresent = async () => true;
    const a = new TextCollectionAdapter({ registry: f.registry, logger: quiet(), now: () => clock });
    expect(await a.getList('text:talk/ldsgc')).toBeNull();
  });

  it('a household with no hymn or poetry folder has no such level, and nothing is logged', async () => {
    const log = quiet();
    const singalong = f.registry.get('singalong');
    singalong.songEntries = async () => [];
    singalong.hasCollection = () => false;
    f.readalong.poemCollections = () => [];
    f.readalong.hasCollection = (name) => name !== 'poetry';
    const a = new TextCollectionAdapter({ registry: f.registry, logger: log, now: () => clock });
    expect(await a.getList('text:hymn')).toBeNull();
    expect(await a.getList('text:poem')).toBeNull();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('a hymn folder with no hymn in it is still a failed build', async () => {
    const singalong = f.registry.get('singalong');
    singalong.songEntries = async () => [];
    singalong.hasCollection = () => true;
    const a = new TextCollectionAdapter({ registry: f.registry, logger: quiet(), now: () => clock });
    await expect(a.getList('text:hymn')).rejects.toThrow(/empty level/);
  });
});

describe('containerOf (Continue listening: the collection a text item belongs to)', () => {
  it('a scripture chapter is its book, found by volume and first verse in any version', async () => {
    expect(await adapter.containerOf('readalong:scripture/bom/sebom/34541')).toBe('text:scripture/bom/alma');
    expect(await adapter.containerOf('readalong:scripture/bom/rex/34541')).toBe('text:scripture/bom/alma');
    expect(await adapter.containerOf('readalong:scripture/bom/sebom/99999')).toBeNull();
    expect(await adapter.containerOf('readalong:scripture/readers/41361')).toBeNull();
  });

  it('a talk is its conference (short or long id); a poem its collection; a hymn none', async () => {
    expect(await adapter.containerOf('talk:ldsgc202510/26')).toBe('text:talk/ldsgc/ldsgc202510');
    expect(await adapter.containerOf('talk:ldsgc/ldsgc202510/26')).toBe('text:talk/ldsgc/ldsgc202510');
    expect(await adapter.containerOf('readalong:poetry/remedy/01')).toBe('text:poem/remedy');
    expect(await adapter.containerOf('singalong:hymn/2')).toBeNull();
    expect(await adapter.containerOf('plex:123')).toBeNull();
  });

  it('scripture rows carry their chapter number', async () => {
    const list = await adapter.getList('text:scripture/bom/alma');
    expect(list.items.map(r => r.chapter)).toEqual([1, 32, 33]);
  });
});

describe('containerOf caching', () => {
  it('builds the verse-to-book map once per chapter index', async () => {
    const index = await f.readalong.scriptureIndex();
    const chapters = index.chapters;
    let reads = 0;
    const proxied = { ...index, get chapters() { reads += 1; return chapters; } };
    f.readalong.scriptureIndex = vi.fn(async () => proxied);
    expect(await adapter.containerOf('readalong:scripture/bom/sebom/34541')).toBe('text:scripture/bom/alma');
    expect(await adapter.containerOf('readalong:scripture/bom/sebom/34584')).toBe('text:scripture/bom/alma');
    expect(await adapter.containerOf('readalong:scripture/ot/kjvf/1')).toBe('text:scripture/ot/genesis');
    expect(reads).toBe(1);
  });

  it('an empty index (a mount away) is not read again for 60 s', async () => {
    f.readalong.scriptureIndex = vi.fn(async () => ({ chapters: [] }));
    expect(await adapter.containerOf('readalong:scripture/bom/sebom/34541')).toBeNull();
    expect(await adapter.containerOf('readalong:scripture/bom/sebom/34584')).toBeNull();
    expect(f.readalong.scriptureIndex).toHaveBeenCalledTimes(1);
    clock += 61_000;
    await adapter.containerOf('readalong:scripture/bom/sebom/34541');
    expect(f.readalong.scriptureIndex).toHaveBeenCalledTimes(2);
  });

  it('a failed index read is remembered the same way', async () => {
    f.readalong.scriptureIndex = vi.fn(async () => { throw new Error('mount away'); });
    expect(await adapter.containerOf('readalong:scripture/bom/sebom/34541')).toBeNull();
    expect(await adapter.containerOf('readalong:scripture/bom/sebom/34541')).toBeNull();
    expect(f.readalong.scriptureIndex).toHaveBeenCalledTimes(1);
  });
});
