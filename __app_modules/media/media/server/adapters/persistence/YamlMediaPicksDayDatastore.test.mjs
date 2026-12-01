import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { YamlMediaPicksDayDatastore } from './YamlMediaPicksDayDatastore.mjs';

const dirs = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

function store() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'picks-day-'));
  dirs.push(dir);
  return new YamlMediaPicksDayDatastore({ configService: { getHouseholdPath: (sub) => path.join(dir, 'household', sub) } });
}

describe('YamlMediaPicksDayDatastore', () => {
  it('reads back the day it wrote; nothing before', async () => {
    const s = store();
    expect(await s.load()).toBeNull();
    const day = { date: '2026-12-01', items: [{ id: 'plex:1', reason: { code: 'added', text: 'Added this week' } }], watched: ['plex:9'] };
    await s.save(undefined, day);
    expect(await s.load()).toEqual(day);
  });
});
