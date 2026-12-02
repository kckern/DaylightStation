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

// Review fixes (2026-12-02): a folder whose signature changed is re-read in
// the background while the headings already known keep answering, and the
// boot read never has more than 16 chapter files open at once.
describe('ScriptureResolver heading cache refresh', () => {
  it('serves the known headings while a changed folder is re-read, then the new ones', async () => {
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'scripture-refresh-'));
    const opts = { version: 'nirv', defaults: DEFAULTS, take: 20 };
    try {
      const dir = path.join(fresh, 'ot/kjvf');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, '00001-genesis-1.yml'), '- verse_id: 1\n  headings:\n    title: The Creation\n');
      await ScriptureResolver.prepareSearch(fresh, opts);
      expect(ScriptureResolver.search('creation', fresh, opts).map((r) => r.localId)).toEqual(['scripture/ot/kjvf/1']);

      // An atomic rewrite: a new file renamed into place changes the folder.
      const tmp = path.join(fresh, 'rewrite.yml');
      fs.writeFileSync(tmp, '- verse_id: 1\n  headings:\n    title: In the Beginning\n');
      await new Promise((resolve) => setTimeout(resolve, 20));
      fs.renameSync(tmp, path.join(dir, '00001-genesis-1.yml'));

      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
      const reads = vi.spyOn(fs, 'readFileSync');
      // Old headings answer at once; no chapter file is read on the keystroke.
      expect(ScriptureResolver.search('creation', fresh, opts).map((r) => r.localId)).toEqual(['scripture/ot/kjvf/1']);
      expect(ScriptureResolver.search('beginning', fresh, opts)).toEqual([]);
      expect(reads).not.toHaveBeenCalled();

      await ScriptureResolver.prepareSearch(fresh, opts);
      expect(ScriptureResolver.search('beginning', fresh, opts).map((r) => r.localId)).toEqual(['scripture/ot/kjvf/1']);
      expect(ScriptureResolver.search('creation', fresh, opts)).toEqual([]);
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true });
    }
  });

  it('prepareSearch reads at most 16 chapter files at once', async () => {
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'scripture-limit-'));
    try {
      const dir = path.join(fresh, 'ot/kjvf');
      fs.mkdirSync(dir, { recursive: true });
      for (let i = 0; i < 60; i++) {
        const id = 1 + i * 30;
        fs.writeFileSync(path.join(dir, `${String(id).padStart(5, '0')}-genesis-${i + 1}.yml`), `- verse_id: ${id}\n  headings:\n    title: Chapter ${i + 1}\n`);
      }
      const realRead = fs.promises.readFile.bind(fs.promises);
      let open = 0;
      let peak = 0;
      vi.spyOn(fs.promises, 'readFile').mockImplementation(async (...args) => {
        open += 1;
        peak = Math.max(peak, open);
        await new Promise((resolve) => setTimeout(resolve, 2));
        try { return await realRead(...args); } finally { open -= 1; }
      });
      const { chapters } = await ScriptureResolver.prepareSearch(fresh, { version: 'nirv', defaults: DEFAULTS });
      expect(chapters).toBe(60);
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(16);
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true });
    }
  });
});
