import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ShareFileIndex } from './ShareFileIndex.mjs';
import { isShareFileIndex } from '../../../../__app_modules/media/media/server/application/share/ports/IShareFileIndex.mjs';

const quiet = { warn() {}, info() {}, debug() {} };
let file;
beforeEach(() => { file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'share-index-')), 'index.json'); });

describe('ShareFileIndex', () => {
  it('is an IShareFileIndex', () => {
    expect(isShareFileIndex(new ShareFileIndex({ path: file, logger: quiet }))).toBe(true);
  });

  it('records which file holds a video and answers it by (provider, sourceId)', () => {
    const index = new ShareFileIndex({ path: file, logger: quiet });
    expect(index.lookup('example', 'abc')).toBeNull();
    index.record({ provider: 'example', sourceId: 'abc', name: 's000000000001', height: 1080, title: 'A', duration: 61 });
    expect(index.lookup('example', 'abc')).toEqual({ name: 's000000000001', height: 1080, title: 'A', duration: 61 });
    expect(index.lookup('other', 'abc')).toBeNull();
  });

  it('survives a restart: a new index over the same file answers the same', () => {
    new ShareFileIndex({ path: file, logger: quiet }).record({ provider: 'example', sourceId: 'abc', name: 's000000000001' });
    expect(new ShareFileIndex({ path: file, logger: quiet }).lookup('example', 'abc')).toMatchObject({ name: 's000000000001', height: null });
  });

  it('the newest file of a video wins; forget drops every entry for a file', () => {
    const index = new ShareFileIndex({ path: file, logger: quiet });
    index.record({ provider: 'example', sourceId: 'abc', name: 's000000000001' });
    index.record({ provider: 'example', sourceId: 'abc', name: 's000000000002' });
    expect(index.lookup('example', 'abc').name).toBe('s000000000002');
    index.forget('s000000000002');
    expect(new ShareFileIndex({ path: file, logger: quiet }).lookup('example', 'abc')).toBeNull();
  });

  it('refuses names and ids that are not share shapes', () => {
    const index = new ShareFileIndex({ path: file, logger: quiet });
    index.record({ provider: 'example', sourceId: 'abc', name: '../etc/passwd' });
    index.record({ provider: 'ex ample', sourceId: 'abc', name: 's000000000001' });
    expect(index.lookup('example', 'abc')).toBeNull();
    expect(fs.existsSync(file)).toBe(false);
  });

  it('the sweep drops entries as old as the files it describes', () => {
    let now = 1_000_000;
    const index = new ShareFileIndex({ path: file, logger: quiet, clock: () => now });
    index.record({ provider: 'example', sourceId: 'old', name: 's000000000001' });
    now += 5000;
    index.record({ provider: 'example', sourceId: 'new', name: 's000000000002' });
    now += 1000;
    expect(index.sweep({ maxAgeMs: 3000 })).toBe(1);
    expect(index.lookup('example', 'old')).toBeNull();
    expect(index.lookup('example', 'new')).not.toBeNull();
  });

  it('an unreadable file is an empty index, not a crash', () => {
    fs.writeFileSync(file, '{not json');
    const index = new ShareFileIndex({ path: file, logger: quiet });
    expect(index.lookup('example', 'abc')).toBeNull();
    index.record({ provider: 'example', sourceId: 'abc', name: 's000000000001' });
    expect(new ShareFileIndex({ path: file, logger: quiet }).lookup('example', 'abc')).not.toBeNull();
  });
});
