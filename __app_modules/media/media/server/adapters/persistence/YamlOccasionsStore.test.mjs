import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { YamlOccasionsStore } from './YamlOccasionsStore.mjs';

const dirs = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

describe('YamlOccasionsStore', () => {
  it('reads back what it wrote, at history/media-occasions.yml; nothing before', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'occasions-'));
    dirs.push(dir);
    const store = new YamlOccasionsStore({ configService: { getHouseholdPath: (sub) => path.join(dir, 'household', sub) } });
    expect(await store.load()).toBeNull();
    const doc = { builtAt: '2026-12-01T11:00:00.000Z', model: 'jev-test', occasions: [{ id: 'agenda:evening', verdict: 'living', usualWeekdays: ['Sun'] }] };
    await store.save(undefined, doc);
    expect(fs.existsSync(path.join(dir, 'household', 'history', 'media-occasions.yml'))).toBe(true);
    expect(await store.load()).toEqual(doc);
  });

  it('reads the file again only when its modification time changes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'occasions-'));
    dirs.push(dir);
    const store = new YamlOccasionsStore({ configService: { getHouseholdPath: (sub) => path.join(dir, 'household', sub) } });
    await store.save(undefined, { builtAt: '2026-12-01T11:00:00.000Z', model: null, occasions: [] });
    const file = path.join(dir, 'household', 'history', 'media-occasions.yml');
    const mtime = new Date('2026-12-01T11:00:00.000Z');
    fs.utimesSync(file, mtime, mtime);
    const first = await store.load();
    fs.writeFileSync(file, "builtAt: '2026-12-02T11:00:00.000Z'\noccasions: []\n");
    fs.utimesSync(file, mtime, mtime);
    expect(await store.load()).toBe(first);
    const later = new Date(mtime.getTime() + 5000);
    fs.utimesSync(file, later, later);
    expect((await store.load()).builtAt).toBe('2026-12-02T11:00:00.000Z');
  });
});
