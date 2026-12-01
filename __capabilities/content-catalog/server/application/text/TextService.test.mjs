import { describe, it, expect } from 'vitest';
import { TextService } from './TextService.mjs';

const items = {
  'readalong:scripture/bom/sebom/34541': {
    id: 'readalong:scripture/bom/sebom/34541', title: 'Alma 32', mediaUrl: '/a', metadata: { parentTitle: 'Book of Mormon', resolved: { volume: 'bom', textVersion: 'sebom', audioRecording: 'rex', verseId: '34541' } },
    content: { data: [{ verse: '1', format: 'prose', headings: { heading: 'Some Success' }, text: 'And it came to pass.' }, { verse: '2', format: 'prose', text: 'And after.' }] },
  },
  'talk:ldsgc/ldsgc202510/12': {
    id: 'talk:ldsgc/ldsgc202510/12', title: 'Blessed Are the Peacemakers', mediaUrl: '/v',
    metadata: { speaker: 'By Elder Gary E. Stevenson • Of the Quorum of the Twelve Apostles', parentTitle: 'October 2025', date: '2025-10-04', content: ['First.', '## Peace', 'Second.'] },
  },
  'singalong:hymn/5': { id: 'singalong:hymn/5', mediaUrl: '/h', title: 'High on the Mountain Top', metadata: { number: 5 }, content: { data: [['High on the mountain top']] } },
  'readalong:poetry/remedy/01': { id: 'readalong:poetry/remedy/01', mediaUrl: '/p', title: 'The Peace of Wild Things', metadata: { author: 'Wendell Berry' }, content: { data: [['When despair']] } },
  'readalong:poetry/remedy/99': { id: 'readalong:poetry/remedy/99', mediaUrl: '/p', title: 'Empty', metadata: {}, content: { data: [] } },
};
const catalog = { resolve: id => (items[id] ? { id } : null), getItem: async r => items[r.id] ?? null };
const anchors = (saved = {}) => ({ load: (id, rec) => saved[`${id}|${rec}`] ?? [], save: (id, rec, a) => { saved[`${id}|${rec}`] = a; } });
const recorder = () => {
  const lines = [];
  const at = (level) => (event, data) => lines.push({ level, event, data });
  return { lines, logger: { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error'), sampled: (event, data, opts) => lines.push({ level: opts?.level, event, data, sampled: true }) } };
};
const svc = (over = {}) => new TextService({ contentCatalog: catalog, anchorStore: anchors(), manifestTiming: () => ({ leadInMs: 0, tailMs: 0 }), logger: {}, ...over });

describe('TextService.item', () => {
  it('scripture: blocks, context, estimated timing, rev', async () => {
    const r = await svc().item('readalong', 'scripture/bom/sebom/34541');
    expect(r.kind).toBe('ok');
    expect(r.text).toMatchObject({ id: 'readalong:scripture/bom/sebom/34541', kind: 'scripture', title: 'Alma 32', byline: 'Book of Mormon',
      context: { volume: 'bom', book: 'Alma', chapter: 32, version: 'sebom', recording: 'rex' }, timing: { source: 'estimated', leadInMs: 0, tailMs: 0 } });
    expect(r.text.blocks.map(b => b.t)).toEqual(['heading', 'verse', 'verse']);
    expect(r.text.rev).toMatch(/^[0-9a-f]{12}$/);
    expect(r.etag).toMatch(/^[0-9a-f]{16}$/);
    expect(Object.keys(r).sort()).toEqual(['etag', 'kind', 'text']);
  });
  it('talk: byline cleaned, office and conference in context; legacy id maps', async () => {
    const r = await svc().item('readalong', 'talks/ldsgc/ldsgc202510/12');
    expect(r.text).toMatchObject({ id: 'talk:ldsgc/ldsgc202510/12', kind: 'talk', byline: 'Elder Gary E. Stevenson',
      context: { conference: 'October 2025', office: 'Of the Quorum of the Twelve Apostles', date: '2025-10-04' } });
    expect(r.text.context.session).toBeUndefined();
    expect(r.text.blocks.map(b => b.t)).toEqual(['para', 'heading', 'para']);
  });
  it('talk as the adapters build it: byline in speaker, office and conference beside it', async () => {
    const talk = { id: 'talk:ldsgc/ldsgc202504/13', title: 'T', mediaUrl: '/v',
      metadata: { speaker: 'Elder X', office: 'Of the Seventy', conference: 'April 2025', parentTitle: 'General Conference April 2025', content: ['Words.'] } };
    const cat = { resolve: id => ({ id }), getItem: async () => talk };
    const r = await svc({ contentCatalog: cat }).item('talk', 'ldsgc/ldsgc202504/13');
    expect(r.text).toMatchObject({ byline: 'Elder X', context: { office: 'Of the Seventy', conference: 'April 2025' } });
  });
  it('talk: a session only from the data, a YAML date as a day', async () => {
    const talk = { id: 'talk:ldsgc/x/1', title: 'T', mediaUrl: '/v', metadata: { speaker: 'Presented by Someone', session: 'Saturday Morning', date: new Date('2025-10-04T00:00:00Z'), content: ['Words.'] } };
    const cat = { resolve: id => ({ id }), getItem: async () => talk };
    const r = await svc({ contentCatalog: cat }).item('talk', 'ldsgc/x/1');
    expect(r.text).toMatchObject({ byline: 'Someone', context: { session: 'Saturday Morning', date: '2025-10-04' } });
    expect(r.text.context.office).toBeUndefined();
  });
  it('hymn and poem', async () => {
    expect((await svc().item('hymn', '5')).text).toMatchObject({ id: 'singalong:hymn/5', kind: 'hymn', byline: 'Hymn 5', context: { number: 5 } });
    expect((await svc().item('readalong', 'poetry/remedy/01')).text).toMatchObject({ kind: 'poem', byline: 'Wendell Berry' });
  });
  it('none when the item has no text, not_found when unknown or not a text kind', async () => {
    expect((await svc().item('readalong', 'poetry/remedy/99')).kind).toBe('none');
    expect((await svc().item('readalong', 'poetry/remedy/77')).kind).toBe('not_found');
    expect((await svc().item('plex', '1')).kind).toBe('not_found');
  });
  it('not_found when the resolved item is a container (not playable), none only for a playable item', async () => {
    const container = { id: 'talk:ldsgc/ldsgc202510', title: 'October 2025', isPlayable: () => false, metadata: { content: ['Words.'] } };
    const plain = { id: 'readalong:poetry/remedy', title: 'Remedy', content: { data: [['A line']] } };
    const cat = { resolve: id => ({ id }), getItem: async r => (r.id.startsWith('talk:') ? container : plain) };
    expect(await svc({ contentCatalog: cat }).item('talk', 'ldsgc/ldsgc202510')).toEqual({ kind: 'not_found' });
    expect(await svc({ contentCatalog: cat }).item('readalong', 'poetry/remedy')).toEqual({ kind: 'not_found' });
    const playableNoText = { id: 'talk:ldsgc/x/2', title: 'T', isPlayable: () => true, metadata: { content: [] } };
    const cat2 = { resolve: id => ({ id }), getItem: async () => playableNoText };
    expect((await svc({ contentCatalog: cat2 }).item('talk', 'ldsgc/x/2')).kind).toBe('none');
  });
  it('a manifest timing failure falls back to 0 with one warn', async () => {
    const { lines, logger } = recorder();
    const r = await svc({ logger, manifestTiming: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); } })
      .item('readalong', 'scripture/bom/sebom/34541');
    expect(r.kind).toBe('ok');
    expect(r.text.timing).toEqual({ source: 'estimated', leadInMs: 0, tailMs: 0 });
    expect(lines.filter(l => l.event === 'text.timing.manifest-failed')).toEqual([
      { level: 'warn', event: 'text.timing.manifest-failed', data: { kind: 'scripture', recording: 'rex', error: 'EACCES' } },
    ]);
  });
  it('a container request answers with the chapter the catalog picked', async () => {
    const cat = { resolve: id => ({ id }), getItem: async () => items['readalong:scripture/bom/sebom/34541'] };
    const r = await svc({ contentCatalog: cat }).item('readalong', 'scripture/bom');
    expect(r.text.id).toBe('readalong:scripture/bom/sebom/34541');
  });
  it('a conference answers not_found even when the catalog picks one of its talks', async () => {
    const cat = { resolve: id => ({ id }), getItem: async () => items['talk:ldsgc/ldsgc202510/12'] };
    expect(await svc({ contentCatalog: cat }).item('talk', 'ldsgc/ldsgc202510')).toEqual({ kind: 'not_found' });
    expect(await svc({ contentCatalog: cat }).anchor('talk', 'ldsgc/ldsgc202510', { block: 0, positionMs: 1, rev: 'r' })).toEqual({ kind: 'not_found' });
    expect((await svc({ contentCatalog: cat }).item('talk', 'ldsgc/ldsgc202510/12')).kind).toBe('ok');
  });
  it('failed (logged) when the catalog throws', async () => {
    const { lines, logger } = recorder();
    const cat = { resolve: id => ({ id }), getItem: async () => { throw new Error('disk gone'); } };
    expect((await svc({ contentCatalog: cat, logger }).item('hymn', '5')).kind).toBe('failed');
    expect(lines).toContainEqual({ level: 'warn', event: 'text.item.failed', data: { source: 'hymn', id: 'singalong:hymn/5', error: 'disk gone' } });
  });
  it('logs served (sampled debug) and none (info)', async () => {
    const { lines, logger } = recorder();
    await svc({ logger }).item('hymn', '5');
    await svc({ logger }).item('readalong', 'poetry/remedy/99');
    expect(lines.find(l => l.event === 'text.item.served')).toMatchObject({ level: 'debug', sampled: true, data: { source: 'hymn', kind: 'hymn', blocks: 1, timing: 'estimated', ms: expect.any(Number) } });
    expect(lines).toContainEqual({ level: 'info', event: 'text.item.none', data: { source: 'readalong', id: 'readalong:poetry/remedy/99' } });
  });
  it('lead-in and tail come from the manifest for the recording', async () => {
    const r = await svc({ manifestTiming: (kind, rec) => (kind === 'scripture' && rec === 'rex' ? { leadInMs: 3500, tailMs: 2000 } : { leadInMs: 0, tailMs: 0 }) })
      .item('readalong', 'scripture/bom/sebom/34541');
    expect(r.text.timing).toEqual({ source: 'estimated', leadInMs: 3500, tailMs: 2000 });
  });
  it('anchors for the current rev make the timing anchored', async () => {
    const first = await svc().item('readalong', 'scripture/bom/sebom/34541');
    const saved = { 'readalong:scripture/bom/sebom/34541|rex': [{ block: 1, positionMs: 4000, rev: first.text.rev }, { block: 2, positionMs: 9000, rev: 'stale' }] };
    const r = await svc({ anchorStore: anchors(saved) }).item('readalong', 'scripture/bom/sebom/34541');
    expect(r.text.timing).toEqual({ source: 'anchored', leadInMs: 0, tailMs: 0, starts: [null, 4000, null] });
  });
  it('a damaged anchor file is logged and read as none', async () => {
    const { lines, logger } = recorder();
    const broken = { load: () => { throw new Error('bad yaml'); }, save: () => {} };
    const r = await svc({ anchorStore: broken, logger }).item('readalong', 'scripture/bom/sebom/34541');
    expect(r.text.timing.source).toBe('estimated');
    expect(lines).toContainEqual({ level: 'warn', event: 'text.anchor.load-failed', data: { id: 'readalong:scripture/bom/sebom/34541', recording: 'rex', error: 'bad yaml' } });
  });
});

describe('TextService.anchor', () => {
  it('saves, answers the merged timing; refuses with a reason', async () => {
    const saved = {};
    const s = svc({ anchorStore: anchors(saved) });
    const { text } = await s.item('readalong', 'scripture/bom/sebom/34541');
    const ok = await s.anchor('readalong', 'scripture/bom/sebom/34541', { block: 2, positionMs: 9000, rev: text.rev });
    expect(ok).toMatchObject({ kind: 'ok', timing: { source: 'anchored', starts: [null, null, 9000] }, deltaMs: expect.any(Number) });
    expect(saved['readalong:scripture/bom/sebom/34541|rex']).toEqual([{ block: 2, positionMs: 9000, rev: text.rev }]);
    expect(await s.anchor('readalong', 'scripture/bom/sebom/34541', { block: 1, positionMs: 9500, rev: text.rev })).toEqual({ kind: 'refused', why: 'order' });
  });
  it('an anchor changes the etag; the text-only rev stays valid for the next anchor', async () => {
    const s = svc({ anchorStore: anchors({}) });
    const before = await s.item('readalong', 'scripture/bom/sebom/34541');
    const posted = await s.anchor('readalong', 'scripture/bom/sebom/34541', { block: 2, positionMs: 9000, rev: before.text.rev });
    const after = await s.item('readalong', 'scripture/bom/sebom/34541');
    expect(after.text.rev).toBe(before.text.rev);
    expect(after.etag).not.toBe(before.etag);
    expect(posted.etag).toBe(after.etag);
    expect((await s.anchor('readalong', 'scripture/bom/sebom/34541', { block: 1, positionMs: 4000, rev: before.text.rev })).kind).toBe('ok');
  });
  it('talks, poems and hymns anchor under the default recording', async () => {
    const saved = {};
    const s = svc({ anchorStore: anchors(saved) });
    const { text } = await s.item('hymn', '5');
    await s.anchor('hymn', '5', { block: 0, positionMs: 1000, rev: text.rev });
    expect(Object.keys(saved)).toEqual(['singalong:hymn/5|default']);
  });
  it('passes not_found and none through; logs saved and refused', async () => {
    const { lines, logger } = recorder();
    const s = svc({ logger, anchorStore: anchors({}) });
    expect(await s.anchor('plex', '1', { block: 0, positionMs: 1, rev: 'x' })).toEqual({ kind: 'not_found' });
    expect((await s.anchor('readalong', 'poetry/remedy/99', { block: 0, positionMs: 1, rev: 'x' })).kind).toBe('none');
    const { text } = await s.item('readalong', 'scripture/bom/sebom/34541');
    expect(await s.anchor('readalong', 'scripture/bom/sebom/34541', { block: 1, positionMs: 4000, rev: 'old' })).toEqual({ kind: 'refused', why: 'rev' });
    await s.anchor('readalong', 'scripture/bom/sebom/34541', { block: 1, positionMs: 4000, rev: text.rev });
    expect(lines).toContainEqual({ level: 'warn', event: 'text.anchor.refused', data: { source: 'readalong', id: 'readalong:scripture/bom/sebom/34541', block: 1, why: 'rev' } });
    expect(lines.find(l => l.event === 'text.anchor.saved')).toMatchObject({ level: 'info', data: { source: 'readalong', id: 'readalong:scripture/bom/sebom/34541', block: 1, recording: 'rex', deltaMs: 0 } });
  });
  it('an unreadable anchor file fails the post without saving (no overwrite), logged once', async () => {
    const { lines, logger } = recorder();
    let saves = 0;
    const store = { load: () => { throw new Error('bad yaml'); }, save: () => { saves += 1; } };
    const s = svc({ logger, anchorStore: store });
    const { text } = await s.item('hymn', '5');
    lines.length = 0;
    expect(await s.anchor('hymn', '5', { block: 0, positionMs: 1000, rev: text.rev })).toEqual({ kind: 'failed' });
    expect(saves).toBe(0);
    expect(lines.filter(l => l.event === 'text.anchor.load-failed')).toHaveLength(1);
  });
  it('a manifest timing failure while anchoring still saves and answers', async () => {
    const { lines, logger } = recorder();
    const saved = {};
    const s = svc({ logger, anchorStore: anchors(saved), manifestTiming: () => { throw new Error('EIO'); } });
    const { text } = await s.item('hymn', '5');
    const r = await s.anchor('hymn', '5', { block: 0, positionMs: 1000, rev: text.rev });
    expect(r).toMatchObject({ kind: 'ok', timing: { source: 'anchored', leadInMs: 0, tailMs: 0, starts: [1000] } });
    expect(saved['singalong:hymn/5|default']).toHaveLength(1);
    expect(lines.some(l => l.event === 'text.timing.manifest-failed')).toBe(true);
  });
  it('two concurrent posts for one item and recording both keep their anchor', async () => {
    const hymn = { id: 'singalong:hymn/5', title: 'H', mediaUrl: '/h', metadata: { number: 5 }, content: { data: [['a'], ['b'], ['c']] } };
    const saved = {};
    const s = svc({ contentCatalog: { resolve: id => ({ id }), getItem: async () => hymn }, anchorStore: anchors(saved) });
    const { text } = await s.item('hymn', '5');
    const [a, b] = await Promise.all([
      s.anchor('hymn', '5', { block: 0, positionMs: 1000, rev: text.rev }),
      s.anchor('hymn', '5', { block: 2, positionMs: 9000, rev: text.rev }),
    ]);
    expect([a.kind, b.kind]).toEqual(['ok', 'ok']);
    expect(saved['singalong:hymn/5|default']).toEqual([{ block: 0, positionMs: 1000, rev: text.rev }, { block: 2, positionMs: 9000, rev: text.rev }]);
    expect(b.timing.starts).toEqual([1000, null, 9000]);
  });
  it('a store that fails on the re-read before saving fails the post without saving', async () => {
    const { lines, logger } = recorder();
    let loads = 0; let saves = 0;
    const store = { load: () => { loads += 1; if (loads > 1) throw new Error('EIO'); return []; }, save: () => { saves += 1; } };
    const s = svc({ logger, anchorStore: store });
    expect(await s.anchor('hymn', '5', { block: 0, positionMs: 1000, rev: (await svc().item('hymn', '5')).text.rev })).toEqual({ kind: 'failed' });
    expect(saves).toBe(0);
    expect(lines.filter(l => l.event === 'text.anchor.load-failed')).toHaveLength(1);
  });
  it('failed (logged) when the store cannot write', async () => {
    const { lines, logger } = recorder();
    const store = { load: () => [], save: () => { throw new Error('EACCES'); } };
    const s = svc({ logger, anchorStore: store });
    const { text } = await s.item('hymn', '5');
    expect(await s.anchor('hymn', '5', { block: 0, positionMs: 1000, rev: text.rev })).toEqual({ kind: 'failed' });
    expect(lines.find(l => l.event === 'text.anchor.failed')).toMatchObject({ level: 'warn', data: { id: 'singalong:hymn/5', error: 'EACCES' } });
  });
});
