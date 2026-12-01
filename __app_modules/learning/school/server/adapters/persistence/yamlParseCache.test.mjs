import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { YamlParseCache } from './yamlParseCache.mjs';
import { YamlAssignmentStore } from './YamlAssignmentStore.mjs';
import { YamlBookLogStore } from './YamlBookLogStore.mjs';
import { YamlTermVerdictCache } from './YamlTermVerdictCache.mjs';
import { YamlProgramDayStore } from './YamlProgramDayStore.mjs';

// 2026-11-30 perf: School's YAML stores keep each file's parse until the file
// changes. Every answer must follow the disk exactly: a rewrite in place, an
// atomic replace, a deletion and a corrupt file all read as they would uncached.
const roots = [];
afterEach(() => { for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
const tmp = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'school-parse-cache-')); roots.push(dir); return dir; };
// A rewrite in place inside the same millisecond can keep mtime and size; real
// writers are milliseconds apart, so the tests step the clock as the disk would.
const bump = (file, ms) => { const t = new Date(Date.now() + ms); fs.utimesSync(file, t, t); };

describe('YamlParseCache', () => {
  it('parses once while the file is unchanged and hands out copies', () => {
    let parses = 0;
    const cache = new YamlParseCache({ parse: (text) => { parses += 1; return yaml.load(text); } });
    const file = path.join(tmp(), 'a.yml');
    fs.writeFileSync(file, yaml.dump({ list: [1, 2] }));
    const first = cache.readSync(file);
    first.list.push(3);
    expect(cache.readSync(file)).toEqual({ list: [1, 2] });
    expect(parses).toBe(1);
    const shared = cache.readSync(file, { shared: true });
    expect(Object.isFrozen(shared.list)).toBe(true);
    expect(() => { shared.list.push(4); }).toThrow();
  });

  it('sees a rewrite in place, an atomic replace and a deletion', async () => {
    const cache = new YamlParseCache();
    const file = path.join(tmp(), 'a.yml');
    fs.writeFileSync(file, 'n: 1\n');
    expect(await cache.read(file)).toEqual({ n: 1 });
    fs.writeFileSync(file, 'n: 2\n');
    bump(file, 1000);
    expect(await cache.read(file)).toEqual({ n: 2 });
    fs.writeFileSync(`${file}.tmp`, 'n: 3\n');
    fs.renameSync(`${file}.tmp`, file);
    expect(cache.readSync(file)).toEqual({ n: 3 });
    fs.unlinkSync(file);
    await expect(cache.read(file)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(() => cache.readSync(file)).toThrow(expect.objectContaining({ code: 'ENOENT' }));
  });

  it('never keeps a failed parse', () => {
    const cache = new YamlParseCache();
    const file = path.join(tmp(), 'a.yml');
    fs.writeFileSync(file, 'n: [1\n');
    expect(() => cache.readSync(file)).toThrow();
    expect(() => cache.readSync(file)).toThrow();
    // loadYamlSafe's contract: malformed YAML reads as null.
    expect(cache.loadSafeSync(file.replace(/\.yml$/, ''))).toBeNull();
    fs.writeFileSync(file, 'n: [1]\n');
    bump(file, 1000);
    expect(cache.readSync(file)).toEqual({ n: [1] });
    expect(cache.loadSafeSync(path.join(path.dirname(file), 'missing'))).toBeNull();
    expect(cache.loadSync(file.replace(/\.yml$/, ''))).toEqual({ n: [1] });
  });
});

describe('School stores read through the parse cache', () => {
  it('YamlAssignmentStore follows a hand edit, and still reports a corrupt file', async () => {
    const dir = tmp();
    const store = new YamlAssignmentStore({
      configService: { getHouseholdPath: (rel) => path.join(dir, rel) }, logger: { error() {}, warn() {}, info() {} },
    });
    const file = path.join(dir, 'school/plans/learners', 'learner1.yml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, yaml.dump({ learnerId: 'learner1', units: ['u1'], programs: [{ programId: 'flashcards', corpusId: 'c1' }] }));
    const first = await store.get('learner1');
    expect(first.units).toEqual(['u1']);
    first.units.push('tampered');
    expect((await store.get('learner1')).units).toEqual(['u1']);
    expect(store.readProgramEnrollment('learner1', 'c1')).toMatchObject({ programId: 'flashcards', corpusId: 'c1' });
    fs.writeFileSync(file, yaml.dump({ learnerId: 'learner1', units: ['u1', 'u2'] }));
    bump(file, 1000);
    expect((await store.get('learner1')).units).toEqual(['u1', 'u2']);
    expect(store.readProgramEnrollment('learner1', 'c1')).toBeNull();
    fs.writeFileSync(file, 'units: [\n');
    bump(file, 2000);
    expect(await store.get('learner1')).toBeNull();
    fs.unlinkSync(file);
    expect(await store.get('learner1')).toBeNull();
  });

  it('YamlBookLogStore reads a shelf the same twice running, and follows a hand edit', async () => {
    const dir = tmp();
    const store = new YamlBookLogStore({
      configService: { getHouseholdPath: (rel) => path.join(dir, rel) }, logger: { error() {}, warn() {}, info() {}, debug() {} },
    });
    const file = path.join(dir, 'school/records/books', 'learner_a.yml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'items: []\n');
    const first = await store.listForLearner('learner_a');
    expect(await store.listForLearner('learner_a')).toEqual(first);
    fs.writeFileSync(file, 'items: [\n');
    bump(file, 1000);
    await expect(store.listForLearner('learner_a')).rejects.toMatchObject({ code: 'BOOK_LOG_SHELF_UNREADABLE' });
  });

  it('YamlTermVerdictCache follows a rewrite of the term file', async () => {
    const dir = tmp();
    const cache = new YamlTermVerdictCache({ configService: { getHouseholdPath: (rel) => path.join(dir, rel) }, logger: { warn() {} } });
    await cache.write('learner1', 'fall', { version: 3, computedAt: 'x', days: { '2026-11-30': { state: 'incomplete' } } });
    const first = await cache.read('learner1', 'fall');
    first.days['2026-11-30'].state = 'tampered';
    expect((await cache.read('learner1', 'fall')).days['2026-11-30'].state).toBe('incomplete');
    await cache.write('learner1', 'fall', { version: 3, computedAt: 'y', days: { '2026-11-30': { state: 'complete' } } });
    expect((await cache.read('learner1', 'fall')).days['2026-11-30'].state).toBe('complete');
  });

  it('YamlProgramDayStore answers ok, missing and corrupt as before', async () => {
    const dir = tmp();
    const store = new YamlProgramDayStore({ rootDir: dir, logger: { warn() {} } });
    expect(await store.read('learner1', '2026-11-30')).toEqual({ status: 'missing', events: [] });
    const file = path.join(dir, 'learner1', '2026-11-30.yml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, yaml.dump({ events: [{ type: 'a' }] }));
    const first = await store.read('learner1', '2026-11-30');
    expect(first).toEqual({ status: 'ok', events: [{ type: 'a' }] });
    first.events.push({ type: 'tampered' });
    expect((await store.read('learner1', '2026-11-30')).events).toEqual([{ type: 'a' }]);
    fs.writeFileSync(file, 'events: [\n');
    bump(file, 1000);
    expect((await store.read('learner1', '2026-11-30')).status).toBe('corrupt');
    fs.writeFileSync(file, yaml.dump({ events: [{ type: 'b' }] }));
    bump(file, 2000);
    expect((await store.read('learner1', '2026-11-30')).events).toEqual([{ type: 'b' }]);
  });
});
