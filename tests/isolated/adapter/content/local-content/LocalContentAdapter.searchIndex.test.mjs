// LocalContentAdapter search reads a cached index, not every file per keystroke.
// 2026-12-02: an everything search sat 6-9 s behind its slow sources. Each
// local-content keystroke parsed every talk, every hymn and every primary song
// (with a directory scan per song to find its file): ~2,100 synchronous file
// calls per keystroke on the data mount, blocking every other source's answer.
//
// Merged with the phone readalong search (spec 10.2, 10.5): local-content
// searches conference talks only (hymns and Primary songs come from singalong,
// poems from readalong), so the index holds talks and a talk needs its video.
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalContentAdapter } from '../../../../../__capabilities/content-catalog/server/adapters/providers/local-content/LocalContentAdapter.mjs';

let root;
let dataPath;
let mediaPath;

function write(rel, text) {
  const file = path.join(dataPath, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function writeVideo(rel) {
  const file = path.join(mediaPath, 'video/readalong/talks', rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'x');
}

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-content-index-'));
  dataPath = path.join(root, 'data');
  mediaPath = path.join(root, 'media');
  fs.mkdirSync(mediaPath, { recursive: true });
  for (let i = 1; i <= 30; i++) {
    write(`singalong/hymn/${String(i).padStart(4, '0')}-hymn-${i}.yml`, `title: Hymn number ${i}\n`);
  }
  write('singalong/hymn/0120-gentle-words.yml', 'title: Gentle Words\n');
  write('singalong/primary/0005-gentle-friend.yml', 'title: A Gentle Friend\n');
  write('readalong/talks/conf202404/talk1.yml', 'title: Faith in Hard Times\nspeaker: Speaker Gentle\n');
  write('readalong/talks/conf202404/talk2.yml', 'title: Other Talk\nspeaker: Speaker Two\n');
  write('readalong/talks/conf202310/talk1.yml', 'title: Gentle Answers\nspeaker: Speaker Three\n');
  writeVideo('conf202404/talk1.mp4');
  writeVideo('conf202404/talk2.mp4');
  writeVideo('conf202310/talk1.mp4');
  write('readalong/poetry/remedy/01.yml', 'title: A Gentle Poem\nauthor: Poet One\n');
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function countFileCalls() {
  const names = ['readdirSync', 'statSync', 'lstatSync', 'readFileSync', 'existsSync', 'accessSync'];
  const spies = names.map((name) => vi.spyOn(fs, name));
  return () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
}

describe('LocalContentAdapter search index', () => {
  it('a keystroke inside the index lifetime reads no files when nothing matches', async () => {
    const adapter = new LocalContentAdapter({ dataPath, mediaPath });
    await adapter.prepareSearch();
    const calls = countFileCalls();
    const result = await adapter.search({ text: "donald's winter" });
    expect(result.items).toEqual([]);
    expect(calls()).toBe(0);
  });

  it('finds talks only, newest conference first; no hymn, Primary song or poem', async () => {
    const adapter = new LocalContentAdapter({ dataPath, mediaPath });
    const result = await adapter.search({ text: 'gentle' });
    expect(result.items.map((item) => item.id)).toEqual([
      'talk:conf202404/talk1',
      'talk:conf202310/talk1',
    ]);
  });

  it('a song number finds nothing here, and only a video search reaches the talks', async () => {
    const adapter = new LocalContentAdapter({ dataPath, mediaPath });
    expect((await adapter.search({ text: '12' })).items).toEqual([]);
    const videoOnly = await adapter.search({ text: 'gentle', mediaType: 'video' });
    expect(videoOnly.items.map((item) => item.id)).toEqual(['talk:conf202404/talk1', 'talk:conf202310/talk1']);
    expect((await adapter.search({ text: 'gentle', mediaType: 'audio' })).items).toEqual([]);
  });

  it('a talk added on disk shows up once the index is past its lifetime', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T04:00:00Z'));
    const adapter = new LocalContentAdapter({ dataPath, mediaPath });
    expect((await adapter.search({ text: 'winter snow' })).items).toEqual([]);
    write('readalong/talks/conf202404/talk3.yml', 'title: Winter Snow\nspeaker: Speaker Four\n');
    writeVideo('conf202404/talk3.mp4');
    try {
      // Inside the lifetime the index is reused as it was.
      vi.setSystemTime(new Date('2026-12-02T04:05:00Z'));
      expect((await adapter.search({ text: 'winter snow' })).items).toEqual([]);
      // Past it, the old index answers while the new one builds; then the new one.
      vi.setSystemTime(new Date('2026-12-02T04:11:00Z'));
      await adapter.search({ text: 'winter snow' });
      await adapter.prepareSearch();
      expect((await adapter.search({ text: 'winter snow' })).items.map((item) => item.id)).toEqual(['talk:conf202404/talk3']);
    } finally {
      fs.rmSync(path.join(dataPath, 'readalong/talks/conf202404/talk3.yml'));
      fs.rmSync(path.join(mediaPath, 'video/readalong/talks/conf202404/talk3.mp4'));
    }
  });

  it('prepareSearch builds the index once for concurrent callers and reports its size', async () => {
    const adapter = new LocalContentAdapter({ dataPath, mediaPath });
    const [a, b] = await Promise.all([adapter.prepareSearch(), adapter.prepareSearch()]);
    expect(a).toEqual(b);
    expect(a.entries).toBe(3);
  });
});

// Review fixes (2026-12-02): a rebuild that fails behind a served index is
// logged, never an unhandled rejection; a folder that cannot be read leaves
// the rest of the index whole.
describe('LocalContentAdapter search index failures', () => {
  it('a background rebuild that fails is logged and the old index keeps answering', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now() + 24 * 60 * 60 * 1000;
    vi.setSystemTime(start);
    const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() };
    const adapter = new LocalContentAdapter({ dataPath, mediaPath, logger });
    await adapter.prepareSearch();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      adapter._buildSearchIndex = () => Promise.reject(new Error('mount gone'));
      vi.setSystemTime(start + 11 * 60 * 1000);
      const result = await adapter.search({ text: 'gentle' });
      expect(result.items.map((item) => item.id)).toContain('talk:conf202404/talk1');
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(logger.warn).toHaveBeenCalledWith('local-content.search-index.failed', { error: 'mount gone', stale: true });
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('a folder that cannot be read is skipped; the rest of the index is built', async () => {
    const confDir = path.join(dataPath, 'readalong/talks/conf202404');
    const realList = fs.promises.readdir;
    vi.spyOn(fs.promises, 'readdir').mockImplementation((dir, ...rest) => {
      if (String(dir) === confDir) return Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
      return realList(dir, ...rest);
    });
    const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() };
    const adapter = new LocalContentAdapter({ dataPath, mediaPath, logger });
    const result = await adapter.search({ text: 'gentle' });
    expect(result.items.map((item) => item.id)).toEqual(['talk:conf202310/talk1']);
    expect(logger.warn).toHaveBeenCalledWith('local-content.search-index.folder-skipped', expect.objectContaining({ folder: confDir, error: 'EACCES' }));
  });
});
