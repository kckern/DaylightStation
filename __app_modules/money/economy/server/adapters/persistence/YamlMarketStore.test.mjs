// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { YamlMarketStore } from './YamlMarketStore.mjs';

let dir; let store;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mkt-')); store = new YamlMarketStore({ baseDir: dir }); });

describe('YamlMarketStore', () => {
  it('appends to date shards and reads back in order', async () => {
    await store.appendTransactions([{ id: 'a', at: '2026-11-27T10:00:00Z', ref: 'a' }, { id: 'b', at: '2026-11-28T10:00:00Z', ref: 'b' }]);
    await store.appendTransactions([{ id: 'c', at: '2026-11-28T11:00:00Z', ref: 'c' }]);
    expect(store.readJournal().map((t) => t.id)).toEqual(['a', 'b', 'c']);
    expect(store.readJournal({ fromDay: '2026-11-28' }).map((t) => t.id)).toEqual(['b', 'c']);
  });
  it('refuses to append to a corrupt shard and strict reads throw', async () => {
    fs.mkdirSync(path.join(dir, 'journal'));
    fs.writeFileSync(path.join(dir, 'journal', '2026-11-28.yml'), 'a: [unclosed');
    await expect(store.appendTransactions([{ id: 'x', at: '2026-11-28T00:00:00Z' }])).rejects.toMatchObject({ code: 'CORRUPT_JOURNAL' });
    expect(() => store.readJournal({ strict: true })).toThrow(/cannot parse/);
    expect(store.readJournal()).toEqual([]);
    expect(fs.readFileSync(path.join(dir, 'journal', '2026-11-28.yml'), 'utf8')).toBe('a: [unclosed');
  });
  it('serializes concurrent updates and the lock is reentrant', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.updateState('n', (s) => ({ ...s, [i]: i }))));
    expect(Object.keys(store.readState('n'))).toHaveLength(20);
    const r = await store.withLock(() => store.updateState('n', (s) => ({ ...s, inner: true })));
    expect(r.inner).toBe(true);
  });
});
