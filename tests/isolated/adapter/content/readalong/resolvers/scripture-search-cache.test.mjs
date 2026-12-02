// ScriptureResolver.search reuses its chapter list and headings across
// keystrokes. 2026-12-02: every readalong keystroke listed each volume's
// chapter directory and stat'ed the directory once per chapter (~1,600
// synchronous stats) before it could say "no match", holding the event loop
// while every other source of an everything search waited.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptureResolver } from '../../../../../../__capabilities/content-catalog/server/adapters/providers/readalong/resolvers/scripture.mjs';

const DEFAULTS = { ot: { text: 'kjvf' }, nt: { text: 'kjvf' } };
let dataPath;

function writeChapter(dir, name, title) {
  fs.mkdirSync(path.join(dataPath, dir), { recursive: true });
  fs.writeFileSync(
    path.join(dataPath, dir, `${name}.yml`),
    `- verse_id: ${parseInt(name, 10)}\n  headings:\n    title: ${title}\n  text: x\n`
  );
}

beforeAll(() => {
  dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'scripture-cache-'));
  writeChapter('ot/kjvf', '00001-genesis-1', 'The Creation');
  writeChapter('ot/kjvf', '00032-genesis-2', 'The Garden');
  writeChapter('nt/kjvf', '23146-matthew-1', 'A Genealogy');
});

afterAll(() => {
  fs.rmSync(dataPath, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const search = (q) => ScriptureResolver.search(q, dataPath, { version: 'nirv', defaults: DEFAULTS, take: 20 });

function countFileCalls() {
  const names = ['readdirSync', 'statSync', 'lstatSync', 'readFileSync', 'existsSync', 'accessSync'];
  const spies = names.map((name) => vi.spyOn(fs, name));
  return () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
}

describe('ScriptureResolver.search cache', () => {
  it('a second keystroke that matches nothing touches no files', () => {
    expect(search("donald's winter")).toEqual([]);
    const calls = countFileCalls();
    expect(search("donald's snow")).toEqual([]);
    expect(calls()).toBe(0);
  });

  it('still finds a heading from the cache', () => {
    search('creation');
    const calls = countFileCalls();
    expect(search('garden').map((r) => r.localId)).toEqual(['scripture/ot/kjvf/32']);
    expect(calls()).toBe(0);
  });

  it('a chapter added on disk is found once the cache is past its lifetime', () => {
    // Ahead of the real clock, so caches built by earlier tests read as old.
    const start = Date.now() + 24 * 60 * 60 * 1000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(start);
    expect(search('flood')).toEqual([]);
    writeChapter('ot/kjvf', '00140-genesis-6', 'The Flood');
    vi.setSystemTime(start + 5 * 60 * 1000);
    expect(search('flood')).toEqual([]);
    vi.setSystemTime(start + 11 * 60 * 1000);
    expect(search('flood').map((r) => r.localId)).toEqual(['scripture/ot/kjvf/140']);
  });

  it('prepareSearch reads the headings ahead, so the first search reads no chapter file', async () => {
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'scripture-warm-'));
    try {
      fs.mkdirSync(path.join(fresh, 'ot/kjvf'), { recursive: true });
      fs.writeFileSync(path.join(fresh, 'ot/kjvf/00001-genesis-1.yml'), '- verse_id: 1\n  headings:\n    title: The Creation\n');
      await ScriptureResolver.prepareSearch(fresh, { version: 'nirv', defaults: DEFAULTS });
      const reads = vi.spyOn(fs, 'readFileSync');
      const found = ScriptureResolver.search('creation', fresh, { version: 'nirv', defaults: DEFAULTS, take: 20 });
      expect(found.map((r) => r.localId)).toEqual(['scripture/ot/kjvf/1']);
      expect(reads).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true });
    }
  });
});
