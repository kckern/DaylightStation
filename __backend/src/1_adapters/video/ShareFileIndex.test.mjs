import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { ShareFileIndex, SHARE_FILE_INDEX_MAX } from './ShareFileIndex.mjs';
import { isShareFileIndex } from '../../../../__app_modules/media/media/server/application/share/ports/IShareFileIndex.mjs';
import { PlaySharedMedia } from '../../../../__app_modules/media/media/server/application/share/PlaySharedMedia.mjs';
import { ShareJobs } from '../../../../__app_modules/media/media/server/application/share/ShareJobs.mjs';

const quiet = { warn() {}, info() {}, debug() {} };
let file;
// As the composition places it: the household data tree, `share/file-index.yml`.
beforeEach(() => { file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'share-index-')), 'household', 'share', 'file-index.yml'); });
const onDisk = () => yaml.load(fs.readFileSync(file, 'utf8'));

describe('ShareFileIndex', () => {
  it('is an IShareFileIndex', () => {
    expect(isShareFileIndex(new ShareFileIndex({ path: file, logger: quiet }))).toBe(true);
  });

  it('records which file holds a video and answers it by (provider, sourceId)', () => {
    const index = new ShareFileIndex({ path: file, logger: quiet });
    expect(index.lookup('example', 'abc')).toBeNull();
    index.record({ provider: 'example', sourceId: 'abc', name: 's000000000001', height: 1080, title: 'A', duration: 61, durable: true });
    expect(index.lookup('example', 'abc')).toEqual({ name: 's000000000001', height: 1080, title: 'A', duration: 61, durable: true });
    expect(index.lookup('other', 'abc')).toBeNull();
  });

  it('survives a deploy: a fresh index over the same data file finds what the previous one recorded', () => {
    new ShareFileIndex({ path: file, logger: quiet }).record({ provider: 'example', sourceId: 'abc', name: 's000000000001', durable: true });
    expect(onDisk().entries['example:abc']).toMatchObject({ name: 's000000000001' });
    expect(new ShareFileIndex({ path: file, logger: quiet }).lookup('example', 'abc')).toMatchObject({ name: 's000000000001', height: null, durable: true });
  });

  it('a file only the container\'s temp storage holds is kept in memory and never written (a deploy wipes it)', () => {
    const index = new ShareFileIndex({ path: file, logger: quiet });
    index.record({ provider: 'example', sourceId: 'tmp', name: 's000000000002', durable: false });
    expect(index.lookup('example', 'tmp')).toMatchObject({ name: 's000000000002', durable: false });
    expect(fs.existsSync(file)).toBe(false);
    index.record({ provider: 'example', sourceId: 'kept', name: 's000000000003', durable: true });
    expect(Object.keys(onDisk().entries)).toEqual(['example:kept']);
    expect(new ShareFileIndex({ path: file, logger: quiet }).lookup('example', 'tmp')).toBeNull();
  });

  it('the newest file of a video wins; forget drops every entry for a file, on disk too', () => {
    const index = new ShareFileIndex({ path: file, logger: quiet });
    index.record({ provider: 'example', sourceId: 'abc', name: 's000000000001', durable: true });
    index.record({ provider: 'example', sourceId: 'abc', name: 's000000000002', durable: true });
    expect(index.lookup('example', 'abc').name).toBe('s000000000002');
    index.forget('s000000000002');
    expect(new ShareFileIndex({ path: file, logger: quiet }).lookup('example', 'abc')).toBeNull();
  });

  it('holds at most 200 entries, the oldest out, in memory and on disk', () => {
    let now = 1_000;
    const index = new ShareFileIndex({ path: file, logger: quiet, clock: () => (now += 1) });
    for (let i = 0; i <= SHARE_FILE_INDEX_MAX; i += 1) {
      index.record({ provider: 'example', sourceId: `v${i}`, name: `s${String(i + 1).padStart(12, '0')}`, durable: true });
    }
    expect(SHARE_FILE_INDEX_MAX).toBe(200);
    expect(index.lookup('example', 'v0')).toBeNull();
    expect(index.lookup('example', 'v200')).not.toBeNull();
    expect(Object.keys(onDisk().entries)).toHaveLength(200);
  });

  it('refuses names and ids that are not share shapes', () => {
    const index = new ShareFileIndex({ path: file, logger: quiet });
    index.record({ provider: 'example', sourceId: 'abc', name: '../etc/passwd', durable: true });
    index.record({ provider: 'ex ample', sourceId: 'abc', name: 's000000000001', durable: true });
    expect(index.lookup('example', 'abc')).toBeNull();
    expect(fs.existsSync(file)).toBe(false);
  });

  it('the sweep drops entries as old as the files it describes', () => {
    let now = 1_000_000;
    const index = new ShareFileIndex({ path: file, logger: quiet, clock: () => now });
    index.record({ provider: 'example', sourceId: 'old', name: 's000000000001', durable: true });
    now += 5000;
    index.record({ provider: 'example', sourceId: 'new', name: 's000000000002', durable: true });
    now += 1000;
    expect(index.sweep({ maxAgeMs: 3000 })).toBe(1);
    expect(index.lookup('example', 'old')).toBeNull();
    expect(Object.keys(onDisk().entries)).toEqual(['example:new']);
  });

  it('an unreadable file is an empty index, not a crash', () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, ':\n  - [not yaml');
    const index = new ShareFileIndex({ path: file, logger: quiet });
    expect(index.lookup('example', 'abc')).toBeNull();
    index.record({ provider: 'example', sourceId: 'abc', name: 's000000000001', durable: true });
    expect(new ShareFileIndex({ path: file, logger: quiet }).lookup('example', 'abc')).not.toBeNull();
  });

  it('with no path it is memory only', () => {
    const index = new ShareFileIndex({ logger: quiet });
    index.record({ provider: 'example', sourceId: 'abc', name: 's000000000001', durable: true });
    expect(index.lookup('example', 'abc')).not.toBeNull();
  });
});

describe('the index across a deploy, through the share use case', () => {
  /** A source whose fetch service holds `held` (it survives the app's container). */
  function source(held) {
    return {
      recognize: (url) => (url.startsWith('https://video.example/') ? { provider: 'example', sourceId: new URL(url).searchParams.get('v') } : null),
      contentIdFor: (id) => `example:${id}`,
      fetch: vi.fn(async (_id, { name }) => { const media = { size: 1, mimeType: 'video/mp4', open: () => null }; held.set(name, media); return { kind: 'downloaded', title: 'T', duration: 9, durable: true, media }; }),
      stored: vi.fn(async (name) => (held.has(name) ? { provider: 'example', title: 'T', duration: 9, durable: true, media: held.get(name) } : null)),
      cancel: vi.fn(async () => {}),
      streamContentId: (id) => `example:${id}`,
    };
  }
  const boot = (held) => {
    const src = source(held);
    const useCase = new PlaySharedMedia({
      jobs: new ShareJobs(), sources: [src], fileIndex: new ShareFileIndex({ path: file, logger: quiet }),
      screens: { load: vi.fn(async () => ({ ok: true })), stop: vi.fn(async () => {}), current: () => null }, schedule: () => {}, logger: quiet,
    });
    return { useCase, src };
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('a fresh app (new use case, new index instance) finds the file the previous one fetched, and does not fetch it', async () => {
    const held = new Map();
    const before = boot(held);
    const { jobId } = before.useCase.accept({ url: 'https://video.example/?v=abc', target: 'tv' });
    await flush(); await flush();
    const after = boot(held);
    expect(await after.useCase.localFile('example', 'abc')).toMatchObject({ jobId });
    expect(after.src.stored).toHaveBeenCalledWith(jobId);   // verified on lookup, not at boot
    expect(after.src.fetch).not.toHaveBeenCalled();
  });

  it('a dead entry (its file is gone from the store) is dropped on lookup, from the data file too', async () => {
    const held = new Map();
    const before = boot(held);
    const { jobId } = before.useCase.accept({ url: 'https://video.example/?v=abc', target: 'tv' });
    await flush(); await flush();
    held.delete(jobId);                                     // the fetch service swept it
    const after = boot(held);
    expect(after.src.stored).not.toHaveBeenCalled();        // nothing is checked at boot
    expect(await after.useCase.localFile('example', 'abc')).toBeNull();
    expect(onDisk().entries).toEqual({});
    expect(new ShareFileIndex({ path: file, logger: quiet }).lookup('example', 'abc')).toBeNull();
  });
});
